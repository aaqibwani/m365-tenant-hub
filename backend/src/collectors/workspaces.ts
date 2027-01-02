import { calibrate, inCalibration, KPI_ACTIONS, type DetailListKey, type Kpi } from '@hub/shared';
import { z } from 'zod';
import type { StoredList } from '../details';
import { opens } from '../details/core';
import { dormantList, ownershipList } from '../details/workspaces';
import type { Graph } from '../graph';
import { streaks, type Streaks } from '../insights/streaks';
import { normalizeUrl, REPORT_MAX_AGE_DAYS } from './inventory';
import { kpi, na, safe, unread, type Attempt } from './kit';

// The Teams page covers groups with a team and the SharePoint page covers the other group sites, so
// each workspace is reported once.
export type Scope = 'teams' | 'sites';

const DAY = 86_400_000;
export const OWNERSHIP = { none: DAY, single: 7 * DAY, maxGapDays: 3 } as const;
export const DORMANT = { days: 90, critical: 180, confirm: 7 * DAY, maxGapDays: 14 } as const;
export const SITE_REPORT = "/reports/getSharePointSiteUsageDetail(period='D180')?$format=text/csv";
/** `accountEnabled` also proves that Graph returned the user and not just a reference to it. */
export const OWNER_FIELDS = 'id,accountEnabled,userType';

export interface DirectoryMember { '@odata.type'?: string | null; accountEnabled?: unknown; userType?: unknown }
export interface SiteRef { id: string; url: string; lastModified?: number }
export interface Workspace {
  /** Group ID, in lower case. */
  id: string;
  name?: string;
  /** Null when the owners could not be read in full. */
  owners: DirectoryMember[] | null;
  /** Membership is hidden. Null when that is not known. */
  hidden: boolean | null;
  /** Left out for a group without a team. Null when the last Teams activity is unknown. */
  teamsLast?: number | null;
  site?: SiteRef;
}

/** Counts people only. Without User.Read.All, Graph returns a user without its properties. */
export function tally(members: DirectoryMember[]) {
  const out = { internal: 0, guests: 0, unknown: 0 };
  for (const m of members) {
    const type = m?.['@odata.type'];
    if (type && type !== '#microsoft.graph.user') continue;
    if (typeof m?.accountEnabled !== 'boolean' || m.userType === undefined) out.unknown++;
    else if (m.userType === 'Guest') out.guests++;
    else if (m.accountEnabled) out.internal++;
  }
  return out;
}

/** Refresh date of a usage report that is recent and has one date. */
export function reportDate(rows: { reportRefreshDate?: unknown }[] | null | undefined, now: number): number | undefined {
  const stamp = rows?.[0]?.reportRefreshDate;
  const at = dayOf(stamp);
  return at !== undefined && at <= now && now - at <= REPORT_MAX_AGE_DAYS * DAY && rows!.every((r) => r.reportRefreshDate === stamp)
    ? at : undefined;
}
const dayOf = (value: unknown) => z.string().date().transform(Date.parse).safeParse(value).data;

interface Confirmed {
  label: string; listKey: DetailListKey; action: string; noun: string;
  count: number; critical?: boolean; statusText: string; hint: string;
  /** The condition holds, but not for long enough yet. */
  pending: number;
  /** Not enough history has been collected to confirm anything older. */
  warming: boolean;
  unknown: number; unknownHint: string;
}

/** Healthy needs a complete read and no workspace that still waits for confirmation. */
function confirmedKpi(c: Confirmed): Kpi {
  const waiting = c.pending ? ` ${c.pending} not confirmed yet.` : '';
  const gaps = c.unknown ? ` ${c.unknown} ${c.noun} could not be evaluated. ${c.unknownHint}` : '';
  const hint = `${c.hint}${waiting}${gaps}`;
  if (!c.count) {
    if (c.unknown) return kpi(c.label, 'n/a', 'in', 'Incomplete', hint);
    if (c.pending && c.warming) return kpi(c.label, 'n/a', 'in', 'Building history', hint);
    return opens(kpi(c.label, 0, c.pending ? 'in' : 'ok', c.pending ? `${c.pending} pending` : 'Healthy', hint), c.listKey);
  }
  const minimum = c.unknown || (c.pending && c.warming);
  return calibrate(opens({
    ...kpi(c.label, `${c.count}${minimum ? '+' : ''}`, c.critical ? 'cr' : 'wn', c.unknown ? 'Incomplete' : c.statusText, hint),
    action: c.action,
  }, c.listKey));
}

