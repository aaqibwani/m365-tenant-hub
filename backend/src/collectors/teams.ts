import type { Kpi } from '@hub/shared';
import { z } from 'zod';
import { CONCEALED_NOTE, isConcealed, opens, type StoredList } from '../details/core';
import { pendingApps, teamList, type TeamRecord } from '../details/teams';
import { ACTIVITY_TAGS, teamInventory, usageInventory } from './inventory';
import { degradedAudioQuality } from './feeds/audioQuality';
import { directRoutingFailures } from './feeds/directRouting';
import { attempt, kpi, level, na, safe, type Collector } from './kit';
import { dormancy, noWorkspaces, OWNER_FIELDS, ownership, reportDate, SITE_REPORT, tally, type DirectoryMember, type Workspace } from './workspaces';

// The SharePoint page leaves out team sites, so this check has to cover large tenants.
const MAX_OWNER_CHECKS = 5000;

const nonNegInt = z.number().int().nonnegative().nullish().transform((v) => v ?? 0);

const team = z.object({
  reportRefreshDate: z.string(),
  teamId: z.string().nullable(), teamName: z.string().nullable(), teamType: z.string().nullable(),
  lastActivityDate: z.string().nullable(), guests: nonNegInt,
  activeSharedChannels: nonNegInt, activeUsers: nonNegInt,
});

const teamGroup = z.object({
  id: z.string().uuid().toLowerCase(),
  visibility: z.string().nullish(),
  displayName: z.string().nullish().catch(undefined),
});

const isUser = (o: DirectoryMember) => !o?.['@odata.type'] || o['@odata.type'] === '#microsoft.graph.user';

