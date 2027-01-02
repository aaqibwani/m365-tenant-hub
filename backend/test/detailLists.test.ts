import Fastify from 'fastify';
import { ACTIVITY_WINDOWS, DETAIL_LISTS, DETAIL_MAX_ITEMS, isDetailListKey, listKeyForDays, type Kpi } from '@hub/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ loadList: vi.fn(), graphFor: vi.fn() }));
vi.mock('../src/store', () => ({ loadList: mocks.loadList }));
vi.mock('../src/graph', async (load) => ({ ...await load<typeof import('../src/graph')>(), graphFor: mocks.graphFor }));

import type { User } from '../src/auth';
import type { Collector } from '../src/collectors/kit';
import { purview } from '../src/collectors/purview';
import { teams } from '../src/collectors/teams';
import { defender, entra, health, intune, licensing } from '../src/collectors/tenant';
import { exchange, onedrive, sharepoint } from '../src/collectors/usage';
import { cfg } from '../src/config';
import { detailRoutes } from '../src/detailRoutes';
import { liveFor, type StoredList } from '../src/details';
import { buildList, itemRef, portalLink } from '../src/details/core';
import { QUARANTINE_QUERY } from '../src/details/security';
import { capacityList, siteList, usageList } from '../src/details/storage';
import { graphSample, type Graph } from '../src/graph';

const GB = 1024 ** 3;
const DAY = 864e5;
const TID = '11111111-1111-4111-8111-111111111111';
const HASH = 'd41d8cd98f00b204e9800998ecf8427e';
const uid = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const iso = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const date = (days: number) => iso(days).slice(0, 10);
const denied = () => { throw new Error('Graph 403'); };
type Out = Awaited<ReturnType<Collector>>;

/** The first route found in the path or query answers. Anything else is denied. */
function graph(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const answer = async (path: string): Promise<any> => {
    calls.push(path);
    const key = Object.keys(routes).find((k) => path.includes(k));
    if (!key) return denied();
    const route = routes[key];
    return typeof route === 'function' ? route(path) : route;
  };
  const g = {
    get: answer, list: answer, report: answer, count: answer, hunt: answer,
    sample: async (path: string) => ({ rows: await answer(path), truncated: false }),
    batch: async (paths: string[]) => Promise.all(paths.map(answer)),
  } as unknown as Graph;
  return { g, calls };
}

const kpiOf = (out: Out, label: string) => out.kpis.find((k) => k.label === label)!;
const source = (out: Out, name: string) => out.lists?.find((l) => l.source === name);
const listed = (list: StoredList | undefined, tag: string) => list?.items.filter((i) => i.tags.includes(tag)).map((i) => i.title);

/** Every KPI that opens a list must show exactly the number of items in it, for every window. */
function expectCountsMatch(out: Out) {
  const checked: string[] = [];
  const check = (key: string, value: number) => {
    if (!isDetailListKey(key)) throw new Error(`Unknown list ${key}`);
    const { source: name, tag } = DETAIL_LISTS[key];
    const list = source(out, name);
    expect(list?.totals[tag], key).toBe(value);
    expect(listed(list, tag), key).toHaveLength(value);
    checked.push(key);
  };
  for (const k of out.kpis as Kpi[]) {
    if (!k.listKey) continue;
    if (k.activityCounts) for (const days of ACTIVITY_WINDOWS) check(listKeyForDays(k.listKey, days), k.activityCounts[days]);
    else check(k.listKey, Number(k.value));
  }
  return checked;
}

afterEach(() => { vi.resetAllMocks(); cfg.DETAIL_REF_SECRET = undefined; });

