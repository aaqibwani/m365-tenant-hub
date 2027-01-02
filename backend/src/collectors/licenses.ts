import { calibrate, KPI_ACTIONS, type Kpi } from '@hub/shared';
import { z } from 'zod';
import type { StoredList } from '../details';
import { opens } from '../details/core';
import { licenseErrorList, type LicenseError } from '../details/licensing';
import type { Graph } from '../graph';
import { attempt, kpi, na, unread } from './kit';

export const LICENSE_ERRORS = { minutes: 60, users: 5 } as const;
const LABEL = 'License assignment failures';
// Graph returns licenseAssignmentStates only when it is selected.
const PATH = '/users?$select=id,displayName,userPrincipalName,licenseAssignmentStates&$top=999';

const user = z.object({
  id: z.string().min(1), displayName: z.unknown(), userPrincipalName: z.unknown(), licenseAssignmentStates: z.array(z.unknown()),
});
const assignment = z.object({ state: z.string(), skuId: z.string().min(1), error: z.string().nullish(), lastUpdatedDateTime: z.unknown() });

/** One failure is a user, product and error. Assignments through several groups count once. */
export async function licenseFailures(g: Graph, names: Map<string, string>, now: number): Promise<{ card: Kpi; list?: StoredList }> {
  const read = await attempt(() => g.list<unknown>(PATH));
  if (read.failed) return { card: unread(LABEL, read.failed, 'Needs User.Read.All') };
  if (!read.data.length) return { card: na(LABEL, 'Microsoft Graph returned no users.') };

  const found = new Map<string, LicenseError>();
  let unknown = 0;
  for (const row of read.data) {
    const u = user.safeParse(row).data;
    if (!u) {
      unknown++;
      continue;
    }
    for (const entry of u.licenseAssignmentStates) {
      const a = assignment.safeParse(entry).data;
      if (!a) {
        unknown++;
        continue;
      }
      if (!/^(?:error|activewitherror)$/i.test(a.state)) continue;
      const since = typeof a.lastUpdatedDateTime === 'string' ? Date.parse(a.lastUpdatedDateTime) : NaN;
      if (!Number.isFinite(since)) {
        unknown++;
        continue;
      }
      const sku = a.skuId.toLowerCase();
      const error = a.error || 'Other';
      const key = JSON.stringify([u.id.toLowerCase(), sku, error]);
      const known = found.get(key);
      if (known && known.since <= since) continue;
      found.set(key, { key, userId: u.id, name: u.displayName, upn: u.userPrincipalName, sku, product: names.get(sku) ?? a.skuId, error, state: a.state, since });
    }
  }
  const lasting = [...found.values()].filter((f) => now - f.since >= LICENSE_ERRORS.minutes * 60_000);
  const recent = found.size - lasting.length;
  const groups = new Map<string, number>();
  for (const { sku, error } of lasting) groups.set(`${sku}|${error}`, (groups.get(`${sku}|${error}`) ?? 0) + 1);
  const large = [...groups.values()].filter((n) => n >= LICENSE_ERRORS.users).length;

  const hint = `Users with a failed license assignment for at least ${LICENSE_ERRORS.minutes} minutes. Warns when ${LICENSE_ERRORS.users} users have the same product and error.`
    + `${recent ? ` ${recent} newer failures are not counted yet.` : ''}${unknown ? ` ${unknown} records could not be read.` : ''}`;
  if (!lasting.length && unknown) return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', hint) };
  const card = kpi(LABEL, `${lasting.length}${unknown ? '+' : ''}`, large ? 'wn' : found.size ? 'in' : 'ok',
    unknown ? 'Incomplete' : large ? 'Fix' : lasting.length ? 'Below threshold' : recent ? `${recent} recent` : 'Healthy', hint);
  return {
    card: calibrate(opens(lasting.length ? { ...card, action: KPI_ACTIONS.licenseErrors } : card, 'license-errors')),
    list: licenseErrorList(lasting),
  };
}
