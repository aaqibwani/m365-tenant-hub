import type { InsightResult, Kpi, ServiceChart } from '@hub/shared';
import { kpi, safe } from '../collectors/kit';
import type { Graph } from '../graph';
import { INSIGHT_KPIS } from './evidence';
import { deviceKey, readPoints, savePoints } from './history';

const WINDOW = 15 * 60_000;
const HOUR = 4 * WINDOW;
const DAY = 24 * HOUR;
const DAYS = 28;
const MIN_ATTEMPTS = 100;
const MIN_USERS = 10;
const title = 'Interactive sign-in failure clusters';
const iso = (at: number) => new Date(at).toISOString();
const floor = (at: number, period: number) => Math.floor(at / period) * period;

// Silent sign-in, enrollment/MFA prompts, device challenge, KMSI, external
// challenge, consent, reauthentication and automatic service retry interrupts.
const routine = new Set([50058, 50072, 50074, 50076, 50079, 50097, 50140, 50158, 65001, 70046, 90025]);

interface SignIn {
  id: string;
  createdDateTime: string;
  isInteractive: boolean;
  appId: string;
  userId: string;
  status: { errorCode: number };
  conditionalAccessStatus?: string;
  appliedConditionalAccessPolicies?: { result?: string }[];
  deviceDetail?: { deviceId?: string };
}

type App = { appId: string; attempts: number; usersByError: Record<string, number> };
type Point = { at: number; data: App[] };
type Coverage = { enough: number; seen: number };
type Counter = { attempts: number; failures: Map<number, Set<string>> };

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value) && !/^[0-]+$/.test(value);
}

function aggregate(rows: SignIn[], tid: string, start: number, end: number) {
  const buckets = Array.from({ length: (end - start) / WINDOW }, (_, i) => ({
    at: start + i * WINDOW, apps: new Map<string, Counter>(), devices: new Set<string>(),
    missingUsers: new Set<string>(), events: 0,
  }));
  const seen = new Map<string, SignIn>();
  let policiesKnown = true;
  for (const row of rows) {
    if (typeof row?.createdDateTime !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(row.createdDateTime)) return;
    const time = Date.parse(row.createdDateTime);
    if (!Number.isFinite(time) || time < start || time > end) return;
    // v1.0 only documents ge/le on createdDateTime. Use half-open buckets locally.
    if (time === end || row.isInteractive === false) continue;
    const code = row.status?.errorCode;
    if (row.isInteractive !== true || !validId(row.id) || !Number.isSafeInteger(code) || code < 0) return;
    const previous = seen.get(row.id);
    if (previous) {
      if (previous.createdDateTime !== row.createdDateTime || previous.appId !== row.appId ||
          previous.userId !== row.userId || previous.status.errorCode !== code) return;
      continue;
    }
    seen.set(row.id, row);
    const bucket = buckets[Math.floor((time - start) / WINDOW)];
    bucket.events++;
    const policies = row.appliedConditionalAccessPolicies;
    if (!Array.isArray(policies) || policies.some(p => typeof p?.result !== 'string')) policiesKnown = false;
    const device = row.deviceDetail?.deviceId;
    if (code !== 0 && validId(device) && (row.conditionalAccessStatus === 'failure' ||
        (Array.isArray(policies) && policies.some(p => p?.result === 'failure')))) {
      bucket.devices.add(deviceKey(tid, device));
    }
    if (routine.has(code)) continue;
    if (!validId(row.appId)) return;
    const appId = row.appId.toLowerCase();
    const app = bucket.apps.get(appId) ?? { attempts: 0, failures: new Map<number, Set<string>>() };
    bucket.apps.set(appId, app);
    if (code !== 0) {
      // An unidentified failure cannot be counted as a distinct user or a success.
      if (!validId(row.userId)) {
        bucket.missingUsers.add(appId);
        continue;
      }
      const users = app.failures.get(code) ?? new Set<string>();
      const user = row.userId.toLowerCase();
      if (users.has(user)) continue; // Collapse retries in both numerator and denominator.
      users.add(user);
      app.failures.set(code, users);
    }
    app.attempts++;
  }

  const points: Point[] = buckets.map(({ at, apps, missingUsers }) => ({
    at,
    data: [...apps].filter(([id, a]) => !missingUsers.has(id) && a.attempts >= MIN_ATTEMPTS)
      .map(([appId, a]) => ({
        appId, attempts: a.attempts,
        usersByError: Object.fromEntries([...a.failures].map(([code, users]) => [code, users.size])),
      })),
  }));
  return {
    points, seenApps: new Set(buckets.flatMap((b) => [...b.apps.keys()])).size, blocks: buckets.map(({ at, devices }) => ({ at, data: [...devices].sort() })),
    policiesKnown, missing: buckets.reduce((n, b) => n + b.missingUsers.size, 0),
    latest: buckets.filter(b => b.events > 0).at(-1)?.at,
  };
}