const NO_HISTORY = 'Earlier checks could not be read from the database. Refresh the service to try again.';

/** Reads the history, which only matters when a condition holds. Null means that it failed. */
const history = (tid: string, kind: string, conditions: Map<string, boolean | null>, maxGapDays: number, now: number) =>
  safe(() => streaks(tid, kind, conditions, maxGapDays, now));

const list = <T extends { list?: StoredList }>(card: Kpi, out: T) => (card.value === 'n/a' ? {} : out);

export const OWNERSHIP_LABEL = 'Workspaces without resilient ownership';

export interface OwnershipRow { space: Workspace; owners: 0 | 1; since: number }

/**
 * Warns when no enabled internal owner was found in checks at least a day apart, or at most one for
 * seven days. `unreadIds` are workspaces that could not be read, so they are not in `spaces`.
 */
export async function ownership(
  tid: string, scope: Scope, spaces: Workspace[], unreadIds: string[], now: number,
): Promise<{ card: Kpi; list?: StoredList; /** Group IDs without an owner that this card warns about. Empty during calibration. */ none: Set<string> }> {
  // An unreadable workspace keeps its earlier start, so one failed read does not restart the wait.
  const conditions = new Map<string, boolean | null>(unreadIds.flatMap((id) => [[`none:${id}`, null], [`weak:${id}`, null]]));
  const weak: { space: Workspace; owners: 0 | 1 }[] = [];
  let unknown = unreadIds.length;
  for (const space of spaces) {
    const t = space.owners && tally(space.owners);
    const resilient = !!t && t.internal >= 2;
    const known = !!t && (resilient || !t.unknown);
    if (!known) unknown++;
    // One readable owner is enough to rule out that there is none.
    conditions.set(`none:${space.id}`, t?.internal ? false : known ? true : null);
    conditions.set(`weak:${space.id}`, known ? !resilient : null);
    if (known && !resilient) weak.push({ space, owners: t.internal === 0 ? 0 : 1 });
  }
  const found: Streaks | null = await history(tid, `ownership:${scope}`, conditions, OWNERSHIP.maxGapDays, now);
  if (!found && weak.length) return { card: kpi(OWNERSHIP_LABEL, 'n/a', 'in', 'Incomplete', NO_HISTORY), none: new Set() };

  const due = weak.flatMap(({ space, owners }): OwnershipRow[] => {
    const none = found?.since.get(`none:${space.id}`) ?? now;
    const few = found?.since.get(`weak:${space.id}`) ?? now;
    if (owners === 0 && now - none >= OWNERSHIP.none) return [{ space, owners, since: none }];
    return now - few >= OWNERSHIP.single ? [{ space, owners, since: few }] : [];
  });
  const none = new Set(due.filter((r) => r.owners === 0).map((r) => r.space.id));
  const card = confirmedKpi({
    label: OWNERSHIP_LABEL, listKey: scope === 'teams' ? 'teams-weak-ownership' : 'sites-weak-ownership', action: KPI_ACTIONS.ownership,
    noun: scope === 'teams' ? 'teams' : 'group sites', count: due.length, statusText: none.size ? `${none.size} no owner` : 'Single owner',
    hint: `${scope === 'teams' ? 'Teams' : 'Group sites without a team'} with no enabled internal owner in daily checks, or only one for 7 days. Guests, disabled accounts and apps do not count as owners.`,
    pending: weak.length - due.length, warming: !found || now - found.start < OWNERSHIP.single,
    unknown, unknownHint: 'Needs Group.Read.All and User.Read.All.',
  });
  // The older ownerless cards leave their warning to this card, so it must be one that warns.
  return { card, none: inCalibration(OWNERSHIP_LABEL) ? new Set() : none, ...list(card, { list: ownershipList(scope, due) }) };
}

