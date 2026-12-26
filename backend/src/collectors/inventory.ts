import { ACTIVITY_WINDOWS, type ActivityDays, type Kpi } from '@hub/shared';
import { z } from 'zod';
import { opens } from '../details/core';
import type { SiteRecord } from '../details/storage';
import type { DirectoryUser } from '../details/users';
import type { Graph } from '../graph';
import { kpi, na, safe } from './kit';

const day = 86_400_000;
export const REPORT_MAX_AGE_DAYS = 7;
const date = z.string().date().transform(Date.parse);
const instant = z.string().datetime({ offset: true }).transform(Date.parse).pipe(z.number().finite());
const reportError = `Check Reports.Read.All and the latest report refresh (within ${REPORT_MAX_AGE_DAYS} days).`;

function metric(label: string, value: number | undefined, hint: string, statusText = 'Inventory'): Kpi {
  return { ...(value === undefined ? na(label, hint) : kpi(label, value, 'in', statusText, hint)), overview: true };
}

function activity(label: string, counts: Record<ActivityDays, number> | undefined, hint: string): Kpi {
  return { ...metric(label, counts?.[90], hint, '90 days'), activityCounts: counts };
}

const emptyCounts = () => ({ 30: 0, 90: 0, 180: 0 });

/** The lists an item belongs to, from the same comparison that counts it. */
const activityTags = (age: number) => ACTIVITY_WINDOWS.map((days) => (age < days ? `active-${days}` : `inactive-${days}`));
export const ACTIVITY_TAGS = ACTIVITY_WINDOWS.flatMap((days) => [`active-${days}`, `inactive-${days}`]);

// The mailbox counts CSV is a time series, not one row per mailbox.
export async function mailboxCount(g: Graph, now = Date.now()): Promise<Kpi> {
  const rows = await safe(async () => z.array(z.object({
    reportDate: date, total: z.number().int().nonnegative().safe(),
  })).nonempty().parse(await g.report("/reports/getMailboxUsageMailboxCounts(period='D7')")));
  const label = 'Total user mailboxes';
  if (!rows) return metric(label, undefined, reportError);
  const latest = rows.reduce((a, b) => a.reportDate > b.reportDate ? a : b);
  if (latest.reportDate > now || now - latest.reportDate > REPORT_MAX_AGE_DAYS * day ||
      rows.some(r => r.reportDate === latest.reportDate && r.total !== latest.total)) {
    const stamp = new Date(latest.reportDate).toISOString().slice(0, 10);
    return metric(label, undefined, `Mailbox count report (${stamp}) is out of date or inconsistent.`);
  }
  return metric(label, latest.total, `User mailboxes only · Graph report for ${new Date(latest.reportDate).toISOString().slice(0, 10)}`);
}

type ActivityRow = {
  lastActivityDate?: unknown; reportRefreshDate?: unknown; siteId?: unknown; siteUrl?: unknown; teamId?: unknown; isDeleted?: unknown;
};

export function activityAge(row: ActivityRow): number | undefined {
  const asOf = date.safeParse(row.reportRefreshDate).data;
  const last = date.safeParse(row.lastActivityDate).data;
  if (asOf !== undefined && last !== undefined && last <= asOf) return (asOf - last) / day;
}

// A report can omit an inventory item, conceal its ID or leave its last activity blank.
// Only a valid observed date can put an item in either activity bucket.
// `onItem` gets each counted row and its activity lists, once the report as a whole is usable.
export function usageInventory(
  noun: 'sites' | 'teams', rows: ActivityRow[] | null, teamIds?: Set<string>, now = Date.now(),
  onItem?: (row: ActivityRow, tags: string[]) => void,
): Kpi[] {
  const totalLabel = `Total ${noun}`;
  const activeLabel = `Active ${noun}`;
  const inactiveLabel = `Inactive ${noun}`;
  const missing = (reason = reportError) => [
    opens(metric(totalLabel, teamIds?.size, teamIds ? 'Current Microsoft Teams inventory' : reason), `${noun}-all`),
    activity(activeLabel, undefined, reason), activity(inactiveLabel, undefined, reason),
  ];
  if (!rows?.length) return missing(reportError);
  const asOf = date.safeParse(rows[0]?.reportRefreshDate).data;
  if (asOf === undefined) return missing('Usage report is missing a valid refresh date.');
  if (asOf > now || now - asOf > REPORT_MAX_AGE_DAYS * day) {
    const stamp = new Date(asOf).toISOString().slice(0, 10);
    return missing(`Usage report refresh date (${stamp}) is older than ${REPORT_MAX_AGE_DAYS} days.`);
  }
  const seen = new Set<string>();
  const active = emptyCounts();
  const inactive = emptyCounts();
  let known = 0, included = 0;
  const counted: [ActivityRow, string[]][] = [];
  for (const row of rows) {
    if (row.reportRefreshDate !== rows[0].reportRefreshDate) return missing('Usage report has mixed refresh dates.');
    if (noun === 'sites' && row.isDeleted !== false) continue;
    const id = noun === 'sites' ? row.siteId : row.teamId;
    const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
    if (teamIds && !teamIds.has(key)) continue;
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    included++;
    const age = activityAge(row);
    counted.push([row, age === undefined ? [] : activityTags(age)]);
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
  if (onItem) for (const [row, tags] of counted) onItem(row, tags);
  return [
    opens(metric(totalLabel, total, scope, noun === 'teams' && !teamIds ? 'Report only' : 'Inventory'), `${noun}-all`),
    opens(activity(activeLabel, available ? active : undefined, coverage), `${noun}-active-90`),
    opens(activity(inactiveLabel, available ? inactive : undefined, coverage), `${noun}-inactive-90`),
  ];
}

export interface LiveSite {
  id: string;
  siteCollectionId?: string;
  /** Normalized for matching; `url` is the address as Graph returned it. */
  webUrl?: string;
  url?: string;
  lastModified?: number;
}

const liveSiteSchema = z.object({
  id: z.string().min(1),
  webUrl: z.string().nullish(),
  lastModifiedDateTime: z.unknown(),
  isPersonalSite: z.boolean().nullish(),
});

export function normalizeUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  return url.trim().replace(/\/+$/, '').toLowerCase() || undefined;
}

