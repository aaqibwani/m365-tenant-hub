import type { ChartTone, InsightResult, Kpi, ServiceChart } from '@hub/shared';
import type { Graph } from '../graph';
import { compliancePopulation, deviceInventoryPath, type ManagedDevice } from '../collectors/devices';
import { kpi, na, safe } from '../collectors/kit';
import { INSIGHT_KPIS } from './evidence';
import { deviceKey, readPoints, savePoints } from './history';

const DAY = 86_400_000;
const BUCKET = 15 * 60_000;
const HOUR = 4 * BUCKET;
const QUARTERS = DAY / BUCKET;
const MIN_DEVICES = 30;
const title = 'Intune compliance regression';
const [label, blockedLabel] = INSIGHT_KPIS.I07;
const rule = 'At least 10 percentage points down, with 30+ eligible devices in both snapshots.';

interface Cohort {
  os: string;
  version: string;
  eligible: number;
  compliant: number;
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const key = (os: string, version: string) => JSON.stringify([os, version]).toLowerCase();
const rate = (c: Cohort) => (100 * c.compliant) / c.eligible;

/** Groups for the regression check: only devices that synced in the last 24 hours. */
function aggregate(devices: ManagedDevice[], now: number) {
  const groups = new Map<string, Cohort>();
  const seen = new Set<string>();
  let stale = 0, unknown = 0, ungrouped = 0, eligible = 0;
  for (const d of devices) {
    const id = text(d?.id).toLowerCase();
    if (!id) { unknown++; continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    const sync = Date.parse(text(d?.lastSyncDateTime));
    if (sync < now - DAY) { stale++; continue; }
    const state = text(d?.complianceState).toLowerCase();
    if (!Number.isFinite(sync) || sync > now || (state !== 'compliant' && state !== 'noncompliant')) {
      unknown++;
      continue;
    }
    const os = text(d.operatingSystem);
    const version = text(d.osVersion);
    if (!os || !version || /^unknown$/i.test(os) || /^unknown$/i.test(version)) {
      ungrouped++;
      continue;
    }
    const group = key(os, version);
    const c = groups.get(group) ?? { os, version, eligible: 0, compliant: 0 };
    groups.set(group, c);
    c.eligible++;
    eligible++;
    if (state === 'compliant') c.compliant++;
  }
  return { groups, stale, unknown, ungrouped, eligible };
}

/** Every non-compliant device that Entra ID can identify, whenever it last synced, and how many it cannot. */
function entraKeys(devices: ManagedDevice[], tid: string) {
  const ids = devices.map((d) => text(d.azureADDeviceId)).filter((id) => id && id !== '00000000-0000-0000-0000-000000000000');
  return { ids: new Set(ids.map((id) => deviceKey(tid, id))), unidentified: devices.length - ids.length };
}

/** `matched` is only set when the count can be trusted. */
interface BlockContext { text: string; matched?: number; statusText?: string }

async function blockContext(tid: string, devices: ManagedDevice[], now: number): Promise<BlockContext> {
  const { ids, unidentified } = entraKeys(devices, tid);
  if (!ids.size) return { text: 'Conditional Access device match unavailable: no Entra device IDs.' };
  // The last quarter that sign-in collection reads too. The current one is never complete.
  const closed = Math.floor(now / BUCKET) * BUCKET - BUCKET;
  const stored = await safe(() => readPoints<string[]>(tid, 'blocks', closed - DAY - HOUR, closed));
  const last = stored?.at(-1);
  // Sign-ins are collected separately, so the last day can end up to an hour earlier.
  if (!stored || !last || last.at + BUCKET < closed - HOUR) {
    return { text: 'Conditional Access device match unavailable: no recent sign-in events.' };
  }
  const start = last.at + BUCKET - DAY;
  // A quiet quarter gets a block only when sign-in collection reads it together with, or again
  // after, a later event. One that was only polled while empty is not covered.
  const buckets = stored.filter(({ at }) => at >= start);
  const covered = new Set(buckets.map(({ at }) => at)).size;
  const matched = new Set<string>();
  for (const { data } of buckets) {
    for (const id of data) if (ids.has(id)) matched.add(id);
  }
  const coverage = `${covered}/${QUARTERS} quarters in the 24h to ${new Date(last.at + BUCKET).toISOString()}`;
  if (!matched.size && covered < QUARTERS) return { text: `No confirmed Conditional Access match; partial coverage (${coverage}).`, statusText: 'Building history' };
  const without = unidentified ? ` ${unidentified} more noncompliant devices have no Entra device ID and could not be checked.` : '';
  if (!matched.size && unidentified) {
    return { text: `No Conditional Access match among ${ids.size} identifiable noncompliant devices (${coverage}).${without}`, statusText: 'Incomplete' };
  }
  return {
    text: `Observed Conditional Access failures matched ${matched.size}/${ids.size} identifiable noncompliant devices (${coverage}).${without}`,
    matched: matched.size,
  };
}

function blockedKpi(context: BlockContext | undefined, known: number): Kpi {
  if (!context) {
    return known ? kpi(blockedLabel, 0, 'ok', 'None', 'No managed devices are non-compliant.')
      : na(blockedLabel, 'No managed devices have a known compliance state.');
  }
  if (context.matched === undefined) {
    return kpi(blockedLabel, 'n/a', 'in', context.statusText ?? 'Unavailable', context.text);
  }
  return kpi(blockedLabel, context.matched, context.matched ? 'wn' : 'ok', context.matched ? '24 hours' : 'None', context.text);
}

async function auditContext(g: Graph, start: number, now: number) {
  const filter = `activityDateTime ge ${new Date(start).toISOString()} and activityDateTime lt ${new Date(now).toISOString()}`;
  const events = await safe(() => g.list<{ activityDateTime: string; activityOperationType: string; activityResult: string }>(
    `/deviceManagement/auditEvents?$select=activityDateTime,activityOperationType,activityResult&$filter=${encodeURIComponent(filter)}`,
  ));
  if (!events || events.some(event => !Number.isFinite(Date.parse(text(event?.activityDateTime))) ||
      !text(event?.activityOperationType) || !text(event?.activityResult))) return 'Intune audit context unavailable.';
  const changes = events.filter((event) => {
    const at = Date.parse(text(event?.activityDateTime));
    return at >= start && at < now && /^success$/i.test(text(event.activityResult))
      && /^(create|update|patch|delete)$/i.test(text(event.activityOperationType));
  });
  return `Recorded Intune changes between snapshots: ${changes.length}. Timing does not establish deployment or causation.`;
}

export async function compliance(g: Graph, tid: string, audit: boolean, now = Date.now()): Promise<InsightResult> {
  const devices = await safe(() => g.list<ManagedDevice>(deviceInventoryPath));
  if (!devices) {
    const action = 'Check Intune licensing, DeviceManagementManagedDevices.Read.All and collection errors.';
    return {
      evidence: { id: 'I07', title, state: 'unavailable', confidence: 'unknown', status: 'in',
        coverage: 'Managed devices unavailable', action, detail: 'Could not collect a complete device inventory.' },
      kpis: INSIGHT_KPIS.I07.map((name) => na(name, action)), tables: [],
    };
  }

  const { groups, stale, unknown, ungrouped, eligible } = aggregate(devices, now);
  const { noncompliant, known } = compliancePopulation(devices);
  // Store even an empty cohort list: a missing cohort must break its comparison chain.
  const fullHistory = await safe(async () => {
    const points = await readPoints<Cohort[]>(tid, 'compliance', now - 14 * DAY, now);
    await savePoints(tid, 'compliance', [{ at: now, data: [...groups.values()] }]);
    return points;
  });
  const history = fullHistory ? fullHistory.filter((p) => p.at >= now - DAY) : null;
  const previous = history?.at(-1);
  const baseline = new Map(previous?.data.map(c => [key(c.os, c.version), c]));
  const comparisons = [];
  for (const [id, current] of groups) {
    const prior = baseline.get(id);
    if (!prior || prior.eligible < MIN_DEVICES || current.eligible < MIN_DEVICES) continue;
    // Cross-multiply before rounding: e.g. 80% -> 70% is exactly a 10-point drop.
    const drop = 10 * (prior.compliant * current.eligible - current.compliant * prior.eligible)
      >= prior.eligible * current.eligible;
    comparisons.push({ prior, current, drop, delta: rate(current) - rate(prior) });
  }
  // Drops first, so the top rows are exactly the ones that the KPI counts.
  comparisons.sort((a, b) => Number(b.drop) - Number(a.drop) || a.delta - b.delta);
  const drops = comparisons.filter(c => c.drop).length;
  const ready = comparisons.length > 0;
  const cohorts = [...groups.values()];
  const large = cohorts.some(c => c.eligible >= MIN_DEVICES);
  const allStale = stale > 0 && !eligible && !unknown && !ungrouped;
  const state = ready ? 'ready' : allStale ? 'delayed' : history && !previous && large ? 'warming' : 'incomplete';
  const status = drops ? 'wn' : ready ? 'ok' : 'in';
  const coverage = `${eligible} eligible (synced within 24h), ${stale} stale, ${unknown} unknown state or sync, ${ungrouped} missing OS/version; ${comparisons.length}/${groups.size} groups compared.`;
  const action = drops ? 'Review device check-ins and compliance policies for the affected OS versions.'
    : ready ? 'Continue monitoring eligible OS versions.'
    : !history ? 'Check compliance history storage.'
    : state === 'warming' ? 'Wait for the next snapshot within 24h.'
    : 'Check device reporting and confirm at least 30 eligible devices per OS version in both snapshots.';
  const detail = ready && previous
    ? `OS/version groups down at least 10 pp since ${new Date(previous.at).toISOString()}: ${drops}.`
    : `No comparable snapshots. ${rule}`;
  const context = noncompliant.length ? await blockContext(tid, noncompliant, now) : undefined;
  const changes = audit && drops && previous ? await auditContext(g, previous.at, now) : undefined;

  const charts: ServiceChart[] = [];
  if (fullHistory?.length) {
    const byDay = new Map<string, { eligible: number; compliant: number }>();
    for (const pt of [...fullHistory, { at: now, data: cohorts }]) {
      const day = new Date(pt.at).toISOString().slice(0, 10);
      const tot = pt.data.reduce((s, c) => s + c.eligible, 0);
      const comp = pt.data.reduce((s, c) => s + c.compliant, 0);
      if (tot > 0) byDay.set(day, { eligible: tot, compliant: comp });
    }
    const dayPoints = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));
    if (dayPoints.length >= 2) {
      charts.push({
        id: 'intune-compliance-trend',
        kind: 'timeseries',
        variant: 'line',
        compact: true,
        title: 'Compliance rate of recently synced devices',
        subtitle: 'Devices synced within 24 hours of each daily snapshot',
        unit: '%',
        series: [{ key: 'compliancePct', label: 'Compliance', tone: 'success' }],
        points: dayPoints.map(([day, v]) => ({
          label: new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
          values: { compliancePct: Number(((100 * v.compliant) / v.eligible).toFixed(1)) },
        })),
      });
    }
  }