const siteBody = z.object({ id: z.string().min(1), webUrl: z.string().url().startsWith('https://'), lastModifiedDateTime: z.unknown() });
export const SITE_FIELDS = 'id,webUrl,lastModifiedDateTime';
export function siteRef(body: unknown): SiteRef | undefined {
  const s = siteBody.safeParse(body).data;
  if (!s) return undefined;
  const changed = typeof s.lastModifiedDateTime === 'string' ? Date.parse(s.lastModifiedDateTime) : NaN;
  return { id: s.id, url: s.webUrl, ...(Number.isFinite(changed) && changed > 0 ? { lastModified: changed } : {}) };
}

/** Finds the report row of a site by its collection ID, then by address. */
function siteActivity(rows: any[], asOf: number) {
  const byKey = new Map<string, number | null | undefined>();
  for (const row of rows) {
    if (row?.isDeleted !== false) continue;
    const day = dayOf(row.lastActivityDate);
    const blank = row.lastActivityDate === null || row.lastActivityDate === '';
    // Undefined marks a malformed date or one after the report, which says nothing about activity.
    const last = blank ? null : day !== undefined && day <= asOf ? day : undefined;
    for (const key of [typeof row.siteId === 'string' ? row.siteId.trim().toLowerCase() : '', normalizeUrl(row.siteUrl) ?? '']) {
      // Concealed reports can use an ID of zeros for every site.
      if (key && !/^[0-]+$/.test(key)) byKey.set(key, last);
    }
  }
  return (site: SiteRef): number | null | undefined => {
    const id = site.id.split(',')[1]?.toLowerCase();
    // Null is an answer: the site is in the report without any activity.
    return id && byKey.has(id) ? byKey.get(id) : byKey.get(normalizeUrl(site.url) ?? '');
  };
}

export const DORMANT_LABEL = 'Dormant workspaces with guests';

export interface DormantRow { space: Workspace; last: number; guests: number }

/** Guests of each group. Null means unknown, including an empty answer for a hidden membership. */
async function guestCounts(g: Graph, spaces: Workspace[]): Promise<(number | null)[]> {
  const paths = spaces.map(({ id }) => `/groups/${id}/members?$select=${OWNER_FIELDS}&$top=999`);
  const pages = await safe(() => g.batch<{ value?: DirectoryMember[]; '@odata.nextLink'?: string }>(paths));
  const out: (number | null)[] = [];
  for (const [i, space] of spaces.entries()) {
    const page = pages?.[i];
    let members = page?.status === 200 && Array.isArray(page.body?.value) ? page.body.value : null;
    if (members && page?.body['@odata.nextLink'] !== undefined) members = await safe(() => g.list<DirectoryMember>(paths[i]));
    const t = members && tally(members);
    const hidden = !members?.length && space.hidden !== false;
    // One readable guest is enough to know that the workspace has guests.
    out.push(t?.guests ? t.guests : !t || hidden || t.unknown ? null : 0);
  }
  return out;
}

/**
 * Workspaces with current direct guests and no activity for 90 days. Reads stop as soon as a
 * workspace is ruled out, so an unknown value counts only where it could change the result.
 */