describe('list totals equal their KPIs', () => {
  it('teams: windows, owners, visibility, guests, shared channels and apps', async () => {
    const team = (n: number, last: string | null, more = {}) => ({
      reportRefreshDate: date(0), teamId: uid(n).toUpperCase(), teamName: `Team ${n}`, teamType: 'Private', lastActivityDate: last,
      guests: 0, activeUsers: 2, activeSharedChannels: 0, ...more,
    });
    const { g } = graph({
      getTeamsTeamActivityDetail: [team(1, date(3), { guests: 2 }), team(2, date(60), { activeSharedChannels: 1 }), team(3, date(100)), team(4, null)],
      '/teams?': [1, 2, 3, 4, 5].map((n) => ({ id: uid(n), displayName: `Team ${n}` })),
      '/groups?': [1, 2, 3, 4, 5].map((n) => ({ id: uid(n), displayName: `Team ${n}`, visibility: n < 3 ? 'Public' : 'Private' })),
      '/owners': (p: string) => (p.includes(uid(4)) ? { status: 403, body: {} } : { status: 200, body: { value: p.includes(uid(3)) ? [] : [{ id: 'o' }] } }),
      '/appCatalogs/teamsApps': [{ id: 'a', displayName: 'Expenses', appDefinitions: [{ publishingState: 'submitted', version: '1.2' }] }],
    });
    const out = await teams(g, TID);
    expect(expectCountsMatch(out)).toHaveLength(12);
    const list = source(out, 'teams');
    expect(listed(list, 'inactive-30')).toEqual(['Team 2', 'Team 3']);
    expect(listed(list, 'ownerless')).toEqual(['Team 3']);
    expect(list?.notes).toEqual([{ tag: 'ownerless', text: expect.stringContaining('4 of 5 teams') }]);
  });

  it('intune: the card and its list share the inventory, and only named fields are requested', async () => {
    const { g, calls } = graph({
      managedDevices: [
        { id: uid(1), deviceName: 'PC-1', operatingSystem: 'Windows', complianceState: 'noncompliant', serialNumber: 'SERIAL-1', imei: 'IMEI-1' },
        { id: uid(2), deviceName: 'Phone-1', operatingSystem: 'iOS', complianceState: 'noncompliant', phoneNumber: '+1 5550100' },
      ],
    });
    const out = await intune(g, TID);
    expect(out.lists).toHaveLength(1);
    expect(source(out, 'devices')).toMatchObject({ totals: { all: 2, platform: 2 }, notes: [] });
    expect(kpiOf(out, 'Non-compliant devices')).toMatchObject({ value: '2', listKey: 'devices-noncompliant' });
    expect(JSON.stringify(out)).not.toMatch(/SERIAL-1|IMEI-1|5550100/);
    expect(calls.join()).not.toMatch(/serialNumber|imei|phoneNumber|activationLock/i);
  });

  it('defender: shares one incident list and keeps message details out of the snapshot', async () => {
    const mail = (n: number) => ({
      Timestamp: iso(n), NetworkMessageId: `m${n}`, SenderFromAddress: 'sender@example.org', RecipientEmailAddress: `r${n}@contoso.com`, Subject: `Subject ${n}`, ThreatTypes: 'Phish',
    });
    const { g } = graph({
      '/security/incidents': [
        { id: '1', displayName: 'A', severity: 'high', createdDateTime: iso(1), incidentWebUrl: 'https://security.microsoft.com/incidents/1' },
        { id: '2', displayName: 'B', severity: 'low', createdDateTime: iso(2), incidentWebUrl: 'https://example.org/' },
      ],
      '/security/alerts_v2': Array.from({ length: 3 }, (_, i) => ({ id: `a${i}`, title: `Alert ${i}`, severity: 'low', createdDateTime: iso(1) })),
      '| summarize': [{ SPAM: 0, HSPM: 0, PHISH: 2, HPHISH: 0, MALWARE: 0, SPOOF: 0, QUARANTINED: 2 }],
      '| project': [mail(1), mail(2)],
    });
    const { lists, ...rest } = await defender(g, TID);
    expect(expectCountsMatch({ ...rest, lists })).toEqual(['incidents-open', 'incidents-high', 'mail-alerts-open', 'emails-quarantined']);
    expect(JSON.stringify(rest)).not.toMatch(/sender@|contoso\.com|Subject/);
    expect(lists?.find((l) => l.source === 'mail-alerts')?.notes).toEqual([]);
    expect(lists?.find((l) => l.source === 'incidents')?.items.map((i) => i.link)).toEqual(['https://security.microsoft.com/incidents/1', undefined]);
    expect(QUARANTINE_QUERY).toContain('take 5000');
  });

  it('defender: says when the count and the message list differ, and does not query an empty quarantine', async () => {
    const counts = (n: number) => ({ '| summarize': [{ SPAM: 0, HSPM: 0, PHISH: 0, HPHISH: 0, MALWARE: 0, SPOOF: 0, QUARANTINED: n }] });
    const differs = await defender(graph({ ...counts(3), '| project': [{ Timestamp: iso(1) }] }).g, TID);
    expect(source(differs, 'quarantine')).toMatchObject({ totals: { all: 3 }, notes: [{ text: expect.stringContaining('two queries') }] });
    const { g, calls } = graph(counts(0));
    expect(source(await defender(g, TID), 'quarantine')).toBeUndefined();
    expect(calls.some((c) => c.includes('| project'))).toBe(false);
  });

  it('purview: open and older alerts share a list', async () => {
    const alert = (n: number, age: number, status = 'new') => ({ id: `a${n}`, title: `Alert ${n}`, severity: 'medium', status, createdDateTime: iso(age) });
    const cases = [{ id: 'c1', displayName: 'New', status: 'active', createdDateTime: iso(10) }, { id: 'c2', displayName: 'Old', status: 'active', createdDateTime: iso(500) }, { id: 'c3', status: 'closed' }];
    const out = await purview(graph({ alerts_v2: [alert(1, 1), alert(2, 9), alert(3, 9, 'resolved')], ediscoveryCases: cases }).g, TID);
    expect(expectCountsMatch(out)).toEqual(['dlp-alerts-unassigned', 'dlp-alerts-open', 'dlp-alerts-stale', 'cases-open', 'cases-old']);
    expect(listed(source(out, 'dlp-alerts'), 'stale')).toEqual(['Alert 2']);
    expect(listed(source(out, 'cases'), 'old')).toEqual(['Old']);
    expect(source(out, 'dlp-alerts')?.notes).toEqual([]);
    const full = await purview(graph({ alerts_v2: Array.from({ length: 200 }, (_, i) => alert(i, 1)) }).g, TID);
    expect(source(full, 'dlp-alerts')).toMatchObject({ totals: { all: 200, stale: 0 }, notes: [] });
    expect(source(full, 'cases')).toBeUndefined();
  });

  it('exchange and onedrive: near the limit and inactive accounts share a list', async () => {
    const row = (name: string, used: number, last: number) => ({
      reportRefreshDate: date(0), userPrincipalName: name, ownerPrincipalName: name, storageUsedInBytes: used * GB,
      prohibitSendReceiveQuotaInBytes: 100 * GB, storageAllocatedInBytes: 100 * GB, lastActivityDate: date(last), isDeleted: false,
    });
    const rows = [row('full@contoso.com', 100, 200), row('near@contoso.com', 92, 1), row('idle@contoso.com', 1, 120), row('ok@contoso.com', 1, 1)];
    for (const [run, report, name] of [[exchange, 'getMailboxUsageDetail', 'mailboxes'], [onedrive, 'getOneDriveUsageAccountDetail', 'drives']] as const) {
      const out = await run(graph({ [report]: rows }).g, TID);
      expect(expectCountsMatch(out)).toHaveLength(2);
      expect(listed(source(out, name), 'near')).toEqual(['full@contoso.com', 'near@contoso.com']);
      expect(listed(source(out, name), 'idle')).toEqual(['full@contoso.com', 'idle@contoso.com']);
      expect(source(out, name)?.items).toHaveLength(3);
      expect(out.tables).toEqual([]);
    }
  });

  it('sharepoint: uses the live inventory, fills blank report URLs, and falls back to the report', async () => {
    const live = (n: number, age: number) => ({
      id: `contoso.sharepoint.com,${uid(n)},${uid(n + 50)}`, webUrl: `https://contoso.sharepoint.com/sites/Site${n}`, lastModifiedDateTime: iso(age), isPersonalSite: false,
    });
    const row = (n: number, used: number, age: number, url = '') => ({
      reportRefreshDate: date(0), siteId: uid(n), siteUrl: url, storageUsedInBytes: used * GB, storageAllocatedInBytes: 100 * GB, lastActivityDate: date(age), isDeleted: false,
    });
    const reports = { getSharePointSiteUsageDetail: [row(1, 95, 1), row(2, 10, 100)] };
    const out = await sharepoint(graph({ getAllSites: [live(1, 40), live(2, 100), live(3, 200)], ...reports }).g, TID);
    expect(expectCountsMatch(out)).toHaveLength(8);
    expect(listed(source(out, 'sites'), 'inactive-90')).toEqual(['Site2', 'Site3']);
    expect(source(out, 'site-storage')?.items[0]).toMatchObject({ title: 'Site1', live: live(1, 0).id, link: 'https://contoso.sharepoint.com/sites/Site1' });
    const fallback = await sharepoint(graph(reports).g, TID);
    expect(expectCountsMatch(fallback)).toHaveLength(8);
    expect(source(fallback, 'sites')?.items.every((i) => i.live === undefined && i.title.startsWith('Unnamed site'))).toBe(true);
  });

  it('sharepoint: never gives a site collection the name of its subsite', async () => {
    const live = (web: number, path: string) => ({ id: `contoso.sharepoint.com,${uid(1)},${uid(web)}`, webUrl: `https://contoso.sharepoint.com/sites/${path}`, lastModifiedDateTime: iso(1) });
    const run = async (siteUrl: string) => source(await sharepoint(graph({
      getAllSites: [live(51, 'Finance'), live(52, 'Finance/Archive')],
      getSharePointSiteUsageDetail: [{ reportRefreshDate: date(0), siteId: uid(1), siteUrl, storageUsedInBytes: 95 * GB, storageAllocatedInBytes: 100 * GB, lastActivityDate: date(1), isDeleted: false }],
    }).g, TID), 'site-storage')!.items[0];
    expect(await run('https://contoso.sharepoint.com/sites/Finance')).toMatchObject({ title: 'Finance', live: live(51, '').id });
    const blank = await run('');
    expect(blank.title).toBe('Unnamed site 1');
    expect(blank).not.toHaveProperty('live');
    expect(blank).not.toHaveProperty('link');
  });

  it('entra: users share one list, and a missing name does not blank the counts', async () => {
    const user = (n: number, more = {}) => ({ id: uid(n), accountEnabled: true, userType: 'Member', displayName: `User ${n}`, ...more });
    const seen = (age: number) => ({ signInActivity: { lastSuccessfulSignInDateTime: iso(age) } });
    const { g, calls } = graph({
      '/users?': [user(1, seen(1)), user(2, { ...seen(100), userType: 'Guest' }), user(3, { accountEnabled: false, userType: 'Guest' }), user(4, { displayName: null })],
      "'atRisk'&$select": [{ id: uid(1), userDisplayName: 'User 1', riskLevel: 'high' }],
      riskyUsers: 1,
      '/applications?': [{ id: uid(9), displayName: 'Sync', passwordCredentials: [{ endDateTime: iso(-5), keyId: 'KEY', hint: 'HINT' }, { endDateTime: iso(-5) }], keyCredentials: [{ endDateTime: iso(-400) }] }],
    });
    const out = await entra(g, TID);
    expect(expectCountsMatch(out)).toEqual([
      'users-all', 'users-active-30', 'users-active-90', 'users-active-180', 'users-disabled', 'users-guest', 'users-high-risk', 'credentials-expired', 'credentials-expiring', 'apps-expiring',
    ]);
    expect(listed(source(out, 'users'), 'guest')).toEqual(['User 2', 'User 3']);
    expect(new Set(source(out, 'credentials')?.items.map((i) => i.id)).size).toBe(2);
    expect(JSON.stringify(out.lists)).not.toMatch(/KEY|HINT/);
    expect(calls.filter((c) => c.includes('riskyUsers'))).toHaveLength(2);
  });

  it('entra: reads no names when nobody is at risk', async () => {
    const { g, calls } = graph({ riskyUsers: 0 });
    expect(kpiOf(await entra(g, TID), 'High-risk users')).toMatchObject({ value: '0' });
    expect(calls.filter((c) => c.includes('riskyUsers'))).toHaveLength(1);
  });

  it('licensing: an over-assigned license is on one list only', async () => {
    const sku = (name: string, enabled: number, used: number) => ({ skuId: name, skuPartNumber: name, prepaidUnits: { enabled, suspended: 0, warning: 1 }, consumedUnits: used });
    const out = await licensing(graph({ '/subscribedSkus': [sku('E5', 100, 98), sku('E3', 100, 103), sku('F3', 100, 5)] }).g, TID);
    expect(expectCountsMatch(out)).toEqual(['skus-low', 'skus-over']);
    expect(source(out, 'skus')?.items.map((i) => [i.title, i.tags])).toEqual([['E3', ['over']], ['E5', ['low']]]);
  });

  it('health: the snapshot has every counted issue and change', async () => {
    const issue = (n: number, classification: string, service: string) => ({ id: `I${n}`, title: `Issue ${n}`, classification, service });
    const messages = Array.from({ length: 60 }, (_, i) => ({ id: `M${i}`, lastModifiedDateTime: iso(i), ...(i > 55 ? { actionRequiredByDateTime: iso(-10) } : {}) }));
    const out = await health(graph({
      '/issues': [issue(1, 'incident', 'Exchange Online'), issue(2, 'advisory', 'Exchange'), ...Array.from({ length: 70 }, (_, i) => issue(i + 3, 'advisory', 'Other'))],
      '/messages': messages,
    }).g, TID);
    const { issues, messages: kept, omittedIssues } = out.healthItems!;
    expect(issues.filter((i) => i.classification !== 'incident')).toHaveLength(Number(kpiOf(out, 'Active advisories').value));
    expect(new Set(issues.map((i) => i.workload)).size).toBe(Number(kpiOf(out, 'Workloads with open issues').value));
    expect(kept.filter((m) => m.actionRequiredByDateTime)).toHaveLength(Number(kpiOf(out, 'Message center changes needing action').value));
    expect([kept.length, omittedIssues, out.lists]).toEqual([54, undefined, undefined]);
    expect(kpiOf(out, 'Message center changes needing action').statusText).toBe('Plan'); // All are due in the future.
  });
});