  let sync24h = 0, sync7d = 0, sync30d = 0, syncOld = 0;
  for (const d of devices) {
    const s = Date.parse(text(d?.lastSyncDateTime));
    if (!Number.isFinite(s) || s > now) continue;
    const ageMs = now - s;
    if (ageMs <= DAY) sync24h++;
    else if (ageMs <= 7 * DAY) sync7d++;
    else if (ageMs <= 30 * DAY) sync30d++;
    else syncOld++;
  }
  if (sync24h + sync7d + sync30d + syncOld > 0) {
    charts.push({
      id: 'intune-sync-freshness',
      kind: 'bars',
      orientation: 'vertical',
      compact: true,
      title: 'Managed device sync freshness',
      subtitle: 'Time since last Intune check-in across managed devices',
      items: [
        { label: '<24h', value: sync24h, tone: 'success' },
        { label: '1–7d', value: sync7d, tone: 'info' },
        { label: '7–30d', value: sync30d, tone: sync30d ? 'warning' : 'muted' },
        { label: '>30d', value: syncOld, tone: syncOld ? 'danger' : 'muted' },
      ],
    });
  }

  if (cohorts.length > 0) {
    const compareMap = new Map(comparisons.map((c) => [key(c.current.os, c.current.version), c]));
    const osItems = [...cohorts]
      .sort((a, b) => rate(a) - rate(b) || b.eligible - a.eligible)
      .slice(0, 8)
      .map((c) => {
        const curPct = Number(rate(c).toFixed(1));
        const cmp = compareMap.get(key(c.os, c.version));
        const prevPct = cmp ? Number(rate(cmp.prior).toFixed(1)) : undefined;
        const deltaStr = cmp ? ` · ${cmp.delta >= 0 ? '+' : ''}${cmp.delta.toFixed(1)} pp` : '';
        const tone: ChartTone = cmp?.drop || curPct < 80 ? 'danger' : curPct < 95 ? 'warning' : 'success';
        return {
          label: `${c.os} ${c.version}`,
          value: curPct,
          ...(prevPct !== undefined ? { secondaryValue: prevPct, secondaryLabel: 'Previous' } : {}),
          tone,
          detail: `${c.compliant}/${c.eligible} compliant${deltaStr}`,
        };
      });
    charts.push({
      id: 'intune-os-compliance',
      kind: 'bars',
      orientation: 'horizontal',
      title: 'Device compliance by OS & version',
      subtitle: 'Devices synced in the last 24 hours (marker shows prior snapshot)',
      unit: '%',
      items: osItems,
    });
  }

  return {
    evidence: {
      id: 'I07', title, state, status, asOf: new Date(now).toISOString(), coverage, action,
      confidence: ready ? 'medium' : 'unknown', detail, deviceContext: context?.text, auditContext: changes,
    },
    kpis: [ready ? kpi(label, drops, status, drops ? 'Review' : 'No regression', rule) : na(label, detail), blockedKpi(context, known)],
    charts,
    tables: ready ? [{
      title: 'Fresh device compliance by OS version',
      columns: ['OS', 'Version', 'Previous eligible', 'Eligible', 'Previous', 'Current', 'Change', 'Regression'],
      rows: comparisons.slice(0, Math.max(8, drops)).map(({ prior, current, delta, drop }) => [
        current.os, current.version, String(prior.eligible), String(current.eligible),
        `${rate(prior).toFixed(1)}%`, `${rate(current).toFixed(1)}%`, `${delta.toFixed(1)} pp`, drop ? 'Yes' : 'No',
      ]),
    }] : [],
  };
}
