import { ACTIVITY_WINDOWS, type ActivityDays, type Kpi } from '@hub/shared';
import { z } from 'zod';
import type { Graph } from '../graph';
import { kpi, na, safe } from './kit';

const day = 86_400_000;
const date = z.string().date().transform(Date.parse);
const instant = z.string().datetime({ offset: true }).transform(Date.parse).pipe(z.number().finite());
const reportError = 'Check Reports.Read.All and the latest report refresh (within 72 hours).';

function metric(label: string, value: number | undefined, hint: string, statusText = 'Inventory'): Kpi {
  return { ...(value === undefined ? na(label, hint) : kpi(label, value, 'in', statusText, hint)), overview: true };
}

function activity(label: string, counts: Record<ActivityDays, number> | undefined, hint: string): Kpi {
  return { ...metric(label, counts?.[90], hint, '90 days'), activityCounts: counts };
}

const emptyCounts = () => ({ 30: 0, 90: 0, 180: 0 });

// The mailbox counts CSV is a time series, not one row per mailbox.
export async function mailboxCount(g: Graph, now = Date.now()): Promise<Kpi> {
  const rows = await safe(async () => z.array(z.object({
    reportDate: date, total: z.number().int().nonnegative().safe(),
  })).nonempty().parse(await g.report("/reports/getMailboxUsageMailboxCounts(period='D7')")));
  const label = 'Total user mailboxes';
  if (!rows) return metric(label, undefined, reportError);
  const latest = rows.reduce((a, b) => a.reportDate > b.reportDate ? a : b);
  if (latest.reportDate > now || now - latest.reportDate > 3 * day ||
      rows.some(r => r.reportDate === latest.reportDate && r.total !== latest.total)) {
    return metric(label, undefined, reportError);
  }
  return metric(label, latest.total, `User mailboxes only · Graph report for ${new Date(latest.reportDate).toISOString().slice(0, 10)}`);
}

type ActivityRow = {
  lastActivityDate?: unknown; reportRefreshDate?: unknown; siteId?: unknown; teamId?: unknown; isDeleted?: unknown;
};

export function activityAge(row: ActivityRow): number | undefined {
  const asOf = date.safeParse(row.reportRefreshDate).data;
  const last = date.safeParse(row.lastActivityDate).data;
  if (asOf !== undefined && last !== undefined && last <= asOf) return (asOf - last) / day;
}

// A report can omit an inventory item, conceal its ID or leave its last activity blank.
// Only a valid observed date can put an item in either activity bucket.
export function usageInventory(
  noun: 'sites' | 'teams', rows: ActivityRow[] | null, teamIds?: Set<string>, now = Date.now(),
): Kpi[] {
  const totalLabel = `Total ${noun}`;
  const activeLabel = `Active ${noun}`;
  const inactiveLabel = `Inactive ${noun}`;
  const asOf = date.safeParse(rows?.[0]?.reportRefreshDate).data;
  const missing = () => [
    metric(totalLabel, teamIds?.size, teamIds ? 'Current Microsoft Teams inventory' : reportError),
    activity(activeLabel, undefined, reportError), activity(inactiveLabel, undefined, reportError),
  ];
  if (!rows || asOf === undefined || asOf > now || now - asOf > 3 * day) return missing();
  const seen = new Set<string>();
  const active = emptyCounts();
  const inactive = emptyCounts();
  let known = 0, included = 0;
  for (const row of rows) {
    if (row.reportRefreshDate !== rows[0].reportRefreshDate) return missing();
    if (noun === 'sites') {
      if (row.isDeleted === true) continue;
      if (row.isDeleted !== false) return missing();
    }
    const id = noun === 'sites' ? row.siteId : row.teamId;
    const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
    if (teamIds && !teamIds.has(key)) continue;
    if (key && seen.has(key)) return missing();
    if (key) seen.add(key);
    included++;
    const age = activityAge(row);
    if (age === undefined) continue;
    known++;
    for (const days of ACTIVITY_WINDOWS) {
      if (age < days) active[days]++;
      else inactive[days]++;
    }
  }
  const total = teamIds?.size ?? included;
  const stamp = new Date(asOf).toISOString().slice(0, 10);
  const scope = teamIds ? 'Current Microsoft Teams inventory' : noun === 'sites'
    ? `Non-deleted sites in the ${stamp} report` : `Usage report only · ${stamp}. Full inventory needs Team.ReadBasic.All.`;
  const coverage = `As of ${stamp} · ${total - known} unknown`;
  const available = known > 0 || total === 0;
  return [
    metric(totalLabel, total, scope, noun === 'teams' && !teamIds ? 'Report only' : 'Inventory'),
    activity(activeLabel, available ? active : undefined, coverage),
    activity(inactiveLabel, available ? inactive : undefined, coverage),
  ];
}

export async function teamInventory(g: Graph) {
  return safe(async () => {
    const teams = z.array(z.object({ id: z.string().uuid().toLowerCase() })).parse(await g.list('/teams?$select=id'));
    const ids = new Set(teams.map(team => team.id));
    if (ids.size !== teams.length) throw new Error('Incomplete team inventory');
    return ids;
  });
}

export const userActivityPath = '/users?$select=id,accountEnabled,userType,signInActivity&$top=500';
const user = z.object({
  id: z.string().uuid().toLowerCase(), accountEnabled: z.boolean(), userType: z.enum(['Member', 'Guest']).nullable(),
  signInActivity: z.object({ lastSuccessfulSignInDateTime: z.unknown() }).nullish(),
});

export async function userInventory(g: Graph, now = Date.now()): Promise<Kpi[]> {
  // A tenant can consent to directory reads without having sign-in licensing or audit access.
  const users = await safe(async () => {
    const rows = await g.list<unknown>(userActivityPath).catch(error => {
      if (!(error instanceof Error) || !/^Graph 40[013]\b/.test(error.message)) throw error;
      return g.list<unknown>('/users?$select=id,accountEnabled,userType&$top=999');
    });
    return user.array().parse(rows);
  });
  if (!users || new Set(users.map(u => u.id)).size !== users.length) {
    return ['Total users', 'Active users', 'Disabled users', 'Guest users']
      .map(label => metric(label, undefined, 'Verify User.Read.All and complete directory access.'));
  }
  const active = emptyCounts();
  let disabled = 0, guests = 0, unknown = 0;
  for (const item of users) {
    if (item.userType === 'Guest') guests++;
    if (!item.accountEnabled) { disabled++; continue; }
    const last = instant.safeParse(item.signInActivity?.lastSuccessfulSignInDateTime).data;
    if (last === undefined || last > now) { unknown++; continue; }
    for (const days of ACTIVITY_WINDOWS) if (now - last <= days * day) active[days]++;
  }
  const enabled = users.length - disabled;
  const available = enabled === 0 || unknown < enabled;
  return [
    metric('Total users', users.length, `${enabled} enabled · Includes guests`),
    activity('Active users', available ? active : undefined, available
      ? `Enabled with a successful sign-in · ${unknown} unknown`
      : 'No usable sign-in history. Check AuditLog.Read.All and Entra ID P1/P2.'),
    metric('Disabled users', disabled, 'Accounts with sign-in disabled'),
    metric('Guest users', guests, 'Guest accounts, enabled or disabled'),
  ];
}