function extractSiteCollectionGuid(compositeId: string): string | undefined {
  const parts = compositeId.split(',');
  const candidate = (parts[1] ?? compositeId).trim().toLowerCase();
  return z.string().uuid().safeParse(candidate).success ? candidate : undefined;
}

export async function siteInventory(g: Graph): Promise<LiveSite[] | null> {
  return safe(async () => {
    const raw = await g.list<unknown>('/sites/getAllSites?$select=id,webUrl,lastModifiedDateTime,isPersonalSite');
    const seen = new Set<string>();
    const sites: LiveSite[] = [];
    for (const item of raw) {
      const parsed = liveSiteSchema.safeParse(item);
      if (!parsed.success) continue;
      if (parsed.data.isPersonalSite === true) continue;
      const key = parsed.data.id.trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      sites.push({
        id: key,
        siteCollectionId: extractSiteCollectionGuid(key),
        webUrl: normalizeUrl(parsed.data.webUrl),
        url: parsed.data.webUrl?.trim() || undefined,
        lastModified: instant.safeParse(parsed.data.lastModifiedDateTime).data,
      });
    }
    return sites;
  });
}

// Prefer real-time /sites/getAllSites for Total sites and merge with the usage report's
// lastActivityDate (which includes read views) when available; otherwise use live lastModifiedDateTime.
export function sharePointOverview(
  liveSites: LiveSite[] | null,
  reportRows: ActivityRow[] | null,
  now = Date.now(),
  onList?: (sites: SiteRecord[], tags: string[]) => void,
): Kpi[] {
  const records: SiteRecord[] = [];
  const done = (kpis: Kpi[]) => {
    // Activity lists exist only when their KPIs do.
    if (kpis[0].value !== 'n/a') onList?.(records, ['all', ...(kpis[1].value === 'n/a' ? [] : ACTIVITY_TAGS)]);
    return kpis;
  };
  if (!liveSites) {
    return done(usageInventory('sites', reportRows, undefined, now, (row, tags) => records.push({
      id: typeof row.siteId === 'string' ? row.siteId.trim().toLowerCase() : '',
      url: typeof row.siteUrl === 'string' ? row.siteUrl : undefined,
      last: date.safeParse(row.lastActivityDate).data,
      live: false,
      tags: ['all', ...tags],
    })));
  }

  const reportById = new Map<string, number>();
  const reportByUrl = new Map<string, number>();
  const reportAsOf = date.safeParse(reportRows?.[0]?.reportRefreshDate).data;
  const freshReport =
    !!reportRows?.length &&
    reportAsOf !== undefined &&
    reportAsOf <= now &&
    now - reportAsOf <= REPORT_MAX_AGE_DAYS * day;

  if (freshReport && reportRows) {
    for (const row of reportRows) {
      if (row.isDeleted === true) continue;
      const last = date.safeParse(row.lastActivityDate).data;
      if (last === undefined || last > reportAsOf) continue;
      const sid = typeof row.siteId === 'string' ? row.siteId.trim().toLowerCase() : '';
      if (sid) reportById.set(sid, Math.max(reportById.get(sid) ?? 0, last));
      const url = normalizeUrl(typeof row.siteUrl === 'string' ? row.siteUrl : undefined);
      if (url) reportByUrl.set(url, Math.max(reportByUrl.get(url) ?? 0, last));
    }
  }

  const active = emptyCounts();
  const inactive = emptyCounts();
  let known = 0;
  let mergedReport = false;

  for (const s of liveSites) {
    const reportLast =
      (s.siteCollectionId ? reportById.get(s.siteCollectionId) : undefined) ??
      (s.webUrl ? reportByUrl.get(s.webUrl) : undefined);
    const liveLast = s.lastModified !== undefined && s.lastModified <= now ? s.lastModified : undefined;
    if (reportLast !== undefined) mergedReport = true;
    const effective =
      reportLast !== undefined && liveLast !== undefined
        ? Math.max(reportLast, liveLast)
        : (reportLast ?? liveLast);
    const ageDays = effective === undefined ? undefined : (now - effective) / day;
    records.push({ id: s.id, url: s.url, last: effective, live: true, tags: ['all', ...(ageDays === undefined ? [] : activityTags(ageDays))] });
    if (ageDays === undefined) continue;
    known++;
    for (const days of ACTIVITY_WINDOWS) {
      if (ageDays < days) active[days]++;
      else inactive[days]++;
    }
  }

  const total = liveSites.length;
  const available = known > 0 || total === 0;
  const reportStamp = freshReport && reportAsOf !== undefined ? new Date(reportAsOf).toISOString().slice(0, 10) : '';
  const activityHint = mergedReport
    ? `Live inventory + ${reportStamp} usage report · ${total - known} unknown`
    : `Live inventory (based on last modified) · ${total - known} unknown`;

  return done([
    opens(metric('Total sites', total, 'Live SharePoint inventory (excludes personal OneDrive sites)'), 'sites-all'),
    opens(activity('Active sites', available ? active : undefined, activityHint), 'sites-active-90'),
    opens(activity('Inactive sites', available ? inactive : undefined, activityHint), 'sites-inactive-90'),
  ]);
}