export const teams: Collector = async (g, tid) => {
  const [report, liveTeams, teamGroups] = await Promise.all([
    safe(() => g.report("/reports/getTeamsTeamActivityDetail(period='D180')")),
    teamInventory(g),
    safe(async () =>
      teamGroup.array().parse(
        await g.list<unknown>("/groups?$filter=resourceProvisioningOptions/Any(x:x eq 'Team')&$select=id,displayName,visibility&$top=999"),
      ),
    ),
  ]);
  const ids = liveTeams?.ids;
  const records = new Map<string, TeamRecord>();
  const record = (id: string) => {
    const found = records.get(id) ?? { id, tags: [] };
    records.set(id, found);
    return found;
  };
  for (const t of liveTeams?.list ?? []) Object.assign(record(t.id), { name: t.displayName, tags: ['all'] });
  // A row without an ID still counts as a team, so it gets a record of its own.
  const unnamed = new Map<unknown, string>();
  const rowKey = (row: { teamId?: unknown }) => {
    const id = typeof row.teamId === 'string' ? row.teamId.trim().toLowerCase() : '';
    if (id) return id;
    if (!unnamed.has(row)) unnamed.set(row, `row-${unnamed.size}`);
    return unnamed.get(row)!;
  };
  const inventory = usageInventory('teams', report, ids, Date.now(), (row, tags) => {
    const found = record(rowKey(row));
    if (tags.length) found.lastActivity = String(row.lastActivityDate);
    found.tags = ['all', ...tags];
  });
  const result = team.array().nonempty().safeParse(report);
  const rows = (result.data ?? []).map((t, i) => ({ ...t, key: rowKey(report![i]) }));

  const seen = new Set<string>();
  const activeRows = rows.filter(({ key }) => (!ids || ids.has(key)) && !seen.has(key) && seen.add(key));
  const reportById = new Map(activeRows.map((t) => [t.teamId?.toLowerCase() ?? '', t]));
  const withGuests = activeRows.filter((t) => t.guests > 0);
  const shared = activeRows.filter((t) => t.activeSharedChannels > 0);

  // Prefer live Group visibility for Public teams; fall back to the activity report when unavailable.
  const publicTeamsCount = teamGroups !== null
    ? teamGroups.filter((grp) => grp.visibility === 'Public').length
    : result.success
      ? activeRows.filter((t) => t.teamType === 'Public').length
      : null;

  // Prefer live /teams list for ownerless checks so ownership works in real time without waiting on reports.
  const ownerCandidates = liveTeams
    ? liveTeams.list.slice(0, MAX_OWNER_CHECKS).map((t) => {
        const rep = reportById.get(t.id);
        return {
          teamId: t.id,
          teamName: t.displayName || rep?.teamName || 'Unavailable',
          activeUsers: rep?.activeUsers,
          lastActivityDate: rep?.lastActivityDate ?? null,
        };
      })
    : activeRows
        .filter((t) => z.string().uuid().safeParse(t.teamId).success)
        .slice(0, MAX_OWNER_CHECKS)
        .map((t) => ({
          teamId: t.teamId!,
          teamName: t.teamName || 'Unavailable',
          activeUsers: t.activeUsers,
          lastActivityDate: t.lastActivityDate,
        }));
  const totalCandidateCount = liveTeams ? liveTeams.list.length : activeRows.length;
  const now = Date.now();

  const [owners, apps, routing, audio] = await Promise.all([
    ownerCandidates.length
      ? safe(async () => {
          const paths = ownerCandidates.map((t) => `/groups/${t.teamId}/owners?$select=${OWNER_FIELDS}`);
          const pages = await g.batch<{ value: DirectoryMember[]; '@odata.nextLink'?: string }>(paths);
          // `hasUser` is whether the team has a user owner. Null means unknown.
          const found: { hasUser: boolean | null; members: DirectoryMember[] | null }[] = [];
          for (const [i, page] of pages.entries()) {
            const first = page?.status === 200 && Array.isArray(page.body?.value) ? page.body.value : null;
            // Apps can be owners too, so a person may only appear on a later page.
            const more = first && page.body['@odata.nextLink'] !== undefined && tally(first).internal < 2;
            const members = more ? await safe(() => g.list<DirectoryMember>(paths[i])) : first;
            found.push({ members, hasUser: members ? members.some(isUser) : first?.some(isUser) ? true : null });
          }
          return found;
        })
      : Promise.resolve(null),
    safe(() =>
      g.list<any>("/appCatalogs/teamsApps?$filter=distributionMethod eq 'organization'&$expand=appDefinitions($select=id,displayName,version,shortDescription,publishingState)"),
    ),
    directRoutingFailures(g, tid, now),
    degradedAudioQuality(g, tid, now),
  ]);
  const checked = (owners ?? []).filter(({ hasUser }) => hasUser !== null).length;
  const orphans = ownerCandidates.filter((_, i) => owners?.[i]?.hasUser === false);
  const pending = (apps ?? []).filter((a) => Array.isArray(a.appDefinitions) && a.appDefinitions.some((d: any) => d?.publishingState === 'submitted'));

  const groupById = new Map((teamGroups ?? []).map((grp) => [grp.id, grp]));
  const spaces = ownerCandidates.map((t, i): Workspace => {
    const grp = groupById.get(t.teamId.toLowerCase());
    const last = z.string().date().safeParse(t.lastActivityDate).data;
    return {
      id: t.teamId.toLowerCase(), name: t.teamName === 'Unavailable' ? grp?.displayName ?? undefined : t.teamName,
      owners: owners?.[i]?.members ?? null, teamsLast: last === undefined || Date.parse(last) > now ? null : Date.parse(last),
      hidden: grp?.visibility === undefined ? null : grp.visibility === 'HiddenMembership',
    };
  });
  const included = new Set(spaces.map((s) => s.id));
  const left = (liveTeams ? liveTeams.list.map((t) => t.id) : activeRows.map((t) => t.key)).filter((id) => !included.has(id));
  const noReport = 'Needs Reports.Read.All and a Teams activity report from the last 7 days';
  const [resilience, dormant]: { card: Kpi; list?: StoredList; none?: Set<string> }[] = liveTeams || ownerCandidates.length
    ? await Promise.all([
      ownership(tid, 'teams', spaces, left, now),
      // Without this report, no team has a known last activity.
      reportDate(report, now) === undefined && spaces.length ? { card: noWorkspaces(noReport)[1] }
        : dormancy(g, tid, 'teams', spaces, left, () => attempt(() => g.report(SITE_REPORT)), now),
    ])
    : noWorkspaces('Needs Team.ReadBasic.All, Group.Read.All and User.Read.All').map((card) => ({ card }));
  // The ownership card warns about these teams once they are confirmed.
  const ownerless = orphans.length && orphans.every((t) => resilience.none?.has(t.teamId.toLowerCase())) ? 'in' : level(orphans.length);

  for (const t of activeRows) {
    const found = record(t.key);
    found.name ||= t.teamName;
    Object.assign(found, { visibility: t.teamType, activeUsers: t.activeUsers, guests: t.guests, sharedChannels: t.activeSharedChannels });
    if (t.guests > 0) found.tags.push('guests');
    if (t.activeSharedChannels > 0) found.tags.push('shared');
    if (teamGroups === null && t.teamType === 'Public') found.tags.push('public');
  }
  for (const grp of teamGroups ?? []) {
    const isPublic = grp.visibility === 'Public';
    if (!isPublic && !records.has(grp.id)) continue;
    const found = record(grp.id);
    found.name ||= grp.displayName;
    found.visibility = grp.visibility;
    if (isPublic) found.tags.push('public');
  }
  for (const t of orphans) record(t.teamId.toLowerCase()).tags.push('ownerless');

  const counted = new Set(inventory.filter((k) => k.listKey).map((k) => k.label));
  const tags = [
    ...(counted.has('Total teams') ? ['all'] : []),
    ...(counted.has('Active teams') ? ACTIVITY_TAGS : []),
    ...(checked && (orphans.length || checked === totalCandidateCount) ? ['ownerless'] : []),
    ...(publicTeamsCount !== null ? ['public'] : []),
    ...(result.success ? ['guests', 'shared'] : []),
  ];
  const notes: StoredList['notes'] = [];
  if (checked < totalCandidateCount) {
    notes.push({
      tag: 'ownerless',
      text: `Owners were checked for ${checked.toLocaleString('en-US')} of ${totalCandidateCount.toLocaleString('en-US')} teams. Other teams may also have no owner.`,
    });
  }
  if ([...records.values()].some((t) => isConcealed(t.name))) notes.push({ text: CONCEALED_NOTE });

  return {
    kpis: [
      ...inventory,
      checked && (orphans.length || checked === totalCandidateCount)
        ? opens(kpi('Teams without an owner', orphans.length, ownerless, ownerless === 'in' ? 'Info' : 'Review', `Checked ${checked} of ${totalCandidateCount} teams`), 'teams-ownerless')
        : checked ? kpi('Teams without an owner', 'n/a', 'in', 'Incomplete', `None found in ${checked} of ${totalCandidateCount} teams. The others could not be checked.`)
        : liveTeams && !totalCandidateCount ? kpi('Teams without an owner', 0, 'ok', 'Healthy', 'This tenant has no teams')
        : na('Teams without an owner', 'Needs visible team IDs and Group.Read.All'),
      resilience.card,
      dormant.card,
      publicTeamsCount !== null
        ? opens(kpi('Public teams', publicTeamsCount, 'in', 'Info', 'Anyone in the organization can join'), 'teams-public')
        : na('Public teams', 'Needs Group.Read.All or Reports.Read.All'),
      ...(result.success ? [
        opens(kpi('Teams with guests', withGuests.length, 'in', 'Info', 'External members can read and post'), 'teams-guests'),
        opens(kpi('Teams with shared channels', shared.length, 'in', 'Info', 'Cross-tenant access settings apply'), 'teams-shared'),
      ] : [na('Team activity', 'Verify Reports.Read.All and the Teams activity report.')]),
      apps === null
        ? na('Custom apps awaiting approval', 'Needs AppCatalog.Read.All')
        : opens(kpi('Custom apps awaiting approval', pending.length, level(pending.length), 'Queue', 'Submitted for admin review'), 'teams-apps-pending'),
      routing.card,
      audio.card,
    ],
    tables: [],
    lists: [
      ...(tags.length ? [teamList([...records.values()], tags, notes)] : []),
      ...(apps === null ? [] : [pendingApps(pending)]),
      ...[resilience.list, dormant.list].filter((l) => l !== undefined),
      ...(routing.list ? [routing.list] : []),
      ...(audio.list ? [audio.list] : []),
    ],
  };
};