// Pool eligible quarters from the same UTC hour on each of the previous 28
// dates. A measured app with no such error contributes attempts and zero failures.
function baseline(history: Point[], hour: number) {
  const totals = new Map<string, { attempts: number; days: Set<number>; failures: Map<string, number> }>();
  for (const point of history) {
    const age = hour - floor(point.at, HOUR);
    if (age < DAY || age > DAYS * DAY || age % DAY !== 0) continue;
    for (const app of point.data) {
      if (!Number.isSafeInteger(app.attempts) || app.attempts < MIN_ATTEMPTS) continue;
      const total = totals.get(app.appId) ?? { attempts: 0, days: new Set<number>(), failures: new Map<string, number>() };
      total.days.add(age);
      total.attempts += app.attempts;
      for (const [code, count] of Object.entries(app.usersByError)) {
        if (!Number.isSafeInteger(count) || count < 0 || count > app.attempts) throw new Error('Invalid sign-in history');
        total.failures.set(code, (total.failures.get(code) ?? 0) + count);
      }
      totals.set(app.appId, total);
    }
  }
  return totals;
}

const percent = (rate: number) => `${(100 * rate).toFixed(2)}%`;

function compare(points: Point[], history: Point[]) {
  const hours = new Set(points.map(p => floor(p.at, HOUR)));
  const bases = new Map([...hours].map(hour => [hour, baseline(history, hour)]));
  const clusters = new Map<string, string[]>();
  const apps = new Set<string>();
  let eligible = 0;
  let compared = 0;
  let days = 0;
  for (let i = 1; i < points.length; i++) {
    const first = points[i - 1];
    const second = points[i];
    const next = new Map(second.data.map(a => [a.appId, a]));
    for (const a of first.data) {
      const b = next.get(a.appId);
      if (!b) continue;
      eligible++;
      apps.add(a.appId);
      const left = bases.get(floor(first.at, HOUR))!.get(a.appId);
      const right = bases.get(floor(second.at, HOUR))!.get(a.appId);
      days = Math.max(days, Math.min(left?.days.size ?? 0, right?.days.size ?? 0));
      if (left?.days.size !== DAYS || right?.days.size !== DAYS) continue;
      compared++;
      for (const [code, users] of Object.entries(a.usersByError)) {
        const later = b.usersByError[code] ?? 0;
        if (users < MIN_USERS || later < MIN_USERS) continue;
        const rateA = users / a.attempts;
        const rateB = later / b.attempts;
        const baseA = (left.failures.get(code) ?? 0) / left.attempts;
        const baseB = (right.failures.get(code) ?? 0) / right.attempts;
        if (rateA < 2 * baseA || rateB < 2 * baseB) continue;
        // Longer runs appear once, with their most recent qualifying pair.
        clusters.set(`${a.appId}:${code}`, [
          a.appId, code, iso(first.at), `${users}/${a.attempts}`, `${later}/${b.attempts}`,
          `${percent(rateA)} / ${percent(rateB)}`, `${percent(baseA)} / ${percent(baseB)}`,
        ]);
      }
    }
  }
  return { eligible, compared, days, apps: apps.size, rows: [...clusters.values()] };
}

/** How much of the tenant the detector can see. Without this, "0 clusters" looks like full coverage. */
function coverageKpi({ enough, seen }: Coverage): Kpi {
  return kpi(INSIGHT_KPIS.I02[1], `${enough} of ${seen}`, 'in', 'Coverage',
    `Apps with at least ${MIN_ATTEMPTS} interactive attempts in two consecutive 15-minute windows of the last measured hour. Failures in other apps are not evaluated.`);
}

