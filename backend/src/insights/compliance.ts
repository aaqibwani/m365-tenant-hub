import type { InsightResult } from '@hub/shared';
import type { Graph } from '../graph';
import { enabled } from '../config';
import { kpi, na, safe } from '../collectors/kit';
import { deviceKey, readPoints, savePoints } from './history';

const DAY = 86_400_000;
const BUCKET = 15 * 60_000;
const MIN_DEVICES = 30;
const title = 'Intune compliance regression';
const label = 'OS versions with compliance drops';
const rule = 'At least 10 percentage points down, with 30+ eligible devices in both snapshots.';

interface Device {
  id?: string;
  operatingSystem?: string;
  osVersion?: string;
  complianceState?: string;
  lastSyncDateTime?: string;
  azureADDeviceId?: string;
}

interface Cohort {
  os: string;
  version: string;
  eligible: number;
  compliant: number;
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const key = (os: string, version: string) => JSON.stringify([os, version]).toLowerCase();
const rate = (c: Cohort) => (100 * c.compliant) / c.eligible;

function aggregate(devices: Device[], tid: string, now: number) {
  const groups = new Map<string, Cohort>();
  const seen = new Set<string>();
  const noncompliant = new Set<string>();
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
    else {
      const aad = text(d.azureADDeviceId);
      if (aad && aad !== '00000000-0000-0000-0000-000000000000') noncompliant.add(deviceKey(tid, aad));
    }
  }
  return { groups, noncompliant, stale, unknown, ungrouped, eligible };
}

async function blockContext(tid: string, ids: Set<string>, now: number) {
  if (!ids.size) return 'Conditional Access device match unavailable: no Entra device IDs.';
  const end = Math.floor(now / BUCKET) * BUCKET;
  const buckets = await safe(() => readPoints<string[]>(tid, 'blocks', end - DAY, end));
  if (!buckets?.length || buckets[buckets.length - 1].at < end - 5 * BUCKET) {
    return 'Conditional Access device match unavailable.';
  }
  const matched = new Set<string>();
  for (const { data } of buckets) {
    for (const id of data) if (ids.has(id)) matched.add(id);
  }
  const coverage = `${buckets.length}/96 quarters in the last 24h`;
  if (!matched.size && buckets.length < 96) return `No confirmed Conditional Access match; partial coverage (${coverage}).`;
  return `Observed Conditional Access failures matched ${matched.size}/${ids.size} identifiable noncompliant devices (${coverage}).`;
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
  const devices = await safe(() => g.list<Device>(
    '/deviceManagement/managedDevices?$select=id,operatingSystem,osVersion,lastSyncDateTime,complianceState,azureADDeviceId',
  ));
  if (!devices) {
    const action = 'Check Intune licensing, DeviceManagementManagedDevices.Read.All and collection errors.';
    return {
      evidence: { id: 'I07', title, state: 'unavailable', confidence: 'unknown', status: 'in',
        coverage: 'Managed devices unavailable', action, detail: 'Could not collect a complete device inventory.' },
      kpis: [na(label, action)], tables: [],
    };
  }

  const { groups, noncompliant, stale, unknown, ungrouped, eligible } = aggregate(devices, tid, now);
  // Store even an empty cohort list: a missing cohort must break its comparison chain.
  const history = await safe(async () => {
    const points = await readPoints<Cohort[]>(tid, 'compliance', now - DAY, now);
    await savePoints(tid, 'compliance', [{ at: now, data: [...groups.values()] }]);
    return points;
  });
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
  comparisons.sort((a, b) => a.delta - b.delta);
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
  const hasFailures = cohorts.some(c => c.eligible > c.compliant);
  const context = hasFailures && enabled(tid, 'I02') ? await blockContext(tid, noncompliant, now) : undefined;
  const changes = audit && drops && previous ? await auditContext(g, previous.at, now) : undefined;
  return {
    evidence: {
      id: 'I07', title, state, status, asOf: new Date(now).toISOString(), coverage, action,
      confidence: ready ? 'medium' : 'unknown', detail, deviceContext: context, auditContext: changes,
    },
    kpis: [ready ? kpi(label, drops, status, drops ? 'Review' : 'No regression', rule) : na(label, action)],
    tables: ready ? [{
      title: 'Fresh device compliance by OS version',
      columns: ['OS', 'Version', 'Previous eligible', 'Eligible', 'Previous', 'Current', 'Change', 'Regression'],
      rows: comparisons.slice(0, 8).map(({ prior, current, delta, drop }) => [
        current.os, current.version, String(prior.eligible), String(current.eligible),
        `${rate(prior).toFixed(1)}%`, `${rate(current).toFixed(1)}%`, `${delta.toFixed(1)} pp`, drop ? 'Yes' : 'No',
      ]),
    }] : [],
  };
}
