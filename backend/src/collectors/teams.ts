import type { ServiceChart } from '@hub/shared';
import { z } from 'zod';
import { activityAge, teamInventory, usageInventory } from './inventory';
import { kpi, level, na, pct, safe, type Collector } from './kit';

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
});

export const teams: Collector = async (g) => {
  const [report, liveTeams, teamGroups] = await Promise.all([
    safe(() => g.report("/reports/getTeamsTeamActivityDetail(period='D180')")),
    teamInventory(g),
    safe(async () =>
      teamGroup.array().parse(
        await g.list<unknown>("/groups?$filter=resourceProvisioningOptions/Any(x:x eq 'Team')&$select=id,visibility&$top=999"),
      ),
    ),
  ]);
  const ids = liveTeams?.ids;
  const inventory = usageInventory('teams', report, ids);
  const result = team.array().nonempty().safeParse(report);
  const rows = result.data ?? [];

  const activeRows = ids ? rows.filter((t) => ids.has(t.teamId?.toLowerCase() ?? '')) : rows;
  const reportById = new Map(activeRows.map((t) => [t.teamId?.toLowerCase() ?? '', t]));
  const idle = activeRows.filter((t) => (activityAge(t) ?? -1) >= 90);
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
    ? liveTeams.list.slice(0, 1000).map((t) => {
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
        .slice(0, 1000)
        .map((t) => ({
          teamId: t.teamId!,
          teamName: t.teamName || 'Unavailable',
          activeUsers: t.activeUsers,
          lastActivityDate: t.lastActivityDate,
        }));
  const totalCandidateCount = liveTeams ? liveTeams.list.length : activeRows.length;

  const [owners, apps] = await Promise.all([
    ownerCandidates.length
      ? safe(() =>
          g.batch<{ value: { '@odata.type'?: string }[] }>(
            ownerCandidates.map((t) => `/groups/${t.teamId}/owners?$select=id&$top=1`),
          ),
        )
      : Promise.resolve(null),
    safe(() =>
      g.list<any>("/appCatalogs/teamsApps?$filter=distributionMethod eq 'organization'&$expand=appDefinitions($select=id,publishingState)"),
    ),
  ]);
  let checked = 0;
  const orphans = ownerCandidates.filter((_, i) => {
    const response = owners?.[i];
    if (response?.status !== 200 || !Array.isArray(response.body?.value)) return false;
    checked++;
    const userOwners = response.body.value.filter((o) => !o?.['@odata.type'] || o['@odata.type'] === '#microsoft.graph.user');
    return userOwners.length === 0;
  });
  const pending = (apps ?? []).filter((a) => a.appDefinitions?.some((d: any) => d.publishingState === 'submitted')).length;

  const charts: ServiceChart[] = [];
  const totalTeams = Number(inventory.find((k) => k.label === 'Total teams')?.value);
  if (Number.isFinite(totalTeams) && totalTeams > 0) {
    const activeKpi = inventory.find((k) => k.label === 'Active teams');
    const inactiveKpi = inventory.find((k) => k.label === 'Inactive teams');
    const items: Extract<ServiceChart, { kind: 'metrics' }>['items'] = [];
    if (activeKpi?.activityCounts) {
      const a30 = activeKpi.activityCounts[30];
      const a90 = activeKpi.activityCounts[90];
      items.push(
        { label: 'Active (90 days)', value: a90.toLocaleString(), share: `${pct(a90, totalTeams)}%`, tone: 'success' },
        { label: 'Active (30 days)', value: a30.toLocaleString(), share: `${pct(a30, totalTeams)}%`, tone: 'primary' },
      );
    }
    if (inactiveKpi?.activityCounts) {
      const i90 = inactiveKpi.activityCounts[90];
      items.push({ label: 'Inactive (90+ days)', value: i90.toLocaleString(), share: `${pct(i90, totalTeams)}%`, tone: i90 ? 'warning' : 'muted' });
    }
    if (publicTeamsCount !== null) {
      items.push({ label: 'Public visibility', value: publicTeamsCount.toLocaleString(), share: `${pct(publicTeamsCount, totalTeams)}%`, tone: 'info' });
    }
    if (result.success) {
      items.push(
        { label: 'External guest members', value: withGuests.length.toLocaleString(), share: `${pct(withGuests.length, totalTeams)}%`, tone: withGuests.length ? 'warning' : 'muted' },
        { label: 'Shared channels enabled', value: shared.length.toLocaleString(), share: `${pct(shared.length, totalTeams)}%`, tone: 'teal' },
      );
    }
    if (checked > 0) {
      items.push({
        label: 'Ownerless teams',
        value: orphans.length.toLocaleString(),
        share: `${pct(orphans.length, checked)}%`,
        tone: orphans.length ? 'danger' : 'success',
        detail: checked < totalTeams ? `of ${checked.toLocaleString()} checked` : undefined,
      });
    }
    if (items.length) {
      charts.push({
        id: 'teams-health-ratios',
        kind: 'metrics',
        title: 'Teams lifecycle & governance ratios',
        subtitle: `Share of ${totalTeams.toLocaleString()} total Microsoft Teams workspaces`,
        items,
      });
    }
  }

  return {
    kpis: [
      ...inventory,
      checked
        ? kpi('Teams without an owner', orphans.length, !orphans.length && checked < totalCandidateCount ? 'in' : level(orphans.length),
            'Review', `Checked ${checked} of ${totalCandidateCount} teams`)
        : na('Teams without an owner', 'Needs visible team IDs and Group.Read.All'),
      publicTeamsCount !== null
        ? kpi('Public teams', publicTeamsCount, 'in', 'Info', 'Anyone in the organization can join')
        : na('Public teams', 'Needs Group.Read.All or Reports.Read.All'),
      ...(result.success ? [
        kpi('Teams with guests', withGuests.length, level(withGuests.length), 'Review', 'External members can read and post'),
        kpi('Teams with shared channels', shared.length, 'in', 'Info', 'Cross-tenant access settings apply'),
      ] : [na('Team activity', 'Verify Reports.Read.All and the Teams activity report.')]),
      apps === null
        ? na('Custom apps awaiting approval', 'Needs AppCatalog.Read.All')
        : kpi('Custom apps awaiting approval', pending, level(pending), 'Queue', 'Submitted for admin review'),
    ],
    charts,
    tables: [
      {
        title: 'Teams with the most guests',
        columns: ['Team', 'Guests', 'Last active'],
        rows: [...withGuests]
          .sort((a, b) => Number(b.guests) - Number(a.guests))
          .slice(0, 8)
          .map((t) => [t.teamName || 'Unavailable', String(t.guests), t.lastActivityDate || 'Unknown']),
      },
      {
        title: 'Teams without an owner',
        columns: ['Team', 'Active users', 'Last active'],
        rows: orphans.slice(0, 8).map((t) => [
          t.teamName,
          t.activeUsers !== undefined ? String(t.activeUsers) : '—',
          t.lastActivityDate || 'Unknown',
        ]),
      },
      {
        title: 'Longest inactive teams (90+ days)',
        columns: ['Team', 'Type', 'Last active'],
        rows: [...idle]
          .sort((a, b) => String(a.lastActivityDate).localeCompare(String(b.lastActivityDate)))
          .slice(0, 8)
          .map((t) => [t.teamName || 'Unavailable', t.teamType || 'Unknown', t.lastActivityDate || 'No activity']),
      },
    ],
  };
};
