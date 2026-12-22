import { z } from 'zod';
import { daysSince, kpi, level, na, safe, type Collector } from './kit';

const team = z.object({
  teamId: z.string().nullable(), teamName: z.string().nullable(), teamType: z.string().nullable(),
  lastActivityDate: z.string().nullable(), guests: z.number().int().nonnegative(),
  activeSharedChannels: z.number().int().nonnegative(), activeUsers: z.number().int().nonnegative(),
});

export const teams: Collector = async (g) => {
  const result = await safe(async () => team.array().nonempty().parse(
    await g.report("/reports/getTeamsTeamActivityDetail(period='D90')")));
  const rows = result ?? [];

  const idle = rows.filter((t) => daysSince(t.lastActivityDate ?? undefined) > 90);
  const withGuests = rows.filter((t) => t.guests > 0);
  const shared = rows.filter((t) => t.activeSharedChannels > 0);
  const publicTeams = rows.filter((t) => t.teamType === 'Public');

  // Team IDs are group IDs. Owners are checked in batches of 20 and capped to keep the page fast.
  const sample = rows.filter(t => z.string().uuid().safeParse(t.teamId).success).slice(0, 1000);
  const owners = sample.length ? await safe(() =>
    g.batch<{ value: unknown[] }>(sample.map((t) => `/groups/${t.teamId}/owners?$select=id&$top=1`))) : null;
  let checked = 0;
  const orphans = sample.filter((_, i) => {
    const response = owners?.[i];
    if (response?.status !== 200 || !Array.isArray(response.body?.value)) return false;
    checked++;
    return response.body.value.length === 0;
  });

  const apps = await safe(() =>
    g.list<any>("/appCatalogs/teamsApps?$filter=distributionMethod eq 'organization'&$expand=appDefinitions($select=id,publishingState)"),
  );
  const pending = (apps ?? []).filter((a) => a.appDefinitions?.some((d: any) => d.publishingState === 'submitted')).length;

  return {
    kpis: [
      checked
        ? kpi('Teams without an owner', orphans.length, !orphans.length && checked < rows.length ? 'in' : level(orphans.length),
            'Review', `Checked ${checked} of ${rows.length} teams`)
        : na('Teams without an owner', 'Needs visible team IDs and Group.Read.All'),
      ...(result ? [
        kpi('Inactive teams, 90 days', idle.length, 'in', 'Reclaim', 'Candidates to archive or expire'),
        kpi('Teams with guests', withGuests.length, level(withGuests.length), 'Review', 'External members can read and post'),
        kpi('Public teams', publicTeams.length, 'in', 'Info', 'Anyone in the organization can join'),
        kpi('Teams with shared channels', shared.length, 'in', 'Info', 'Cross-tenant access settings apply'),
      ] : [na('Team activity', 'Verify Reports.Read.All and the Teams activity report.')]),
      apps === null
        ? na('Custom apps awaiting approval', 'Needs AppCatalog.Read.All')
        : kpi('Custom apps awaiting approval', pending, level(pending), 'Queue', 'Submitted for admin review'),
    ],
    tables: [
      {
        title: 'Teams with the most guests',
        columns: ['Team', 'Guests', 'Last active'],
        rows: [...withGuests]
          .sort((a, b) => Number(b.guests) - Number(a.guests))
          .slice(0, 8)
          .map((t) => [t.teamName || 'Unavailable', String(t.guests), t.lastActivityDate || 'No activity']),
      },
      {
        title: 'Teams without an owner',
        columns: ['Team', 'Active users', 'Last active'],
        rows: orphans.slice(0, 8).map((t) => [t.teamName || 'Unavailable', String(t.activeUsers), t.lastActivityDate || 'No activity']),
      },
      {
        title: 'Longest inactive teams',
        columns: ['Team', 'Type', 'Last active'],
        rows: [...idle]
          .sort((a, b) => String(a.lastActivityDate).localeCompare(String(b.lastActivityDate)))
          .slice(0, 8)
          .map((t) => [t.teamName || 'Unavailable', t.teamType || 'Unknown', t.lastActivityDate || 'No activity']),
      },
    ],
  };
};
