import type { DataTable, HealthItems, InsightResult, Kpi, ServiceChart, Status } from '@hub/shared';
import type { Graph } from '../graph';
import type { StoredList } from '../details';

export type Collector = (g: Graph, tid: string) => Promise<{
  kpis: Kpi[]; tables: DataTable[]; charts?: ServiceChart[]; findings?: InsightResult[]; healthItems?: HealthItems;
  lists?: StoredList[];
}>;

export const kpi = (label: string, value: string | number, status: Status, statusText: string, hint: string): Kpi => ({
  label,
  value: String(value),
  status,
  statusText,
  hint,
});

export const na = (label: string, hint = 'Needs a permission or license this tenant has not granted'): Kpi =>
  kpi(label, 'n/a', 'in', 'No data', hint);

export const level = (n: number, bad: Status = 'wn'): Status => (n > 0 ? bad : 'ok');
export const pct = (used: number, quota: number) => (quota > 0 ? Math.round((used / quota) * 100) : 0);
export const daysSince = (iso?: string) => (iso ? (Date.now() - Date.parse(iso)) / 864e5 : Infinity);
export const daysLeft = (iso: string) => Math.ceil((Date.parse(iso) - Date.now()) / 864e5);
export const size = (b: number) =>
  b >= 1024 ** 4 ? `${(b / 1024 ** 4).toFixed(1)} TB` : `${(b / 1024 ** 3).toFixed(1)} GB`;

// A missing permission or license should blank one KPI, not fail the whole page.
export const safe = async <T>(fn: () => Promise<T>): Promise<T | null> => {
  try {
    return await fn();
  } catch {
    return null;
  }
};