describe('concealed usage reports', () => {
  it('explains the setting and never looks concealed rows up', async () => {
    const row = { reportRefreshDate: date(0), storageUsedInBytes: 99 * GB, prohibitSendReceiveQuotaInBytes: 100 * GB, lastActivityDate: date(1), isDeleted: false };
    const out = await exchange(graph({ getMailboxUsageDetail: [{ ...row, userPrincipalName: HASH }, { ...row, userPrincipalName: HASH.replace('d', 'e') }] }).g, TID);
    const list = source(out, 'mailboxes')!;
    expect(list.notes[0].text).toContain('conceals names');
    expect(list.items.map((i) => [i.title, i.live])).toEqual([['Concealed mailbox 1', undefined], ['Concealed mailbox 2', undefined]]);
    expect(JSON.stringify(list)).not.toContain(HASH);
    const batch = vi.fn();
    expect(await liveFor({ batch }, 'mailbox', list.items[0].live)).toEqual([]);
    expect(batch).not.toHaveBeenCalled();
  });

  it('keeps the ID of a hidden row when the report order changes', () => {
    const usageRow = (owner: string, used: number) => ({ owner, used, quota: 100, tags: ['near'] });
    const zero = '00000000-0000-0000-0000-000000000000';
    for (const [a, b] of [
      [usageRow(HASH, 95), usageRow(HASH.replace('d', 'e'), 95)],
      [usageRow('Unavailable', 95), usageRow('Unavailable', 96)],
      [{ ...usageRow('Unavailable', 95), siteId: zero }, { ...usageRow('Unavailable', 96), siteId: zero }],
    ]) {
      const ids = (rows: typeof a[]) => usageList('mailboxes', rows, ['near']).items.map((i) => i.id);
      expect(ids([b, a])).toEqual(ids([a, b]).reverse());
      expect(new Set(ids([a, b])).size).toBe(2);
    }
    const site = (url: string) => ({ id: '', url, last: 1, live: false, tags: ['all'] });
    const siteIds = (urls: string[]) => siteList(urls.map(site), ['all']).items.map((i) => i.id).sort();
    expect(siteIds([HASH, HASH.replace('d', 'e')])).toEqual(siteIds([HASH.replace('d', 'e'), HASH]));
  });
});

