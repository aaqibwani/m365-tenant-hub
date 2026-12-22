import { describe, expect, it } from 'vitest';
import type { Graph } from '../src/graph';
import { teams } from '../src/collectors/teams';
import { entra, licensing } from '../src/collectors/tenant';
import { exchange, sharepoint } from '../src/collectors/usage';
import { cfg } from '../src/config';
import { present } from '../src/insights/evidence';

// A stand-in for Graph: the first route whose key appears in the path answers, and Errors are thrown.
function fakeGraph(routes: Record<string, unknown>): Graph {
  const answer = (path: string) => {
    const key = Object.keys(routes).find((k) => path.includes(k));
    if (!key) throw new Error(`Graph 404 for ${path}`);
    const r = routes[key];
    const v = typeof r === 'function' ? (r as (p: string) => unknown)(path) : r;
    if (v instanceof Error) throw v;
    return v;
  };
  return {
    get: async (p: string) => answer(p),
    list: async (p: string) => answer(p) as unknown[],
    report: async (p: string) => answer(p) as unknown[],
    count: async (p: string) => answer(p) as number,
    batch: async (paths: string[]) => paths.map(answer),
  } as unknown as Graph;
}

const GB = 1024 ** 3;
const DAY = 864e5;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
const kpiOf = (out: { kpis: { label: string; value: string }[] }, label: string) => out.kpis.find((k) => k.label === label)!;

describe('opt-in Graph collection', () => {
  it('replaces the sign-in sample even on denial and never uses another feed for unavailable reports', async () => {
    const tid = '11111111-1111-1111-1111-111111111111';
    const calls: string[] = [];
    const g = fakeGraph({
      '/auditLogs/signIns': (p: string) => { calls.push(p); return new Error('Graph 403'); },
      getSharePointSiteUsageDetail: new Error('Graph 403'),
      '/admin/sharepoint/settings': { sharingCapability: 'disabled' },
    });
    cfg.GRAPH_INSIGHTS[tid] = ['I02', 'I06'];
    try {
      const result = await entra(g, tid);
      expect(calls).toHaveLength(1);
      expect(calls[0]).not.toContain('$top=500');
      expect(result.findings?.[0].evidence).toMatchObject({ id: 'I02', state: 'unavailable' });
      expect(result.kpis.some(k => k.label === 'Sign-in failures, 24h')).toBe(false);
      const sites = await sharepoint(g, tid);
      expect(sites.findings?.[0].evidence).toMatchObject({ id: 'I06', state: 'unavailable' });
      expect(kpiOf(sites, 'Tenant external sharing').value).toBe('Org only');
      const snapshot = { ...sites, service: 'sharepoint' as const, collectedAt: new Date().toISOString() };
      expect(present(snapshot, tid).findings).toHaveLength(1);
      expect(present(snapshot, 'another').findings).toHaveLength(0);
    } finally {
      delete cfg.GRAPH_INSIGHTS[tid];
    }
  });
});

describe('usage collectors', () => {
  it('flags sites near quota and inactive sites, and ignores deleted ones', async () => {
    const site = (n: string, usedGb: number, last: string, isDeleted = false) => ({
      siteUrl: `https://contoso.sharepoint.com/sites/${n}`,
      storageUsedInBytes: usedGb * GB,
      storageAllocatedInBytes: 100 * GB,
      lastActivityDate: last,
      isDeleted,
    });
    const g = fakeGraph({
      getSharePointSiteUsageDetail: [site('a', 95, ago(1)), site('b', 100, ago(2)), site('c', 10, ago(400)), site('d', 99, ago(1), true)],
    });
    const out = await sharepoint(g, 't');
    expect(kpiOf(out, 'Sites at 90% of reported allocation or more')).toMatchObject({ value: '2', statusText: '1 at limit' });
    expect(kpiOf(out, 'Inactive sites, 180 days').value).toBe('1');
    expect(out.tables[0].rows[0][0]).toBe('https://contoso.sharepoint.com/sites/b');
  });

  it('reports the Exchange worker as unavailable when it is not configured', async () => {
    const g = fakeGraph({
      getMailboxUsageDetail: [
        { userPrincipalName: 'a@contoso.com', storageUsedInBytes: 49 * GB, prohibitSendReceiveQuotaInBytes: 50 * GB, lastActivityDate: ago(1), isDeleted: false },
      ],
    });
    const out = await exchange(g, 't');
    expect(kpiOf(out, 'Mailboxes at 90% of quota or more').value).toBe('1');
    expect(kpiOf(out, 'Forwarding and mail flow rules').value).toBe('n/a');
  });
});