export async function dormancy(
  g: Graph, tid: string, scope: Scope, spaces: Workspace[], unreadIds: string[], readReport: () => Promise<Attempt<any[]>>, now: number,
): Promise<{ card: Kpi; list?: StoredList }> {
  const conditions = new Map<string, boolean | null>([...unreadIds.map((id) => [id, null] as const), ...spaces.map(({ id }) => [id, false] as const)]);
  const quiet = (last: number, asOf: number) => asOf - last >= DORMANT.days * DAY;
  const candidates = spaces.filter((s) => typeof s.teamsLast !== 'number' || quiet(s.teamsLast, now));
  const finish = async (rows: DormantRow[], unknown: number, hidden: number, asOf: number): Promise<{ card: Kpi; list?: StoredList }> => {
    const found = await history(tid, `dormant:${scope}`, conditions, DORMANT.maxGapDays, now);
    if (!found && rows.length) return { card: kpi(DORMANT_LABEL, 'n/a', 'in', 'Incomplete', NO_HISTORY) };
    const due = rows.filter(({ space }) => now - (found?.since.get(space.id) ?? now) >= DORMANT.confirm);
    const long = due.filter(({ last }) => asOf - last >= DORMANT.critical * DAY).length;
    const card = confirmedKpi({
      label: DORMANT_LABEL, listKey: scope === 'teams' ? 'teams-dormant-guests' : 'sites-dormant-guests', action: KPI_ACTIONS.dormant,
      noun: scope === 'teams' ? 'teams' : 'group sites', count: due.length, critical: long > 0, statusText: long ? `${long} over 180 days` : 'Review',
      hint: `${scope === 'teams' ? 'Teams with direct guests and no activity in Teams or SharePoint' : 'Group sites without a team that have direct guests and no SharePoint activity'} for at least 90 days, in checks a week apart.`,
      pending: rows.length - due.length, warming: !found || now - found.start < DORMANT.confirm,
      unknown, unknownHint: hidden ? `${hidden} may have hidden members, which need Member.Read.Hidden.` : 'Check the usage reports, Sites.Read.All, Group.Read.All and User.Read.All.',
    });
    return { card, ...list(card, { list: dormantList(scope, due) }) };
  };
  if (!candidates.length) return finish([], unreadIds.length, 0, now);

  const report = await readReport();
  if (report.failed) return { card: unread(DORMANT_LABEL, report.failed, 'Needs Reports.Read.All') };
  const asOf = reportDate(report.data, now);
  if (asOf === undefined) return { card: na(DORMANT_LABEL, `The SharePoint usage report is missing or older than ${REPORT_MAX_AGE_DAYS} days.`) };
  const activity = siteActivity(report.data, asOf);

  // A missing site (404) has no activity to add. Any other failure leaves the activity unknown.
  const missing = candidates.filter((s) => !s.site);
  const pages = missing.length
    ? await safe(() => g.batch<unknown>(missing.map(({ id }) => `/groups/${id}/sites/root?$select=${SITE_FIELDS}`))) : [];
  const sites = new Map<string, SiteRef | null>(missing.map((s, i) => [
    s.id, pages?.[i]?.status === 404 ? null : siteRef(pages?.[i]?.status === 200 ? pages[i].body : undefined) ?? { id: '', url: '' },
  ]));

  const possible: { space: Workspace; last: number | null }[] = [];
  for (const space of candidates) {
    const site = space.site ?? sites.get(space.id) ?? null;
    const reported = site && activity(site);
    const known = [space.teamsLast, reported, site?.lastModified].filter((v): v is number => typeof v === 'number');
    const last = known.length ? Math.max(...known) : null;
    if (last !== null && !quiet(last, now)) continue;
    // The report also has views, so without its row a site can look quieter than it is.
    const unsure = space.teamsLast === null || (site !== null && reported === undefined) || last === null;
    // Activity after the report date is not visible yet, so age is measured up to that date.
    if (!unsure && !quiet(last, asOf)) continue;
    possible.push({ space: site?.id ? { ...space, site } : space, last: unsure ? null : last });
  }

  const guests = await guestCounts(g, possible.map((p) => p.space));
  const rows: DormantRow[] = [];
  let unknown = unreadIds.length;
  let hidden = 0;
  for (const [i, { space, last }] of possible.entries()) {
    const n = guests[i];
    if (n === 0) continue;
    if (n === null || last === null) {
      unknown++;
      if (n === null && space.hidden) hidden++;
      conditions.set(space.id, null);
    } else {
      conditions.set(space.id, true);
      rows.push({ space, last, guests: n });
    }
  }
  return finish(rows, unknown, hidden, asOf);
}

/** Both cards when the workspaces themselves could not be read. */
export const noWorkspaces = (reason: string, incomplete = false): Kpi[] =>
  [OWNERSHIP_LABEL, DORMANT_LABEL].map((label) => (incomplete ? unread(label, 'incomplete', reason) : na(label, reason)));