describe('building blocks', () => {
  it('builds capacity lists with links for sites only', () => {
    const row = { id: 'x', used: '9 GiB', end: '10 GiB · ~3 d', fields: [], live: 'live-id' };
    expect(capacityList('mailbox-capacity', [{ ...row, label: 'a@contoso.com' }])).toMatchObject({ totals: { review: 1 }, items: [{ title: 'a@contoso.com', live: 'live-id' }] });
    expect(capacityList('site-growth', [{ ...row, label: 'https://contoso.sharepoint.com/sites/A' }, { ...row, id: 'y', label: 'y' }]).items)
      .toMatchObject([{ title: 'A', link: 'https://contoso.sharepoint.com/sites/A' }, { title: 'Unnamed site', subtitle: 'y' }]);
  });

  it('keeps the shorter lists when a source exceeds the cap', () => {
    const items = Array.from({ length: DETAIL_MAX_ITEMS + 10 }, (_, i) => ({ id: String(i), title: '', cells: [], sections: [], tags: i >= DETAIL_MAX_ITEMS ? ['all', 'few'] : ['all'] }));
    const list = buildList('users', items, ['all', 'few']);
    expect(list.totals).toEqual({ all: DETAIL_MAX_ITEMS + 10, few: 10 });
    expect(list.items).toHaveLength(DETAIL_MAX_ITEMS);
    expect(listed(list, 'few')).toHaveLength(10);
  });

  it('allows only HTTPS links to Microsoft portals and SharePoint sites', () => {
    for (const url of ['https://security.microsoft.com/incidents/1', 'https://contoso.sharepoint.com/sites/a', 'https://contoso-my.sharepoint.com/x']) {
      expect(portalLink(url)).toBe(url);
    }
    for (const url of [
      'http://security.microsoft.com/', 'https://security.microsoft.com.example.org/', 'https://a.b.sharepoint.com/', 'https://user:pw@security.microsoft.com/',
      'https://security.microsoft.com:8443/', 'javascript:alert(1)', 'https://sharepoint.com/', '', null, {},
    ]) expect(portalLink(url)).toBeUndefined();
  });

  it('samples pages up to a limit and says when rows remain', async () => {
    const next = 'https://graph.microsoft.com/v1.0/groups?$skiptoken=abc';
    const load = vi.fn(async (path: string) => (path === '/groups' ? { value: [1, 2], '@odata.nextLink': next } : { value: [3] }));
    expect(await graphSample('/groups', load, 2)).toEqual({ rows: [1, 2], truncated: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(await graphSample('/groups', load, 3)).toEqual({ rows: [1, 2, 3], truncated: false });
    expect(await graphSample('/groups', async () => ({ value: [1, 2, 3] }), 2)).toEqual({ rows: [1, 2], truncated: true });
    await expect(graphSample('/groups', async () => ({}), 2)).rejects.toThrow('Incomplete');
    await expect(graphSample('/groups', async () => ({ value: [1], '@odata.nextLink': 'https://example.org/' }), 9)).rejects.toThrow('continuation');
  });
});

describe('live sections', () => {
  const siteId = `contoso.sharepoint.com,${uid(1)},${uid(2)}`;

  it.each([
    ['team', uid(1), 2, 'Group.Read.All'], ['device', uid(1), 1, 'DeviceManagementManagedDevices.Read.All'], ['incident', '42', 1, 'SecurityIncident.Read.All'],
    ['alert', 'da637_-1', 1, 'SecurityAlert.Read.All'], ['case', uid(1), 1, 'eDiscovery.Read.All'], ['mailbox', "o'neil@contoso.com", 2, 'MailboxSettings.Read'],
    ['drive', 'a@contoso.com', 2, 'Files.Read.All'], ['site', siteId, 1, 'Sites.Read.All'], ['credential', uid(1), 1, 'Application.Read.All'],
  ] as const)('%s: a missing grant affects only its own section', async (kind, id, count, permission) => {
    const batch = vi.fn(async (paths: string[]) => paths.map((_, i) => (i === paths.length - 1 ? { status: 403, body: { error: 'raw' } } : { status: 200, body: {} })));
    const out = await liveFor({ batch } as any, kind, id);
    expect(out).toHaveLength(count);
    expect(out.at(-1)).toMatchObject({ state: 'permission', note: expect.stringContaining(permission) });
    expect(out.slice(0, -1).every((s) => s.state === 'ready')).toBe(true);
    expect(batch.mock.calls[0][0].every((p) => p.includes(encodeURIComponent(id)))).toBe(true);
    expect(JSON.stringify(out)).not.toContain('raw');
  });

  it('rejects IDs of the wrong shape before any request', async () => {
    const batch = vi.fn();
    for (const [kind, id] of [['team', '../users'], ['incident', '1/alerts'], ['alert', 'a?b'], ['mailbox', 'a@b/../c'], ['site', 'root'], ['email', 'x'], ['sku', uid(1)]] as const) {
      expect(await liveFor({ batch }, kind, id)).toEqual([]);
    }
    expect(batch).not.toHaveBeenCalled();
  });

  it('drops automatic reply text, device identifiers and alert evidence', async () => {
    const read = async (kind: 'mailbox' | 'device' | 'alert', id: string, body: object) =>
      JSON.stringify(await liveFor({ batch: async (paths: string[]) => paths.map(() => ({ status: 200, body })) } as any, kind, id));
    const mailbox = await read('mailbox', 'a@contoso.com', {
      timeZone: 'UTC', userPurpose: { value: 'shared' }, automaticRepliesSetting: { status: 'alwaysEnabled', internalReplyMessage: 'PRIVATE', externalReplyMessage: 'PRIVATE' },
    });
    expect(mailbox).toContain('"On"');
    expect(mailbox).toContain('Shared');
    expect(mailbox).not.toContain('PRIVATE');
    expect(await read('device', uid(1), { complianceState: 'noncompliant', serialNumber: 'PRIVATE', imei: 'PRIVATE', activationLockBypassCode: 'PRIVATE' })).not.toContain('PRIVATE');
    expect(await read('alert', 'a1', { status: 'new', evidence: [{ userAccount: 'PRIVATE' }] })).not.toContain('PRIVATE');
  });
});

describe('list routes', () => {
  const SECRET = 'test-only-secret-test-only-secret';
  const reader: User = { tid: TID, name: 'Reader', hasRole: true };
  beforeEach(() => { cfg.DETAIL_REF_SECRET = SECRET; });

  async function post(user: User, url: string, payload: object = {}) {
    const app = Fastify();
    app.addHook('preHandler', async (req) => { req.user = user; });
    await app.register(detailRoutes);
    return app.inject({ method: 'POST', url: `/api/services/${url}`, payload });
  }

  it('needs the trace role for quarantined mail, for the list and for one message', async () => {
    const mail = { source: 'quarantine', collectedAt: new Date().toISOString(), totals: { all: 1 }, notes: [], items: [{ id: 'm1', title: 'Secret subject', cells: ['Phish', date(1)], tags: ['all'], sections: [] }] };
    mocks.loadList.mockResolvedValue(mail);
    const url = 'defender/lists/emails-quarantined';
    const item = { ref: itemRef(SECRET, TID, 'email', 'm1') };
    for (const res of [await post(reader, url), await post(reader, `${url}/item`, item)]) {
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toContain('Hub.TraceReader');
      expect(res.body).not.toContain('Secret subject');
    }
    expect((await post({ ...reader, hasRole: false, hasTraceRole: true }, url)).statusCode).toBe(403);
    expect(mocks.loadList).not.toHaveBeenCalled();
    const tracer = { ...reader, hasTraceRole: true };
    expect((await post(tracer, url)).json()).toMatchObject({ total: 1, items: [{ title: 'Secret subject' }] });
    expect((await post(tracer, `${url}/item`, item)).json()).toMatchObject({ title: 'Secret subject', sections: [] });
  });

  it('filters by list, passes on its notes, and opens only items of that list', async () => {
    const entry = (id: string, tags: string[]) => ({ id, title: id, cells: [], tags, sections: [], link: 'https://example.org/' });
    mocks.loadList.mockResolvedValue({
      source: 'incidents', collectedAt: new Date().toISOString(), totals: { all: 2 }, items: [entry('high', ['all', 'high']), entry('low', ['all'])],
      notes: [{ text: 'For all' }, { tag: 'high', text: 'For high' }],
    });
    expect((await post(reader, 'defender/lists/incidents-open')).json()).toMatchObject({ total: 2, matches: 2, notes: ['For all'] });
    // Without a total the KPI was n/a, so the list is not presented as current.
    expect((await post(reader, 'defender/lists/incidents-high')).json()).toMatchObject({ state: 'unavailable', items: [] });
    const ref = itemRef(SECRET, TID, 'incident', 'low');
    expect((await post(reader, 'defender/lists/incidents-high/item', { ref })).statusCode).toBe(404);
    const opened = (await post(reader, 'defender/lists/incidents-open/item', { ref })).json();
    expect(opened).toMatchObject({ title: 'low' });
    expect(opened).not.toHaveProperty('link');
    expect((await post(reader, 'purview/lists/incidents-open')).statusCode).toBe(404);
    expect((await post(reader, 'defender/lists/incidents-open', { platform: 'iOS' })).statusCode).toBe(400);
  });

  it('filters devices by platform, also on links to the former platform list', async () => {
    const device = (id: string, os: string) => ({ id, title: id, cells: [os, '2026-01-01'], tags: ['all', 'platform'], sections: [] });
    mocks.loadList.mockResolvedValue({
      source: 'devices', collectedAt: new Date().toISOString(), totals: { all: 3, platform: 3 }, notes: [], items: [device('a', 'iOS'), device('b', 'Windows'), device('c', 'Windows')],
    });
    const platforms = [{ platform: 'Windows', count: 2 }, { platform: 'iOS', count: 1 }];
    for (const key of ['devices-noncompliant', 'devices-by-platform']) {
      expect((await post(reader, `intune/lists/${key}`)).json()).toMatchObject({ total: 3, matches: 3, platforms });
      expect((await post(reader, `intune/lists/${key}`, { platform: 'Windows', search: 'c' })).json()).toMatchObject({ total: 3, matches: 1, platforms });
    }
    expect((await post(reader, 'intune/lists/devices-noncompliant', { platform: 'Other' })).json()).toMatchObject({ matches: 0, items: [] });
  });
});