describe('tenant collectors', () => {
  it('counts SKUs that are nearly out of seats and ignores unlimited plans', async () => {
    const sku = (name: string, enabled: number, used: number) => ({ skuPartNumber: name, prepaidUnits: { enabled }, consumedUnits: used });
    const g = fakeGraph({ '/subscribedSkus': [sku('E5', 100, 98), sku('FREE', 10_000_000, 5), sku('F3', 100, 50)] });
    const out = await licensing(g, 't');
    expect(kpiOf(out, 'SKUs nearly out of seats').value).toBe('1');
    expect(kpiOf(out, 'Unassigned seats').value).toBe('52');
    expect(out.tables[0].rows).toHaveLength(2);
  });

  it('blanks one KPI when a permission is missing instead of failing the page', async () => {
    const g = fakeGraph({
      riskyUsers: new Error('Graph 403 for /identityProtection/riskyUsers'),
      userRegistrationDetails: [{ isAdmin: true }, { isAdmin: false }],
      '/applications': [{ displayName: 'Payroll Sync', passwordCredentials: [{ endDateTime: new Date(Date.now() + 5 * DAY).toISOString() }], keyCredentials: [] }],
    });
    const out = await entra(g, 't');
    expect(kpiOf(out, 'High-risk users').value).toBe('n/a');
    expect(out.kpis.find((k) => k.label === 'Users without MFA')).toMatchObject({ value: '2', statusText: '1 admins' });
    expect(kpiOf(out, 'App credentials expiring in 30 days').value).toBe('1');
  });
});

describe('teams', () => {
  it('falls back to the beta report and finds ownerless, idle and guest teams', async () => {
    const team = (id: string, last: string, guests = 0) => ({ teamId: id, teamName: `Team ${id}`, teamType: 'Private', lastActivityDate: last, guests, activeUsers: 3 });
    const g = fakeGraph({
      getTeamsTeamActivityDetail: (p: string) => (p.startsWith('https://') ? [team('t1', ago(1), 2), team('t2', ''), team('t3', ago(5))] : new Error('Graph 400')),
      '/owners': (p: string) => ({ status: 200, body: { value: p.includes('/t2/') ? [] : [{ id: 'u' }] } }),
      '/appCatalogs/teamsApps': [{ appDefinitions: [{ publishingState: 'submitted' }] }, { appDefinitions: [{ publishingState: 'published' }] }],
    });
    const out = await teams(g, 't');
    expect(out.kpis.find((k) => k.label === 'Teams without an owner')).toMatchObject({ value: '1', hint: 'Checked 3 of 3 teams' });
    expect(kpiOf(out, 'Inactive teams, 90 days').value).toBe('1');
    expect(kpiOf(out, 'Teams with guests').value).toBe('1');
    expect(kpiOf(out, 'Custom apps awaiting approval').value).toBe('1');
  });
});

describe('sharepoint tenant settings', () => {
  it('adds the tenant sharing level without inferring owner status from a blank report field', async () => {
    const site = (n: string, owner: string) => ({
      siteUrl: `https://c.sharepoint.com/sites/${n}`,
      storageUsedInBytes: GB,
      storageAllocatedInBytes: 100 * GB,
      lastActivityDate: ago(1),
      isDeleted: false,
      ownerPrincipalName: owner,
    });
    const g = fakeGraph({
      '/admin/sharepoint/settings': { sharingCapability: 'externalUserAndGuestSharing' },
      getSharePointSiteUsageDetail: [site('x', ''), site('y', 'o@c.com')],
    });
    const out = await sharepoint(g, 't');
    expect(out.kpis.some((k) => k.label.includes('owner'))).toBe(false);
    expect(out.findings).toEqual([]);
    expect(kpiOf(out, 'Tenant external sharing').value).toBe('Anyone');
    expect(kpiOf(out, 'Tenant storage quota').value).toBe('n/a');
  });
});