export interface LiveTeam {
  id: string;
  displayName?: string;
}

export async function teamInventory(g: Graph): Promise<{ ids: Set<string>; list: LiveTeam[] } | null> {
  return safe(async () => {
    const teams = z.array(z.object({
      id: z.string().uuid().toLowerCase(),
      displayName: z.string().nullish(),
    })).parse(await g.list('/teams?$select=id,displayName'));
    const ids = new Set(teams.map(team => team.id));
    if (ids.size !== teams.length) throw new Error('Incomplete team inventory');
    return {
      ids,
      list: teams.map(t => ({ id: t.id, displayName: t.displayName ?? undefined })),
    };
  });
}

export const userActivityPath = '/users?$select=id,accountEnabled,userType,displayName,userPrincipalName,signInActivity&$top=500';
const user = z.object({
  id: z.string().uuid().toLowerCase(), accountEnabled: z.boolean(), userType: z.enum(['Member', 'Guest']).nullable(),
  // Used in the list only. A missing name must not turn the counts into n/a.
  displayName: z.unknown(), userPrincipalName: z.unknown(),
  signInActivity: z.object({ lastSuccessfulSignInDateTime: z.unknown() }).nullish(),
});

export async function userInventory(
  g: Graph, now = Date.now(), onList?: (users: DirectoryUser[], tags: string[]) => void,
): Promise<Kpi[]> {
  // A tenant can consent to directory reads without having sign-in licensing or audit access.
  const users = await safe(async () => {
    const rows = await g.list<unknown>(userActivityPath).catch(error => {
      if (!(error instanceof Error) || !/^Graph 40[013]\b/.test(error.message)) throw error;
      return g.list<unknown>('/users?$select=id,accountEnabled,userType,displayName,userPrincipalName&$top=999');
    });
    return user.array().parse(rows);
  });
  if (!users || new Set(users.map(u => u.id)).size !== users.length) {
    return ['Total users', 'Active users', 'Disabled users', 'Guest users']
      .map(label => metric(label, undefined, 'Verify User.Read.All and complete directory access.'));
  }
  const active = emptyCounts();
  let disabled = 0, guests = 0, unknown = 0;
  const records: DirectoryUser[] = [];
  for (const item of users) {
    const signIn = instant.safeParse(item.signInActivity?.lastSuccessfulSignInDateTime).data;
    const last = signIn !== undefined && signIn <= now ? signIn : undefined;
    const tags = ['all'];
    records.push({
      id: item.id, name: item.displayName, upn: item.userPrincipalName, type: item.userType,
      enabled: item.accountEnabled, lastSignIn: last, tags,
    });
    if (item.userType === 'Guest') { guests++; tags.push('guest'); }
    if (!item.accountEnabled) { disabled++; tags.push('disabled'); continue; }
    if (last === undefined) { unknown++; continue; }
    for (const days of ACTIVITY_WINDOWS) if (now - last <= days * day) { active[days]++; tags.push(`active-${days}`); }
  }
  const enabled = users.length - disabled;
  const available = enabled === 0 || unknown < enabled;
  onList?.(records, ['all', 'disabled', 'guest', ...(available ? ACTIVITY_WINDOWS.map((days) => `active-${days}`) : [])]);
  return [
    opens(metric('Total users', users.length, `${enabled} enabled · Includes guests`), 'users-all'),
    opens(activity('Active users', available ? active : undefined, available
      ? `Enabled with a successful sign-in · ${unknown} unknown`
      : 'No usable sign-in history. Check AuditLog.Read.All and Entra ID P1/P2.'), 'users-active-90'),
    opens(metric('Disabled users', disabled, 'Accounts with sign-in disabled'), 'users-disabled'),
    opens(metric('Guest users', guests, 'Guest accounts, enabled or disabled'), 'users-guest'),
  ];
}