function pending(
  state: Exclude<InsightResult['evidence']['state'], 'ready'>, detail: string, action: string,
  coverage = 'No complete comparison', asOf?: string, apps?: Coverage,
): InsightResult {
  return {
    evidence: { id: 'I02', title, state, detail, action, coverage, asOf, confidence: 'unknown', status: 'in' },
    kpis: apps ? [coverageKpi(apps)] : [], tables: [],
  };
}

function buildSignInTrendChart(points: Point[], history: Point[], end: number): ServiceChart[] {
  const recentCutoff = end - DAY;
  const combined = [...history.filter((p) => p.at >= recentCutoff), ...points]
    .sort((a, b) => a.at - b.at);
  const byBucket = new Map<number, { attempts: number; failures: number }>();
  for (const pt of combined) {
    let attempts = 0;
    let failures = 0;
    for (const app of pt.data) {
      attempts += app.attempts;
      for (const n of Object.values(app.usersByError)) failures += n;
    }
    if (attempts > 0) byBucket.set(pt.at, { attempts, failures });
  }
  const seriesPoints = [...byBucket.entries()]
    .sort(([a], [b]) => a - b)
    .slice(-24)
    .map(([at, v]) => ({
      label: new Date(at).toISOString().slice(11, 16),
      values: { failureRate: Number(((100 * v.failures) / v.attempts).toFixed(2)) },
    }));
  if (seriesPoints.length < 2) return [];

  let baseAttempts = 0;
  let baseFailures = 0;
  for (const pt of history) {
    if (pt.at >= recentCutoff) continue;
    for (const app of pt.data) {
      baseAttempts += app.attempts;
      for (const n of Object.values(app.usersByError)) baseFailures += n;
    }
  }
  const baselinePct = baseAttempts > 0 ? Number(((100 * baseFailures) / baseAttempts).toFixed(2)) : undefined;

  return [{
    id: 'entra-signin-failure-trend',
    kind: 'timeseries',
    variant: 'line',
    compact: true,
    title: 'Interactive sign-in failure rate (UTC)',
    subtitle: '15-minute failure rate across eligible apps vs. historical baseline',
    unit: '%',
    series: [{ key: 'failureRate', label: 'Failure rate', tone: 'warning' }],
    points: seriesPoints,
    ...(baselinePct !== undefined ? { referenceLine: { label: `28d avg (${baselinePct}%)`, value: baselinePct } } : {}),
  }];
}

const readSignIns = (g: Graph, start: number, end: number) => {
  const filter = `createdDateTime ge ${iso(start)} and createdDateTime le ${iso(end)}`;
  return g.list<SignIn>(`/auditLogs/signIns?$filter=${encodeURIComponent(filter)}&$top=1000`);
};

/**
 * Reads quiet quarters again when they have left the regular one-hour window. They were empty
 * when polled, but their events can arrive hours later. Call this only after a later event was
 * seen, and before the blocks of this poll are saved. Returns false if the read failed. The
 * quarters then stay unmeasured and the next poll retries.
 */
async function rereadQuiet(g: Graph, tid: string, start: number, end: number): Promise<boolean> {
  const since = end - DAY - HOUR;
  const [polled, measured] = await Promise.all([
    readPoints<unknown>(tid, 'polls', since, start + WINDOW), readPoints<unknown>(tid, 'blocks', since, start + WINDOW),
  ]);
  const done = new Set(measured.map(({ at }) => at));
  const quiet = polled.map(({ at }) => at).filter((at) => !done.has(at));
  if (!quiet.length) return true;
  // The quarter before the gap may have been cut short by the same delay, so it is included.
  const from = Math.min(...quiet) - WINDOW;
  // The regular window already has `start` itself, but not the quarter before it.
  const to = Math.min(Math.max(...quiet) + WINDOW, start);
  const rows = await safe(() => readSignIns(g, from, to));
  const batch = Array.isArray(rows) && aggregate(rows, tid, from, to);
  if (!batch) return false;
  await savePoints(tid, 'signins', batch.points);
  await savePoints(tid, 'blocks', batch.blocks);
  return true;
}

