import type { LicenseBasis, StoragePool } from '@hub/shared';
import { readPoints, savePoints } from '../insights/history';
import { INCOMPLETE, type Attempt } from './kit';
import { reportDate } from './workspaces';

const DAY = 86_400_000;
const KIND = 'storage:sharepoint';
/** Two checks look back 28 days each, and their reports can be up to 7 days apart. */
const LOOKBACK_DAYS = 35;

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/** Storage of all sites per report date. One unreadable site would make the total too low, so it voids that date. */
export async function storagePool(tid: string, report: Attempt<any[]>, now: number): Promise<StoragePool> {
  const none = (reason: string): StoragePool => ({ points: [], reason });
  if (report.failed) return none(report.failed === 'denied' ? 'Needs Reports.Read.All.' : INCOMPLETE);
  const at = reportDate(report.data, now);
  if (at === undefined) return none('The SharePoint usage report is missing or more than 7 days old.');
  const active = report.data.filter((r) => r.isDeleted !== true);
  const readable = active.every((r) => r.isDeleted === false && Number.isSafeInteger(r.storageUsedInBytes) && r.storageUsedInBytes >= 0);
  if (!active.length || !readable) return none('The SharePoint usage report has sites without a readable storage value, so the total is not known.');
  const bytes = active.reduce((sum, r) => sum + r.storageUsedInBytes, 0);
  try {
    await savePoints(tid, KIND, [{ at, data: { bytes } }]);
    const earlier = await readPoints<{ bytes: number }>(tid, KIND, at - LOOKBACK_DAYS * DAY, at);
    return { points: [...earlier.map((p) => ({ day: day(p.at), bytes: p.data.bytes })), { day: day(at), bytes }] };
  } catch {
    return none('Earlier storage totals could not be read from the database. Refresh the service to try again.');
  }
}

/** Plans such as SHAREPOINTENTERPRISE or SHAREPOINTSTORAGE. SHAREPOINTWAC is Office for the web. */
const SHAREPOINT_PLAN = /^SHAREPOINT(?!WAC)/i;

/** Seats of the products that can change the storage Microsoft provides. Undefined when one cannot be read. */
export function licenseBasis(skus: any[]): LicenseBasis | undefined {
  const basis: LicenseBasis = {};
  for (const sku of skus) {
    if (!Array.isArray(sku?.servicePlans)) return undefined;
    if (!sku.servicePlans.some((p: any) => SHAREPOINT_PLAN.test(String(p?.servicePlanName ?? '')))) continue;
    const seats = sku.prepaidUnits?.enabled;
    if (typeof sku.skuId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sku.skuId) || !Number.isSafeInteger(seats) || seats < 0) return undefined;
    if (seats) basis[sku.skuId.toLowerCase()] = seats;
  }
  return basis;
}
