import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/exchange/client', () => ({
  ExchangeError: class extends Error {},
  exchangeFor: () => ({
    hasAppRole: async () => false,
    quarantineRequested: async () => ({ rows: [], warned: false }),
  }),
}));
import type { Graph } from '../src/graph';
import { teams } from '../src/collectors/teams';
import { defender, entra, licensing } from '../src/collectors/tenant';
import { exchange, sharepoint } from '../src/collectors/usage';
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
    sample: async (p: string) => ({ rows: answer(p) as unknown[], truncated: false }),
    count: async (p: string) => answer(p) as number,
    hunt: async (q: string) => answer(q) as unknown[],
    batch: async (paths: string[]) => paths.map(answer),
  } as unknown as Graph;
}

const GB = 1024 ** 3;
const DAY = 864e5;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
const kpiOf = (out: { kpis: { label: string; value: string }[] }, label: string) => out.kpis.find((k) => k.label === label)!;

describe('default Graph insights collection', () => {
  it('replaces the sign-in sample even on denial and never uses another feed for unavailable reports', async () => {
    const tid = '11111111-1111-1111-1111-111111111111';
    const calls: string[] = [];
    const g = fakeGraph({
      '/auditLogs/signIns': (p: string) => { calls.push(p); return new Error('Graph 403'); },
      getSharePointSiteUsageDetail: new Error('Graph 403'),
      '/admin/sharepoint/settings': { sharingCapability: 'disabled' },
    });
    const result = await entra(g, tid);
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain('$top=500');
    expect(result.findings?.[0].evidence).toMatchObject({ id: 'I02', state: 'unavailable' });
    expect(result.kpis.some(k => k.label === 'Sign-in failures, 24h')).toBe(false);
    expect(kpiOf(result, 'Users without MFA')).toMatchObject({ value: 'n/a' });
    expect(kpiOf(result, 'Users without MFA')).not.toHaveProperty('listKey');
    expect(result.lists).toEqual([]);
    const sites = await sharepoint(g, tid);
    expect(sites.findings?.[0].evidence).toMatchObject({ id: 'I06', state: 'unavailable' });
    expect(kpiOf(sites, 'Tenant external sharing').value).toBe('Org only');
    const snapshot = { ...sites, service: 'sharepoint' as const, collectedAt: new Date().toISOString() };
    expect(present(snapshot, tid).findings?.map((f) => f.evidence.id)).toEqual(['I06', 'I26']);
  });
});

