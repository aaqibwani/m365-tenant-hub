import type { Kpi, ServiceKey, ServiceSnapshot } from '@hub/shared';
import { snapshotNearDate } from '../store';

const TREND_LABELS = new Set([
  'Failed messages, 24h',
  'Pending messages, 24h',
]);

function parseNumericValue(value: string): number | null {
  if (value === 'n/a' || value.includes('%')) return null;
  const n = Number(value.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function applyTrendToKpi(current: Kpi, previous: Kpi | undefined): Kpi {
  if (!previous || !TREND_LABELS.has(current.label)) return current;
  const cur = parseNumericValue(current.value);
  const prev = parseNumericValue(previous.value);
  if (cur === null || prev === null) return current;
  if (cur === prev) {
    return { ...current, trend: 'flat', trendDetail: `Same as ~7d ago (${prev})` };
  }
  const up = cur > prev;
  return {
    ...current,
    trend: up ? 'up' : 'down',
    trendDetail: `${prev} → ${cur} vs ~7d ago`,
    hint: up && current.label.includes('Failed')
      ? `${current.hint} Rising vs last week—investigate mail flow.`
      : current.hint,
  };
}

/** Enriches KPIs using a snapshot from roughly seven days earlier when available. */
export async function applyTrends(tid: string, snap: ServiceSnapshot): Promise<ServiceSnapshot> {
  const older = await snapshotNearDate(tid, snap.service, 7);
  if (!older?.kpis.length) return snap;
  const byLabel = new Map(older.kpis.map((k) => [k.label, k]));
  return {
    ...snap,
    kpis: snap.kpis.map((k) => applyTrendToKpi(k, byLabel.get(k.label))),
  };
}

export const trendTrackedServices: ServiceKey[] = ['exchange'];