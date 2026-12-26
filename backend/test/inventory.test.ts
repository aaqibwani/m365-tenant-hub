import { describe, expect, it, vi } from 'vitest';
import { mailboxCount, sharePointOverview, siteInventory, usageInventory, userActivityPath, userInventory } from '../src/collectors/inventory';
import { teams } from '../src/collectors/teams';
import { parseReportCsv, type Graph } from '../src/graph';
import { identities } from '../src/posture/identities';
import { collectionGraph } from '../src/posture/run';

const now = Date.parse('2026-12-20T12:00:00Z');
const ago = (days: number) => new Date(now - days * 864e5).toISOString();
const date = (days: number) => ago(days).slice(0, 10);
const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const site = (n: number, age: number | null) => ({
  siteId: id(n), isDeleted: false, reportRefreshDate: date(1), lastActivityDate: age === null ? null : date(1 + age),
});
const user = (n: number, age: number | null, accountEnabled = true, userType = 'Member') => ({
  id: id(n), accountEnabled, userType, signInActivity: { lastSuccessfulSignInDateTime: age === null ? null : ago(age) },
});

describe('Graph service overview', () => {
  it('uses the newest daily mailbox count, not the active count or the sum of the series', async () => {
    const csv = `Report Refresh Date,Total,Active,Report Date,Report Period
${date(1)},42,31,${date(1)},7
${date(1)},40,20,${date(2)},7`;
    const report = vi.fn().mockResolvedValue(parseReportCsv(csv));
    expect(await mailboxCount({ report } as unknown as Graph, now)).toMatchObject({
      label: 'Total user mailboxes', value: '42', overview: true, status: 'in',
    });
    expect(report).toHaveBeenCalledWith("/reports/getMailboxUsageMailboxCounts(period='D7')");
  });

  it.each([[8, 100], [-1, 100], [1, -1], [1, null]])('rejects unusable mailbox counts (age %s, total %s)', async (age, total) => {
    const report = vi.fn().mockResolvedValue([{ reportDate: date(Number(age)), total }]);
    expect((await mailboxCount({ report } as unknown as Graph, now)).value).toBe('n/a');
  });

  it('uses report-relative UTC dates, excludes deleted sites and keeps blanks and future activity unknown', () => {
    const rows = [site(1, 29), site(2, 30), site(3, 90), site(4, 180), site(5, null), site(6, -1),
      { ...site(7, 0), isDeleted: true }];
    const [total, active, inactive] = usageInventory('sites', rows, undefined, now);
    expect(total.value).toBe('6');
    expect(active).toMatchObject({ value: '2', activityCounts: { 30: 1, 90: 2, 180: 3 } });
    expect(inactive).toMatchObject({ value: '2', activityCounts: { 30: 3, 90: 2, 180: 1 } });
    expect(inactive.hint).toContain('2 unknown');
    expect(usageInventory('sites', [site(1, null)], undefined, now).map(k => k.value)).toEqual(['1', 'n/a', 'n/a']);
  });

  it('rejects stale (>7d) and mixed-date site reports while deduplicating repeated site IDs', () => {
    const old = { ...site(2, 8), reportRefreshDate: date(8) };
    for (const report of [[old], [site(1, 0), old]]) {
      expect(usageInventory('sites', report, undefined, now).every(k => k.value === 'n/a')).toBe(true);
    }
    expect(usageInventory('sites', [site(1, 2), site(1, 2)], undefined, now)[0].value).toBe('1');
  });

  it('collects real-time SharePoint sites via getAllSites, excludes personal sites, and merges report activity', async () => {
    const list = vi.fn().mockResolvedValue([
      { id: `contoso.sharepoint.com,${id(1)},${id(10)}`, webUrl: 'https://contoso.sharepoint.com/sites/a', lastModifiedDateTime: ago(120), isPersonalSite: false },
      { id: `contoso.sharepoint.com,${id(2)},${id(20)}`, webUrl: 'https://contoso.sharepoint.com/sites/b', lastModifiedDateTime: ago(5), isPersonalSite: false },
      { id: `contoso.sharepoint.com,${id(3)},${id(30)}`, webUrl: 'https://contoso-my.sharepoint.com/personal/u', lastModifiedDateTime: ago(1), isPersonalSite: true },
    ]);
    const live = await siteInventory({ list } as unknown as Graph);
    expect(live).toHaveLength(2);
    // Without report: site 1 is 120d old (inactive at 90d), site 2 is 5d old (active at 90d).
    const liveOnly = sharePointOverview(live, null, now);
    expect(liveOnly.map(k => k.value)).toEqual(['2', '1', '1']);
    expect(liveOnly[1].hint).toContain('last modified');
    // With report showing recent read activity on site 1 (10d ago): both are active at 90d.
    const merged = sharePointOverview(live, [site(1, 10)], now);
    expect(merged.map(k => k.value)).toEqual(['2', '2', '0']);
    expect(merged[1].hint).toContain('usage report');
  });

  it('matches Teams IDs case-insensitively, excluding removed teams and leaving unmatched inventory unknown', () => {
    const ids = new Set([id(1), id(2), id(3), id(4)]);
    const rows = [1, 2, 5].map(n => ({
      teamId: id(n).toUpperCase(), reportRefreshDate: date(1), lastActivityDate: date(n === 2 ? 100 : 3),
    }));
    const metrics = usageInventory('teams', [...rows, { ...rows[0], teamId: null }], ids, now);
    expect(metrics.map(k => k.value)).toEqual(['4', '1', '1']);
    expect(metrics[1].hint).toContain('2 unknown');
  });

  it('collects real-time Teams total, ownerless teams, and public teams even when the report is denied', async () => {
    const list = vi.fn(async (path: string) => {
      if (path.startsWith('/teams?')) return [{ id: id(1), displayName: 'Ops' }, { id: id(2), displayName: 'Eng' }];
      if (path.startsWith('/groups?')) return [{ id: id(1), visibility: 'Public' }, { id: id(2), visibility: 'Private' }];
      return [];
    });
    const batch = vi.fn(async () => [
      { status: 200, body: { value: [] } },
      { status: 200, body: { value: [{ '@odata.type': '#microsoft.graph.user' }] } },
    ]);
    const report = vi.fn().mockRejectedValue(new Error('Graph 403'));
    const result = await teams({ list, batch, report } as unknown as Graph, 'test');
    expect(list).toHaveBeenCalledWith('/teams?$select=id,displayName');
    expect(result.kpis.filter(k => k.overview).map(k => k.value)).toEqual(['2', 'n/a', 'n/a']);
    expect(result.kpis.find(k => k.label === 'Teams without an owner')?.value).toBe('1');
    expect(result.kpis.find(k => k.label === 'Public teams')?.value).toBe('1');
  });

  it('counts guest and disabled status independently and shares one directory read with staleAccounts', async () => {
    const list = vi.fn().mockResolvedValue([
      user(1, 1), user(2, 60, true, 'Guest'), user(3, 1, false, 'Guest'), user(4, null), user(5, 120),
    ]);
    const g = collectionGraph({ list } as unknown as Graph);
    const metrics = await userInventory(g, now);
    expect(metrics.map(k => [k.label, k.value])).toEqual([
      ['Total users', '5'], ['Active users', '2'], ['Disabled users', '1'], ['Guest users', '2'],
    ]);
    expect(metrics[0].hint).toContain('4 enabled');
    expect(metrics[1].activityCounts).toEqual({ 30: 1, 90: 2, 180: 3 });
    expect(metrics[1].hint).toContain('1 unknown');
    expect(JSON.stringify(metrics)).not.toContain(id(1));
    await identities.find(c => c.id === 'staleAccounts')!.run(g, now);
    expect(list.mock.calls).toEqual([[userActivityPath]]);
  });

  it('retries without sign-in activity on permission denial and does not invent a zero active count', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('Graph 403')).mockResolvedValueOnce([
      { id: id(1), accountEnabled: true, userType: 'Guest' },
    ]);
    const metrics = await userInventory({ list } as unknown as Graph, now);
    expect(list.mock.calls[1]).toEqual(['/users?$select=id,accountEnabled,userType,displayName,userPrincipalName&$top=999']);
    expect(metrics.map(k => k.value)).toEqual(['1', 'n/a', '0', '1']);
    expect(metrics[1].hint).toContain('AuditLog.Read.All');
  });

  it('does not publish incomplete or duplicate user inventories', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('Incomplete Graph pagination'))
      .mockResolvedValueOnce([user(1, 1), user(1, 1)]);
    for (let i = 0; i < 2; i++) {
      expect((await userInventory({ list } as unknown as Graph, now)).every(k => k.value === 'n/a')).toBe(true);
    }
    expect(list).toHaveBeenCalledTimes(2);
  });
});