describe('usage collectors', () => {
  it('flags sites near quota and inactive sites, and ignores deleted ones', async () => {
    const site = (n: string, usedGb: number, last: string, isDeleted = false) => ({
      siteId: n, reportRefreshDate: ago(0),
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
    expect(out.kpis.filter(k => k.overview).map(k => [k.label, k.value])).toEqual([
      ['Total sites', '3'], ['Active sites', '2'], ['Inactive sites', '1'],
    ]);
    expect(out.tables).toEqual([]);
    expect(out.lists?.find((l) => l.source === 'site-storage')?.items.map((i) => i.title)).toEqual(['b', 'a']);
  });

  it('returns only report KPIs for baseline Exchange', async () => {
    const g = fakeGraph({
      getMailboxUsageDetail: [
        { userPrincipalName: 'a@contoso.com', storageUsedInBytes: 49 * GB, prohibitSendReceiveQuotaInBytes: 50 * GB, lastActivityDate: ago(1), isDeleted: false },
      ],
      '/admin/exchange/tracing/messageTraces': [],
    });
    const out = await exchange(g, 't');
    expect(kpiOf(out, 'Mailboxes at 90% of quota or more').value).toBe('1');
    expect(out.kpis.map(k => k.label)).toEqual([
      'Total user mailboxes', 'Mail delivery exceptions', 'Mailboxes at 90% of quota or more', 'Inactive mailboxes, 90 days', 'Total storage used',
    ]);
  });
});

describe('tenant collectors', () => {
  it('does not count unrelated Graph security alerts as Defender for Office 365 findings', async () => {
    const g = fakeGraph({
      '/security/incidents': [],
      '/security/alerts_v2': (p: string) => [
        { title: 'Mail', severity: 'high', serviceSource: 'microsoftDefenderForOffice365' },
        { title: 'Cloud', severity: 'high', serviceSource: 'microsoftDefenderForCloud' },
      ].filter((a) => p.includes(`serviceSource eq '${a.serviceSource}'`)),
    });
    const tid = '11111111-1111-4111-8111-111111111111';
    const out = await defender(g, tid);
    expect(kpiOf(out, 'Open Defender for Office 365 alerts').value).toBe('1');
    expect(out.tables).toEqual([]);
  });

  it('counts SKUs that are nearly out of seats and ignores unlimited plans', async () => {
    const sku = (name: string, enabled: number, used: number) => ({ skuPartNumber: name, prepaidUnits: { enabled }, consumedUnits: used });
    const g = fakeGraph({ '/subscribedSkus': [sku('E5', 100, 98), sku('E3', 100, 90), sku('FREE', 10_000_000, 5), sku('F3', 100, 50), sku('F1', 100, 101)] });
    const out = await licensing(g, 't');
    expect(kpiOf(out, 'SKUs nearly out of seats').value).toBe('1');
    expect(kpiOf(out, 'Over-assigned SKUs').value).toBe('1');
    expect(kpiOf(out, 'Unassigned seats')).toBeUndefined();
    expect(out.charts).toBeUndefined();
    expect(out.tables[0].rows).toHaveLength(4);
    expect(out.tables[0].rowStatuses).toEqual(['wn', undefined, undefined, 'cr']);
  });

  it('blanks one KPI when a permission is missing instead of failing the page', async () => {
    const g = fakeGraph({
      riskyUsers: new Error('Graph 403 for /identityProtection/riskyUsers'),
      userRegistrationDetails: [true, false].map((isAdmin) => ({ isAdmin, isMfaRegistered: false, isMfaCapable: false })),
      '/applications': [{ displayName: 'Payroll Sync', passwordCredentials: [{ endDateTime: new Date(Date.now() + 5 * DAY).toISOString() }], keyCredentials: [] }],
    });
    const out = await entra(g, 't');
    expect(kpiOf(out, 'High-risk users').value).toBe('n/a');
    expect(out.kpis.find((k) => k.label === 'Users without MFA')).toMatchObject({ value: '2', statusText: '1 admins', listKey: 'users-without-mfa' });
    expect(out.lists?.map((l) => [l.source, l.totals])).toEqual([['users-without-mfa', { all: 2, admins: 1 }], ['credentials', { expired: 0, expiring: 1 }], ['expiring-apps', { all: 1 }]]);
    expect(out.lists?.[0].items.map((i) => i.cells)).toEqual([['Yes'], ['No']]);
    expect(kpiOf(out, 'App credentials expiring in 30 days').value).toBe('1');
  });
});

describe('teams', () => {
  it('uses the stable activity report to find ownerless, idle and guest teams', async () => {
    const team = (id: number, last: string, guests = 0) => ({
      reportRefreshDate: ago(0),
      teamId: `00000000-0000-4000-8000-00000000000${id}`, teamName: `Team ${id}`, teamType: 'Private',
      lastActivityDate: last, guests, activeUsers: 3, activeSharedChannels: 0,
    });
    const g = fakeGraph({
      "/reports/getTeamsTeamActivityDetail(period='D180')": [team(1, ago(1), 2), team(2, ago(120)), team(3, ago(5))],
      '/owners': (p: string) => ({ status: 200, body: { value: p.includes('002/owners') ? [] : [{ id: 'u' }] } }),
      '/appCatalogs/teamsApps': [{ appDefinitions: [{ publishingState: 'submitted' }] }, { appDefinitions: [{ publishingState: 'published' }] }],
    });
    const out = await teams(g, 't');
    expect(out.kpis.find((k) => k.label === 'Teams without an owner')).toMatchObject({ value: '1', hint: 'Checked 3 of 3 teams' });
    expect(kpiOf(out, 'Total teams')).toMatchObject({ value: '3', hint: expect.stringContaining('Usage report only') });
    expect(kpiOf(out, 'Active teams').value).toBe('2');
    expect(kpiOf(out, 'Inactive teams').value).toBe('1');
    expect(kpiOf(out, 'Teams with guests').value).toBe('1');
    expect(kpiOf(out, 'Custom apps awaiting approval').value).toBe('1');
  });

  it('does not claim healthy ownership or zero guests when the activity report is unavailable', async () => {
    const out = await teams(fakeGraph({ '/appCatalogs/teamsApps': [] }), 't');
    expect(kpiOf(out, 'Teams without an owner').value).toBe('n/a');
    expect(kpiOf(out, 'Team activity').value).toBe('n/a');
    expect(kpiOf(out, 'Teams with guests')).toBeUndefined();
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
    expect(out.kpis.filter((k) => k.label.includes('owner')).map((k) => k.value)).toEqual(['n/a']);
    expect(kpiOf(out, 'Tenant external sharing').value).toBe('Anyone');
    expect(out.kpis.some(k => k.label.startsWith('Tenant storage'))).toBe(false);
  });
});
