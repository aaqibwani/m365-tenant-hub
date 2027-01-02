import { KPI_ACTIONS, type InsightResult, type Kpi, type ServiceChart } from '@hub/shared';
import { REPORT_MAX_AGE_DAYS } from '../collectors/inventory';
import { kpi, na, size } from '../collectors/kit';
import { opens } from '../details/core';
import type { CapacityRow } from '../details/storage';
import { INSIGHT_KPIS } from './evidence';
import { deviceKey, readPoints, savePoints } from './history';

const DAY = 86_400_000;
const MIN_DATES = 10;
const WINDOW = 14;
const REVIEW_DAYS = 30;
const TABLE_ROWS = 8;
/** Days before mail stops at which the mailbox card counts a mailbox. */
const SEND_DAYS = 7;
const RECEIVE_DAYS = 3;
type Row = Record<string, unknown>;
/** `limit` is the send limit of a mailbox or the allocation of a site. History from before `receive` was stored has none. */
type Measurement = { used: number; limit: number | null; warning?: number | null; receive?: number | null };
type Daily = Record<string, Measurement>;
type Evidence = InsightResult['evidence'];

function reportDay(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.000)?Z)?$/.test(value)) return;
  const at = Date.parse(value);
  if (Number.isFinite(at) && new Date(at).toISOString().startsWith(value.slice(0, 10))) return at;
}