export async function signInClusters(g: Graph, tid: string, now = Date.now()): Promise<InsightResult> {
  // Hold back one full quarter for ingestion. Rebuild the last hour on every
  // 30-minute poll so a run straddling polls is checked and late rows replace, not add.
  const end = floor(now, WINDOW) - WINDOW;
  const start = end - HOUR;
  let rows: SignIn[];
  try {
    rows = await readSignIns(g, start, end);
  } catch (error) {
    if (error instanceof Error && /Graph (401|403)/.test(error.message)) {
      return pending('unavailable', 'Cannot read interactive sign-ins.', 'Check AuditLog.Read.All and Entra ID P1 or P2.');
    }
    return pending('incomplete', 'Graph did not return all sign-in pages.', 'Retry collection before comparing rates.');
  }
  const batch = Array.isArray(rows) && aggregate(rows, tid, start, end);
  if (!batch) return pending('incomplete', 'Sign-in data was invalid or inconsistent.', 'Check the sign-in logs and retry.');
  const { points, blocks, policiesKnown, missing, latest, seenApps } = batch;
  const policies = `CA policy details ${policiesKnown ? 'available' : 'unknown'}`;
  try {
    // A quiet quarter at the end can also be late ingestion, so it is kept apart from the measured
    // ones. It counts as covered only when it is read again after a later event.
    const reread = latest === undefined || latest < start || await rereadQuiet(g, tid, start, end);
    await savePoints(tid, 'polls', blocks.filter(p => latest === undefined || p.at > latest).map(({ at }) => ({ at, data: [] })));
    if (latest !== undefined) {
      await savePoints(tid, 'blocks', blocks.filter(p => p.at <= latest && (reread || p.at > start)));
      await savePoints(tid, 'signins', points.filter(p => p.at <= latest));
    }
    if (latest === undefined || latest < end - WINDOW) {
      return pending('delayed', 'No interactive events in the latest closed window. Low traffic or ingestion lag is possible.',
        'Recheck after the next poll.', 'Insufficient recent activity', latest === undefined ? undefined : iso(latest + WINDOW));
    }
    const hasVolume = points.some((p, i) => i > 0 && p.data.length && points[i - 1].data.length);
    const history = hasVolume ? await readPoints<App[]>(tid, 'signins', floor(start, HOUR) - DAYS * DAY, start) : [];
    const { rows: matches, eligible, compared, days, apps } = compare(points, history);
    const seen = { enough: apps, seen: seenApps };
    const coverage = `${compared}/${eligible} eligible app-window pairs compared; ${missing} app windows missing user IDs; ${policies}.`;
    const asOf = iso(end);
    if (!eligible) {
      return pending('incomplete', 'No app had two consecutive complete windows with at least 100 attempts each.',
        'Wait for sufficient interactive sign-ins.', coverage, asOf, seen);
    }
    if (!compared || (!matches.length && compared < eligible)) {
      return pending('warming', `Building a 28-day same-hour baseline (best pair: ${days}/28 days).`,
        'Keep collecting comparable UTC windows.', coverage, asOf, seen);
    }
    if (!matches.length && missing) {
      return pending('incomplete', 'Unidentified failures prevent a complete comparison.',
        'Check user ID availability in Entra sign-in logs.', coverage, asOf, seen);
    }
    const charts = buildSignInTrendChart(points, history, end);
    const status = matches.length ? 'wn' : 'ok';
    const detail = `${matches.length} app/error clusters in the last measured hour. Each needs ≥100 attempts, ≥10 affected users and ≥2× the 28-day same-hour rate in both 15-minute windows.`;
    return {
      evidence: {
        id: 'I02', title, state: 'ready', status, asOf, coverage, confidence: 'medium', detail,
        action: matches.length ? 'Review these apps and error codes in Entra sign-in logs.' : 'Continue monitoring interactive sign-ins.',
      },
      kpis: [
        { label: INSIGHT_KPIS.I02[0], value: String(matches.length), status, statusText: matches.length ? 'Review' : 'None detected', hint: detail },
        coverageKpi(seen),
      ],
      charts,
      tables: matches.length ? [{
        title: 'Sustained failures by application and error',
        columns: ['Application ID', 'Error', 'Start (UTC)', 'Users/attempts 1', 'Users/attempts 2', 'Rates 1 / 2', 'Baseline 1 / 2'],
        rows: matches,
      }] : [],
    };
  } catch {
    return pending('unavailable', 'Sign-in history unavailable.', 'Check history storage and retry collection.');
  }
}
