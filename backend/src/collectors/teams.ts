import { daysSince, kpi, level, na, safe, type Collector } from './kit';

export const teams: Collector = async (g) => {
  const report = "getTeamsTeamActivityDetail(period='D90')?$format=application/json";
  // JSON output for this report is documented on beta, so fall back to it if v1.0 only returns CSV.
  const rows =
    (await safe(() => g.list<any>(`/reports/${report}`))) ??
    (await g.list<any>(`https://graph.microsoft.com/beta/reports/${report}`));

  const idle = rows.filter((t) => daysSince(t.lastActivityDate) > 90);
  const withGuests = rows.filter((t) => Number(t.guests) > 0);
  const shared = rows.filter((t) => Number(t.activeSharedChannels) > 0);
  const publicTeams = rows.filter((t) => t.teamType === 'Public');

  // Team IDs are group IDs. Owners are checked in batches of 20 and capped to keep the page fast.
  const sample = rows.slice(0, 1000);
  const owners = await g.batch<{ value: unknown[] }>(sample.map((t) => `/groups/${t.teamId}/owners?$select=id&$top=1`));
  const orphans = sample.filter((_, i) => owners[i]?.status === 200 && owners[i].body.value.length === 0);

  const apps = await safe(() =>
    g.list<any>("/appCatalogs/teamsApps?$filter=distributionMethod eq 'organization'&$expand=appDefinitions($select=id,publishingState)"),
  );
  const pending = (apps ?? []).filter((a) => a.appDefinitions?.some((d: any) => d.publishingState === 'submitted')).length;

  return {
    kpis: [
      kpi('Teams without an owner', orphans.length, level(orphans.length), 'Review', `Checked ${sample.length} of ${rows.length} teams`),
      kpi('Inactive teams, 90 days', idle.length, 'in', 'Reclaim', 'Candidates to archive or expire'),
      kpi('Teams with guests', withGuests.length, level(withGuests.length), 'Review', 'External members can read and post'),
      kpi('Public teams', publicTeams.length, 'in', 'Info', 'Anyone in the organization can join'),
      kpi('Teams with shared channels', shared.length, 'in', 'Info', 'Cross-tenant access settings apply'),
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
          .map((t) => [t.teamName, String(t.guests ?? 0), t.lastActivityDate || 'No activity']),
      },
      {
        title: 'Teams without an owner',
        columns: ['Team', 'Active users', 'Last active'],
        rows: orphans.slice(0, 8).map((t) => [t.teamName, String(t.activeUsers ?? 0), t.lastActivityDate || 'No activity']),
      },
      {
        title: 'Longest inactive teams',
        columns: ['Team', 'Type', 'Last active'],
        rows: [...idle]
          .sort((a, b) => String(a.lastActivityDate).localeCompare(String(b.lastActivityDate)))
          .slice(0, 8)
          .map((t) => [t.teamName, t.teamType, t.lastActivityDate || 'No activity']),
      },
    ],
  };
};
