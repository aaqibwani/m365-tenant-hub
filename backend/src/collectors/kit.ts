import type { DataTable, HealthItems, InsightResult, Kpi, LicenseBasis, ServiceChart, Status, StoragePool } from '@hub/shared';
import type { Graph } from '../graph';
import type { StoredList } from '../details';

export type Collector = (g: Graph, tid: string) => Promise<{
  kpis: Kpi[]; tables: DataTable[]; charts?: ServiceChart[]; findings?: InsightResult[]; healthItems?: HealthItems;
  lists?: StoredList[]; storagePool?: StoragePool; licenseBasis?: LicenseBasis; messageIds?: string[];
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
const RANK: Record<Status, number> = { ok: 0, in: 1, wn: 2, cr: 3 };
/** The more severe status. Informational outranks healthy. */
export const worse = (a: Status, b: Status): Status => (RANK[b] > RANK[a] ? b : a);
export const pct = (used: number, quota: number) => (quota > 0 ? Math.round((used / quota) * 100) : 0);
export const daysSince = (iso?: string) => (iso ? (Date.now() - Date.parse(iso)) / 864e5 : Infinity);
export const daysLeft = (iso: string) => Math.ceil((Date.parse(iso) - Date.now()) / 864e5);
export const size = (b: number) =>
  b >= 1024 ** 4 ? `${(b / 1024 ** 4).toFixed(1)} TB` : `${(b / 1024 ** 3).toFixed(1)} GB`;

/** A read that keeps why it failed. Only 401 and 403 mean that access is missing. */
export type Attempt<T> = { data: T; failed?: undefined } | { data: null; failed: 'denied' | 'incomplete' };

export const attempt = async <T>(fn: () => Promise<T>): Promise<Attempt<T>> => {
  try {
    return { data: await fn() };
  } catch (error) {
    const denied = error instanceof Error && /^Graph 40[13]\b/.test(error.message);
    return { data: null, failed: denied ? 'denied' : 'incomplete' };
  }
};

export const INCOMPLETE = 'Microsoft Graph did not return complete data. Refresh the service to try again.';

/** The n/a card for a failed read: `needs` names the permission, and is shown only when access was denied. */
export const unread = (label: string, failed: 'denied' | 'incomplete', needs: string): Kpi =>
  failed === 'denied' ? kpi(label, 'n/a', 'in', 'No access', needs) : kpi(label, 'n/a', 'in', 'Incomplete', INCOMPLETE);

// A missing permission or license should blank one KPI, not fail the whole page.
export const safe = async <T>(fn: () => Promise<T>): Promise<T | null> => {
  try {
    return await fn();
  } catch {
    return null;
  }
};