function bytes(value: unknown): number | null {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function identity(row: Row, mailbox: boolean) {
  const raw = mailbox ? row.userPrincipalName : row.siteId;
  if (typeof raw !== 'string') return;
  const id = raw.trim().toLowerCase();
  if (mailbox) {
    // Concealed report values are not stable mailbox identifiers. Never resolve them.
    if (!/^[a-z0-9._'#+!-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(id) ||
        /^(?:[a-f0-9-]{32,}|masked|redacted|anonymous|unknown)@/.test(id)) return;
    return { id, label: id };
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id) || /^(?:unknown|masked|redacted|anonymous|null|[0-]+)$/.test(id)) return;
  const url = row.siteUrl;
  const label = typeof url === 'string' && /^https:\/\/[\w.-]+(?:\/[^\s?#<>]*)?$/i.test(url) ? url : id;
  return { id, label };
}

function snapshot(tid: string, rows: Row[], at: number, mailbox: boolean) {
  const data: Daily = {};
  const labels = new Map<string, { id: string; label: string }>();
  const seen = new Map<string, string>();
  for (const row of rows) {
    const object = identity(row, mailbox);
    if (!object) continue;
    // A repeated UPN/site on the same date is ambiguous, even if only one row parses.
    const previous = seen.get(object.id);
    if (previous !== undefined) {
      delete data[previous];
      labels.delete(previous);
      continue;
    }
    const hasCreation = mailbox && row.createdDate !== null && row.createdDate !== undefined && row.createdDate !== '';
    const created = hasCreation ? reportDay(row.createdDate) : undefined;
    const key = deviceKey(tid, `${mailbox ? 'mailbox' : 'site'}:${object.id}:${created ?? ''}`);
    seen.set(object.id, key);
    if (hasCreation && (created === undefined || created > at)) continue;
    const used = bytes(row.storageUsedInBytes);
    if (used === null) continue;
    const limit = bytes(mailbox ? row.prohibitSendQuotaInBytes : row.storageAllocatedInBytes) || null;
    data[key] = { used, limit };
    if (mailbox) {
      data[key].warning = bytes(row.issueWarningQuotaInBytes) || null;
      data[key].receive = bytes(row.prohibitSendReceiveQuotaInBytes) || null;
    }
    labels.set(key, object);
  }
  return { data, labels };
}

function trend(points: { at: number; data: Daily }[], key: string, current: Measurement) {
  const rates: number[] = [];
  let previous: { at: number; used: number } | undefined;
  let stable = true;
  let receiveDates = 0;
  for (const { at, data } of points) {
    const sample = data[key];
    if (!sample) continue;
    if (sample.limit !== current.limit || sample.warning !== current.warning) stable = false;
    // A sample without the field is older than the field. It is not a quota change.
    if (sample.receive !== undefined) {
      receiveDates++;
      if (sample.receive !== current.receive) stable = false;
    }
    if (previous) rates.push((sample.used - previous.used) / ((at - previous.at) / DAY));
    previous = { at, used: sample.used };
  }
  // Include flat and shrinking intervals in the median; don't cherry-pick increases.
  const dates = rates.length + 1;
  if (dates < MIN_DATES) return { dates, receiveDates, stable, growth: null };
  rates.sort((a, b) => a - b);
  const mid = Math.floor(rates.length / 2);
  const growth = rates.length % 2 ? rates[mid] : (rates[mid - 1] + rates[mid]) / 2;
  return { dates, receiveDates, stable, growth };
}

function amount(n: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let unit = 0;
  while (Math.abs(n) >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit++;
  }
  return `${Number(n.toPrecision(3))} ${units[unit]}`;
}

/** `age` is how many days ago `used` was measured. An estimate that has passed since then is 0 days, but not `reached`. */
function threshold(used: number, target: number | null, rate: number | null, reason: string, age: number) {
  if (!target) return { days: Infinity, reached: false, eta: 'Unknown', text: 'Unknown' };
  const reached = used >= target;
  const days = reached ? 0 : rate === null ? Infinity : Math.max(0, Math.ceil((target - used) / rate - age));
  const eta = reached ? 'Reached' : days === 0 ? 'Due now' : days === Infinity ? reason : days > 365 ? '>365 d' : `~${days} d`;
  return { days, reached, eta, text: `${amount(target)} · ${eta}` };
}

/** Change in total tracked storage across the window, from the same totals as the trend chart. */
function storageAdded(history: { at: number; data: Daily }[]): Kpi {
  const label = INSIGHT_KPIS.I06[1];
  const first = history[0];
  const last = history[history.length - 1];
  // One late or missing report day at the start is fine. Anything shorter is not a 14-day figure.
  if (last.at - first.at < (WINDOW - 2) * DAY) {
    return kpi(label, 'n/a', 'in', 'Building history', `Needs storage reports that cover ${WINDOW} days.`);
  }
  const sum = (data: Daily) => Object.values(data).reduce((n, m) => n + m.used, 0);
  const change = sum(last.data) - sum(first.data);
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  return kpi(label, `${change < 0 ? '-' : ''}${size(Math.abs(change))}`, 'in', 'Info',
    `Change in total storage across tracked sites from ${day(first.at)} to ${day(last.at)}.`);
}

/** `send` and `receive` are days from now, not from the report. */
interface Limits { id: string; send: number; receive: number; reached: boolean; evaluated: boolean; short: boolean }

const isNear = (r: Pick<Limits, 'send' | 'receive'>) => r.send <= SEND_DAYS || r.receive <= RECEIVE_DAYS;

/** Mailboxes that stop sending or receiving soon. A zero needs an evaluation of every mailbox. */
function enforcedKpi(results: Limits[], unreadable: number, asOf: string): Kpi {
  const label = INSIGHT_KPIS.I14[0];
  const near = results.filter(isNear);
  const open = unreadable + results.filter((r) => !r.evaluated && !isNear(r)).length;
  const hint = `Send limit within ${SEND_DAYS} days or receive limit within ${RECEIVE_DAYS} days, or already reached. Estimated from usage history up to the ${asOf.slice(0, 10)} report.${open ? ` ${open} not evaluated.` : ''}`;
  if (!near.length && open) {
    return kpi(label, 'n/a', 'in', results.some((r) => r.short) ? 'Building history' : 'Incomplete',
      `${hint} Needs ${MIN_DATES} report dates in ${WINDOW} days and unchanged quotas.`);
  }
  const critical = near.some((r) => r.send === 0 || r.receive <= RECEIVE_DAYS);
  const reached = near.filter((r) => r.reached).length;
  const card = kpi(label, near.length, critical ? 'cr' : near.length ? 'wn' : 'ok',
    reached ? `${reached} at limit` : near.length ? 'Review' : 'Healthy', hint);
  return near.length ? { ...card, action: KPI_ACTIONS.mailboxes } : card;
}

/** `tags` are the counts that are known. `evaluated` has every mailbox that the forecast could judge. */
export interface CapacityScope { tags: string[]; evaluated: Set<string> }

export async function capacity(
  tid: string, service: 'exchange' | 'sharepoint', rows: Row[], now = Date.now(),
  /** Gets every row that a KPI or the 30-day forecast counts. Snapshots are kept for months, so only the top rows go in the table. */
  onList?: (rows: CapacityRow[], scope: CapacityScope) => void,
): Promise<InsightResult> {
  const mailbox = service === 'exchange';
  const id = mailbox ? 'I14' : 'I06';
  const title = mailbox ? 'Primary mailbox capacity forecast' : 'SharePoint site storage growth';
  const label = INSIGHT_KPIS[id][0];
  const kind = `capacity:${service}`;
  const reports = new Map<number, Row[]>();
  let invalid = 0;
  let latest: number | undefined;
  for (const row of rows) {
    const deleted = typeof row.isDeleted === 'string' ? row.isDeleted.toLowerCase() : row.isDeleted;
    const date = reportDay(row.reportRefreshDate);
    if (date === undefined || date > now) {
      if (deleted !== true && deleted !== 'true') invalid++;
      continue;
    }
    latest = Math.max(latest ?? date, date);
    if (now - date > REPORT_MAX_AGE_DAYS * DAY) continue;
    if (!reports.has(date)) reports.set(date, []);
    if (deleted === true || deleted === 'true') continue;
    if (deleted !== false && deleted !== 'false' && deleted !== undefined) {
      invalid++;
      continue;
    }
    reports.get(date)!.push(row);
  }
  const asOf = latest === undefined ? undefined : new Date(latest).toISOString();
  function missing(state: Evidence['state'], detail: string, action: string): InsightResult {
    return {
      evidence: { id, title, state, asOf, coverage: `0/${rows.length} rows evaluated`, confidence: 'unknown', action, detail, status: 'in' },
      kpis: INSIGHT_KPIS[id].map((name) => na(name, detail)), tables: [],
    };
  }
  if (latest === undefined) {
    return missing(invalid ? 'incomplete' : 'unavailable', invalid ? 'Invalid or missing report dates.' : 'No active usage rows.',
      'Check the usage report and its refresh date.');
  }
  if (!reports.has(latest)) {
    return missing('delayed', `The usage report is over ${REPORT_MAX_AGE_DAYS} days old.`, 'Wait for a fresh usage report.');
  }

  const active = reports.get(latest)!;
  const { data: current, labels } = snapshot(tid, active, latest, mailbox);
  const points: { at: number; data: Daily }[] = [];
  for (const [at, batch] of reports) {
    if (at === latest) continue;
    const prior = snapshot(tid, batch, at, mailbox);
    if (prior.labels.size) points.push({ at, data: prior.data });
  }
  if (labels.size) points.push({ at: latest, data: current });
  const since = latest - (WINDOW - 1) * DAY;
  let history: { at: number; data: Daily }[];
  try {
    if (points.length) await savePoints(tid, kind, points);
    if (!labels.size) {
      if (!active.length && !invalid) return missing('unavailable', 'No active usage rows.', 'Check the latest usage report.');
      return missing('incomplete', 'No reliable identifiers and usage values in the latest report.',
        'Check for missing, concealed or duplicate identifiers and invalid storage values.');
    }
    // Exclude the current day from the read so polling or correcting it never adds a sample.
    history = await readPoints<Daily>(tid, kind, since, latest);
  } catch {
    return missing('unavailable', 'Usage history is unavailable.', 'Check history storage and retry collection.');
  }
  history.push({ at: latest, data: current });
  const total = active.length + invalid;
  // A usage report can be a week old, so mailbox estimates count from now. Site estimates count from the report.
  const age = mailbox ? (now - latest) / DAY : 0;
  let enough = 0;
  let changed = 0;
  let unknown = 0;
  let projected = 0;
  const results = Array.from(labels, ([key, { id: objectId, label: name }]) => {
    const sample = current[key];
    const { used, limit, warning, receive } = sample;
    const { dates, receiveDates, growth, stable } = trend(history, key, sample);
    const valid = limit !== null && (!mailbox || (typeof warning === 'number' && warning <= limit));
    if (growth !== null) enough++;
    if (!valid) unknown++;
    else if (!stable) changed++;
    const rate = valid && stable && growth !== null && growth > 0 ? growth : null;
    if (rate !== null) projected++;
    const reason = !stable ? (mailbox ? 'Quota changed' : 'Allocation changed') :
      growth === null ? `${dates}/${MIN_DATES} dates` : 'No positive growth';
    // Each enforced limit is used when it does not contradict the other quotas.
    const sendOk = mailbox && limit !== null && (warning ?? 0) <= limit && (!receive || limit <= receive);
    const receiveOk = mailbox && Boolean(receive) && Math.max(warning ?? 0, limit ?? 0) <= receive!;
    const enforcedRate = stable && growth !== null && growth > 0 ? growth : null;
    const end = threshold(used, valid || sendOk ? limit : null, mailbox ? enforcedRate : rate, reason, age);
    const enoughReceive = receiveDates >= MIN_DATES;
    const stop = threshold(used, receiveOk ? receive! : null, enoughReceive ? enforcedRate : null,
      stable && !enoughReceive ? `${receiveDates}/${MIN_DATES} dates` : reason, age);
    const warn = threshold(used, valid ? warning ?? null : null, rate, reason, age);
    const percent = limit ? `${Number((100 * used / limit).toFixed(1))}%` : 'Unknown';
    const cells = [
      name, amount(used), growth === null ? `${dates}/${MIN_DATES} dates` : amount(growth),
      ...(mailbox ? [warn.text] : [percent]), end.text, ...(mailbox ? [stop.text] : []),
    ];
    return {
      id: objectId, cells, days: Math.min(warn.days, end.days, stop.days), end: end.days, growth: growth ?? -Infinity,
      send: mailbox ? end.days : Infinity, receive: stop.days, reached: end.reached || stop.reached, limits: `${end.eta} · ${stop.eta}`,
      evaluated: sendOk && receiveOk && stable && growth !== null && enoughReceive,
      short: growth === null || !enoughReceive,
    };
  });
  results.sort((a, b) => a.days - b.days || a.end - b.end || b.growth - a.growth);
  const review = results.filter(r => r.days <= REVIEW_DAYS).length;
  const state = labels.size < total || unknown || changed ? 'incomplete' : enough < labels.size ? 'warming' : 'ready';
  const enforced = mailbox ? enforcedKpi(results, total - labels.size, asOf!) : null;
  // The card owns the warning. A limit that is further away is information for the Insights page.
  const status = enforced ? (enforced.status === 'cr' || enforced.status === 'wn' ? enforced.status : review || state !== 'ready' ? 'in' : 'ok')
    : review ? 'wn' : state === 'ready' ? 'ok' : 'in';
  const scope = mailbox ? 'Primary only; estimates are not outage dates.' :
    'Reported allocation only; enforcement and tenant pool are unknown.';
  const hasCount = review > 0 || state === 'ready';
  const detail = [
    hasCount && `${review} at a threshold or estimated within ${REVIEW_DAYS} days${mailbox ? '' : ' of the report'}.`,
    projected ? `${projected} projected using positive median daily growth.` :
      state === 'ready' ? 'No positive median daily growth.' : 'No reliable projections yet.',
    labels.size < total && `${total - labels.size} invalid or ambiguous rows.`,
    unknown && `${unknown} missing or invalid ${mailbox ? 'quotas' : 'allocations'}.`,
    changed && `${changed} ${mailbox ? 'quota' : 'allocation'} changes.`,
    scope,
  ].filter(Boolean).join(' ');
  const action = review ? (mailbox ? 'Review primary usage and quotas with mailbox owners.' : 'Review site growth and verify allocation settings.') :
    state === 'incomplete' ? 'Check identifiers and quota values; wait for stable measurements.' :
    state === 'warming' ? 'Collect at least 10 distinct report dates in 14 days.' : 'Continue monitoring daily usage.';
  const coverage = `${labels.size}/${total} usable rows; ${enough} with ≥${MIN_DATES} dates in ${WINDOW} days`;
  const columns = [mailbox ? 'Mailbox' : 'Site', 'Used', 'Median growth/day',
    ...(mailbox ? ['Warning · ETA', 'Prohibit send · ETA', 'Prohibit receive · ETA'] : ['% allocated', 'Reported allocation · ETA'])];
  const tags = [...(hasCount ? ['review'] : []), ...(enforced && enforced.value !== 'n/a' ? ['enforced'] : [])];
  const evaluated = new Set(results.filter((r) => r.evaluated || isNear(r)).map((r) => r.id));
  // Soonest first, so these are exactly the rows within 30 days. They include those on the mailbox card.
  if (tags.length || evaluated.size) onList?.(results.slice(0, review).map(({ id: rowId, cells, limits, ...row }) => ({
    id: rowId, label: cells[0], used: cells[1], end: mailbox ? limits : cells[4],
    tags: isNear(row) ? ['review', 'enforced'] : ['review'],
    fields: [...columns.slice(1).map((column, i) => ({ label: column, value: cells[i + 1] })), { label: 'Report date', value: asOf!.slice(0, 10) }],
  })), { tags, evaluated });
  const charts: ServiceChart[] = [];
  if (!mailbox && history.length >= 2) {
    const pointsSeries = history.map(({ at, data }) => {
      const totalBytes = Object.values(data).reduce((sum, m) => sum + (Number.isFinite(m.used) && m.used >= 0 ? m.used : 0), 0);
      return {
        label: new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
        values: { usedGb: Number((totalBytes / 1024 ** 3).toFixed(1)) },
      };
    });
    charts.push({
      id: `capacity-trend-${service}`,
      kind: 'timeseries',
      variant: 'area',
      title: 'SharePoint storage trend (14 days)',
      subtitle: 'Observed daily total storage across tracked usage reports',
      unit: 'GB',
      series: [{ key: 'usedGb', label: 'Storage used', tone: 'primary' }],
      points: pointsSeries,
    });
  }
  return {
    evidence: { id, title, state, asOf, coverage, confidence: hasCount || projected ? 'medium' : 'unknown', action, detail, status },
    kpis: enforced ? [opens(enforced, 'mailboxes-near-limit')]
      : [opens(kpi(label, hasCount ? review : 'n/a', status, !hasCount ? 'No data' : review ? 'Review' : 'Healthy', detail), 'sites-to-review'), storageAdded(history)],
    charts,
    tables: [{
      title: `${title} · ${mailbox ? 'usage' : 'estimates'} from ${asOf!.slice(0, 10)}`,
      columns,
      rows: results.slice(0, TABLE_ROWS).map(r => r.cells),
    }],
  };
}
