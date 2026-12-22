import { describe, expect, it, vi } from 'vitest';
import { mailboxCount, usageInventory, userActivityPath, userInventory } from '../src/collectors/inventory';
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

  it.each([[4, 100], [-1, 100], [1, -1], [1, null]])('rejects unusable mailbox counts (age %s, total %s)', async (age, total) => {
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

  it('does not present stale, mixed or duplicate site reports as a complete inventory', () => {
    const old = { ...site(2, 8), reportRefreshDate: date(5) };
    for (const report of [[old], [site(1, 0), old], [site(1, 2), site(1, 2)]]) {
      expect(usageInventory('sites', report, undefined, now).every(k => k.value === 'n/a')).toBe(true);
    }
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

  it('keeps the full team count when the report is denied', async () => {
    const list = vi.fn().mockResolvedValueOnce([{ id: id(1) }, { id: id(2) }]).mockResolvedValue([]);
    const report = vi.fn().mockRejectedValue(new Error('Graph 403'));
    const result = await teams({ list, report } as unknown as Graph, 'test');
    expect(list).toHaveBeenCalledWith('/teams?$select=id');
    expect(result.kpis.filter(k => k.overview).map(k => k.value)).toEqual(['2', 'n/a', 'n/a']);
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
    expect(list.mock.calls[1]).toEqual(['/users?$select=id,accountEnabled,userType&$top=999']);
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
