import { coveredByKpi, findingsCoverage, kpiCount, type Kpi, type PostureFinding, type ServiceSnapshot } from '@hub/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const points = vi.hoisted(() => new Map<string, Map<number, unknown>>());
vi.mock('../src/insights/history', () => ({
  deviceKey: (tid: string, id: string) => `${tid}:${id.trim().toLowerCase()}`,
  savePoints: vi.fn(async (tid: string, kind: string, rows: { at: number; data: unknown }[]) => {
    const series = points.get(`${tid}/${kind}`) ?? new Map<number, unknown>();
    for (const { at, data } of rows) series.set(at, data);
    points.set(`${tid}/${kind}`, series);
  }),
  readPoints: vi.fn(async (tid: string, kind: string, since: number, before: number) =>
    [...(points.get(`${tid}/${kind}`) ?? [])].filter(([at]) => at >= since && at < before)
      .sort(([a], [b]) => a - b).map(([at, data]) => ({ at, data }))),
}));

import type { Collector } from '../src/collectors/kit';
import { purview } from '../src/collectors/purview';
import { teams } from '../src/collectors/teams';
import { defender, entra, health, intune } from '../src/collectors/tenant';
import { exchange, sharepoint } from '../src/collectors/usage';
import { listInput } from '../src/details/core';
import type { Graph } from '../src/graph';
import { compliance } from '../src/insights/compliance';
import { correlateInsights } from '../src/insights/correlate';
import { present } from '../src/insights/evidence';
import { savePoints } from '../src/insights/history';
import { signInClusters } from '../src/insights/signins';
import { devices as deviceChecks } from '../src/posture/devices';
import { policies } from '../src/posture/policies';
import { collectionGraph } from '../src/posture/run';

const TID = '11111111-1111-4111-8111-111111111111';
const Q = 15 * 60_000;
const DAY = 96 * Q;
const GB = 1024 ** 3;
const uid = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const denied = () => { throw new Error('Graph 403'); };
type Out = Awaited<ReturnType<Collector>>;
const kpiOf = (out: { kpis: Kpi[] }, label: string) => out.kpis.find((k) => k.label === label)!;
const source = (out: Out, name: string) => out.lists?.find((l) => l.source === name);

/** The first route found in the path answers. A route can be an array, a value or a function. */
function graph(routes: Record<string, unknown>, limit?: number) {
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
    sample: async (path: string, max: number) => {
      const rows = await answer(path);
      const cap = Math.min(max, limit ?? max);
      return { rows: rows.slice(0, cap), truncated: rows.length > cap };
    },
    batch: async (paths: string[]) => Promise.all(paths.map(answer)),
  } as unknown as Graph;
  return { g, calls };
}

beforeEach(() => points.clear());
afterEach(() => { vi.useRealTimers(); });

describe('Conditional Access coverage', () => {
  const now = Date.parse('2026-12-22T12:07:00Z');
  const closed = Date.parse('2026-12-22T11:45:00Z'); // End of the last closed quarter that is read.
  const device = (n: number, state: string, sync = now - Q) => ({
    id: `d${n}`, operatingSystem: 'Windows', osVersion: '11', complianceState: state, lastSyncDateTime: new Date(sync).toISOString(), azureADDeviceId: `entra-${n}`,
  });
  const fleet = [device(1, 'noncompliant'), device(2, 'compliant')];
  const run = async (rows: object[] = fleet) => (await compliance({ list: async () => rows } as unknown as Graph, TID, false, now));
  const quarters = (count: number, end = closed) => Array.from({ length: count }, (_, i) => ({ at: end - (i + 1) * Q, data: [] as string[] }));
  const card = async (rows?: object[]) => (await run(rows)).kpis[1];

  it('reports zero only for 96 of 96 quarters', async () => {
    await savePoints(TID, 'blocks', quarters(95));
    expect(await card()).toMatchObject({ value: 'n/a', statusText: 'Building history', hint: expect.stringContaining('95/96') });
    await savePoints(TID, 'blocks', quarters(96));
    expect(await card()).toMatchObject({ value: '0', status: 'ok', hint: expect.stringContaining('96/96') });
  });

  it('does not count a quarter that was only polled while empty', async () => {
    const all = quarters(96);
    await savePoints(TID, 'blocks', all.filter((_, i) => i !== 40));
    await savePoints(TID, 'polls', [all[40]]);
    expect(await card()).toMatchObject({ value: 'n/a', hint: expect.stringContaining('95/96') });
  });

  it('reads quiet quarters again after a later event, so logs that are hours late are not lost', async () => {
    const event = (at: number, more = {}) => ({
      id: `e${at}`, createdDateTime: new Date(at).toISOString(), appId: 'app', isInteractive: true, userId: 'u', status: { errorCode: 0 }, ...more,
    });
    const blocked = event(closed + Q, { status: { errorCode: 53003 }, conditionalAccessStatus: 'failure', deviceDetail: { deviceId: 'entra-1' } });
    let log: ReturnType<typeof event>[] = [];
    let rereadFails = false;
    const list = vi.fn(async (path: string) => {
      const [from, to] = decodeURIComponent(path).match(/\d{4}-[\d-]+T[\d:.]+Z/g)!.map((d) => Date.parse(d));
      if (rereadFails && from < closed + 8 * Q) throw new Error('Graph 503');
      return log.filter((e) => Date.parse(e.createdDateTime) >= from && Date.parse(e.createdDateTime) <= to);
    });
    const poll = (k: number) => signInClusters({ list } as unknown as Graph, TID, now + k * Q);
    const later = async () => (await compliance({ list: async () => fleet } as unknown as Graph, TID, false, now + 12 * Q)).kpis[1];
    const outage = async () => {
      points.clear();
      await savePoints(TID, 'blocks', quarters(96));
      log = [];
      for (const k of [2, 4, 6, 8, 10]) await poll(k);
      log = [event(closed + 11 * Q)];
    };

    // A later event alone proves nothing while the second read fails.
    await outage();
    rereadFails = true;
    await poll(12);
    expect(await later()).toMatchObject({ value: 'n/a', statusText: 'Building history' });
    // The next poll tries again and finds the late failure.
    rereadFails = false;
    log.push(blocked);
    await poll(12);
    expect(await later()).toMatchObject({ value: '1', status: 'wn' });

    // Quarters that are still empty were really quiet, and are not read a third time.
    await outage();
    await poll(12);
    expect(await later()).toMatchObject({ value: '0', status: 'ok', hint: expect.stringContaining('96/96') });
    list.mockClear();
    await poll(12);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('shows no healthy zero when a non-compliant device has no Entra ID', async () => {
    const rows = [...fleet, { ...device(3, 'noncompliant'), azureADDeviceId: '00000000-0000-0000-0000-000000000000' }, { ...device(4, 'noncompliant'), azureADDeviceId: undefined }];
    await savePoints(TID, 'blocks', quarters(96));
    expect(await card(rows)).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Incomplete', hint: expect.stringContaining('2 more') });
    await savePoints(TID, 'blocks', [{ at: closed - 9 * Q, data: [`${TID}:entra-1`] }]);
    expect(await card(rows)).toMatchObject({ value: '1', status: 'wn', hint: expect.stringContaining('2 more') });
  });

  it('moves the window back past trailing quiet quarters, up to one hour', async () => {
    await savePoints(TID, 'blocks', quarters(96, closed - 4 * Q));
    await savePoints(TID, 'polls', quarters(4));
    expect(await card()).toMatchObject({ value: '0' });
    points.clear();
    await savePoints(TID, 'blocks', quarters(96, closed - 5 * Q));
    await savePoints(TID, 'polls', quarters(5));
    expect(await card()).toMatchObject({ value: 'n/a', statusText: 'Unavailable' });
  });

  it('ignores the open quarter and matches devices that have not synced for a day', async () => {
    const old = [device(1, 'noncompliant', now - 3 * DAY), device(2, 'compliant')];
    await savePoints(TID, 'blocks', [...quarters(96), { at: closed, data: [`${TID}:entra-1`] }]);
    expect(await card(old)).toMatchObject({ value: '0' });
    await savePoints(TID, 'blocks', [{ at: closed - 50 * Q, data: [`${TID}:entra-1`] }]);
    expect(await card(old)).toMatchObject({ value: '1', status: 'wn' });
  });

  it('stores trailing quiet quarters as polled, and earlier ones as measured once an event follows', async () => {
    const event = (at: number) => ({ id: `e${at}`, createdDateTime: new Date(at).toISOString(), appId: 'app', isInteractive: true, userId: 'u', status: { errorCode: 0 } });
    const poll = (rows: ReturnType<typeof event>[], at: number) => signInClusters({
      list: async (path: string) => {
        const [from, to] = decodeURIComponent(path).match(/\d{4}-[\d-]+T[\d:.]+Z/g)!.map((d) => Date.parse(d));
        return rows && rows.filter((e) => Date.parse(e.createdDateTime) >= from && Date.parse(e.createdDateTime) <= to);
      },
    } as unknown as Graph, TID, at);
    const stored = (kind: string) => [...(points.get(`${TID}/${kind}`)?.keys() ?? [])].sort();
    await poll([event(closed - 3 * Q)], now);
    expect(stored('blocks')).toEqual([closed - 4 * Q, closed - 3 * Q]);
    expect(stored('polls')).toEqual([closed - 2 * Q, closed - Q]);
    await poll([event(closed + Q)], now + 2 * Q);
    expect(stored('blocks')).toEqual([closed - 4 * Q, closed - 3 * Q, closed - 2 * Q, closed - Q, closed, closed + Q]);
    await expect(poll(null as never, now + 4 * Q)).resolves.toMatchObject({ evidence: { state: 'incomplete' } });
    expect(stored('polls')).toEqual([closed - 2 * Q, closed - Q]);
  });

  it('reads the quarter before the window again when the window starts with a quiet one', async () => {
    const event = (at: number, more = {}) => ({
      id: `e${at}`, createdDateTime: new Date(at).toISOString(), appId: 'app', isInteractive: true, userId: 'u', status: { errorCode: 0 }, ...more,
    });
    let log = [event(closed - 3 * Q)];
    let failBefore = 0;
    const list = vi.fn(async (path: string) => {
      const [from, to] = decodeURIComponent(path).match(/\d{4}-[\d-]+T[\d:.]+Z/g)!.map((d) => Date.parse(d));
      if (from < failBefore) throw new Error('Graph 503');
      return log.filter((e) => Date.parse(e.createdDateTime) >= from && Date.parse(e.createdDateTime) <= to);
    });
    const poll = (k: number) => signInClusters({ list } as unknown as Graph, TID, now + k * Q);
    const blocks = () => points.get(`${TID}/blocks`)!;
    await poll(0);
    expect(blocks().get(closed - 3 * Q)).toEqual([]);

    // The delay cut the last busy quarter short. The next window starts right after it.
    log = [...log, event(closed - 3 * Q + 60_000, { status: { errorCode: 53003 }, conditionalAccessStatus: 'failure', deviceDetail: { deviceId: 'entra-1' } }), event(closed + Q), event(closed + 3 * Q)];
    failBefore = closed - 2 * Q;
    await poll(2);
    expect(blocks().get(closed - 3 * Q)).toEqual([]);
    expect(blocks().has(closed - 2 * Q)).toBe(false); // Unmeasured, so that the next poll retries.
    failBefore = 0;
    await poll(4);
    expect(blocks().get(closed - 3 * Q)).toEqual([`${TID}:entra-1`]);
    expect(blocks().has(closed - 2 * Q)).toBe(true);
    list.mockClear();
    await poll(4);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('reports how many apps the cluster detector covers', async () => {
    const rows = (app: string, at: number, n: number) => Array.from({ length: n }, (_, i) => ({
      id: `${app}-${at}-${i}`, createdDateTime: new Date(at).toISOString(), appId: app, isInteractive: true, userId: `u${i}`, status: { errorCode: 0 },
    }));
    const list = async () => [...rows('big', closed - 2 * Q, 100), ...rows('big', closed - Q, 100), ...rows('small', closed - Q, 5)];
    const result = await signInClusters({ list } as unknown as Graph, TID, now);
    expect(result.evidence.state).toBe('warming');
    expect(result.kpis).toMatchObject([{ label: 'Apps with enough sign-ins to detect clusters', value: '1 of 2', status: 'in' }]);
    const snapshot: ServiceSnapshot = { service: 'entra', collectedAt: new Date(now).toISOString(), kpis: [], tables: [], findings: [result] };
    expect(present(snapshot, TID, now).kpis.map((k) => k.value)).toEqual(['n/a', '1 of 2']);
  });
});

describe('Message center', () => {
  const label = 'Message center changes needing action';
  const messages = (rows: unknown) => graph({ '/issues': [], '/messages': rows });

  it('reads every page and keeps changes for 30 days after their due date', async () => {
    const filler = Array.from({ length: 100 }, (_, i) => ({ id: `F${i}`, lastModifiedDateTime: iso(-1) }));
    const list = vi.fn(async (path: string, _maxPages?: number) => (path.includes('/issues') ? [] : [
      ...filler, // The first page
      ...[5, -1, -29.9, -30.1].map((due, i) => ({ id: `M${i}`, lastModifiedDateTime: iso(-60), actionRequiredByDateTime: iso(due) })),
    ]));
    const out = await health({ list } as unknown as Graph, TID);
    expect(list.mock.calls.find(([path]) => path.includes('/messages'))).toHaveLength(1);
    expect(kpiOf(out, label)).toMatchObject({ value: '3', status: 'wn', statusText: '2 overdue' });
    expect(out.healthItems?.messages.filter((m) => m.actionRequiredByDateTime).map((m) => m.id).sort()).toEqual(['M0', 'M1', 'M2']);
    // The IDs that keep ownership records cover every post, also those left out above.
    expect(out.messageIds).toHaveLength(104);
    expect(out.messageIds).toContain('M3');
  });

  it('names a missing permission only for 401 and 403', async () => {
    for (const code of [401, 403]) {
      const out = await health(messages(() => { throw new Error(`Graph ${code} for /admin`); }).g, TID);
      expect(kpiOf(out, label)).toMatchObject({ value: 'n/a', statusText: 'No access' });
      expect(out.healthItems?.messagesUnavailable).toContain('ServiceMessage.Read.All');
      expect(out).not.toHaveProperty('messageIds');
    }
    const failed = await health(messages(() => { throw new Error('Incomplete Graph pagination'); }).g, TID);
    expect(kpiOf(failed, label)).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    expect(failed.healthItems?.messagesUnavailable).not.toContain('ServiceMessage');
    expect((await health(messages([]).g, TID)).healthItems).not.toHaveProperty('messagesUnavailable');
  });
});

describe('Defender and Purview queues', () => {
  const item = (n: number, severity = 'low', status = 'new', age = 1) => ({ id: `q${n}`, title: `Item ${n}`, severity, status, createdDateTime: iso(-age) });

  it('counts every unresolved incident state and filters products at the source', async () => {
    const { g, calls } = graph({
      '/security/incidents': ['active', 'inProgress', 'awaitingAction', 'redirected', 'resolved'].map((s, i) => item(i, 'medium', s)),
      '/security/alerts_v2': [item(9, 'low', 'inProgress')],
    });
    const out = await defender(g, TID);
    expect(kpiOf(out, 'Open incidents')).toMatchObject({ value: '3', status: 'wn' });
    expect(kpiOf(out, 'Open Defender for Office 365 alerts').value).toBe('1');
    expect(calls).toContainEqual(expect.stringContaining("status ne 'resolved' and status ne 'redirected'"));
    expect(calls).toContainEqual(expect.stringContaining("serviceSource eq 'microsoftDefenderForOffice365' and status ne 'resolved'"));
    const dlp = graph({ alerts_v2: [] });
    expect(kpiOf(await purview(dlp.g, TID), 'Open DLP alerts')).toMatchObject({ value: '0', status: 'ok' });
    expect(dlp.calls).toContainEqual(expect.stringContaining("serviceSource eq 'dataLossPrevention' and status ne 'resolved'"));
  });

  it('shows a minimum at the cap, and never a healthy zero', async () => {
    const many = Array.from({ length: 5001 }, (_, i) => item(i));
    const out = await defender(graph({ '/security/incidents': many, '/security/alerts_v2': many }).g, TID);
    expect(kpiOf(out, 'Open incidents')).toMatchObject({ value: '5000+', statusText: 'Incomplete', listKey: 'incidents-open' });
    expect(kpiOf(out, 'High-severity incidents')).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Incomplete' });
    expect(source(out, 'incidents')).toMatchObject({ totals: { all: 5000 }, notes: [{ text: expect.stringContaining('5,000') }] });
    expect(source(out, 'incidents')?.totals).not.toHaveProperty('high');
    const dlp = await purview(graph({ alerts_v2: many }).g, TID);
    expect(kpiOf(dlp, 'Open DLP alerts')).toMatchObject({ value: '5000+', statusText: 'Incomplete' });
    expect(kpiOf(dlp, 'DLP alerts open over 3 days').value).toBe('n/a');
    expect(['5000+', '1,234', '3', 'n/a', '3 of 41', ''].map(kpiCount)).toEqual([5000, 1234, 3, null, null, null]);
  });

  it('separates a denied queue from an incomplete one', async () => {
    const out = await defender(graph({ '/security/alerts_v2': () => { throw new Error('Graph 503'); } }).g, TID);
    expect(kpiOf(out, 'Open incidents')).toMatchObject({ value: 'n/a', statusText: 'No access', hint: expect.stringContaining('SecurityIncident') });
    expect(kpiOf(out, 'Open Defender for Office 365 alerts')).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
  });

  it('lets one card own a high-severity incident, and never adds incidents to alerts', async () => {
    const out = await defender(graph({ '/security/incidents': [item(1, 'high')], '/security/alerts_v2': [item(2, 'high'), item(3, 'low')] }).g, TID);
    expect([kpiOf(out, 'Open incidents').status, kpiOf(out, 'High-severity incidents').status]).toEqual(['in', 'cr']);
    const chart = out.charts?.find((c) => c.id === 'defender-severity-breakdown');
    expect(chart).toMatchObject({ kind: 'grouped-bars', series: [{ key: 'incidents' }, { key: 'alerts' }] });
    expect(chart?.kind === 'grouped-bars' && chart.items[0]).toEqual({ label: 'High', values: { incidents: 1, alerts: 1 } });
    const partial = (await defender(graph({ '/security/alerts_v2': [item(2)] }).g, TID)).charts?.find((c) => c.id === 'defender-severity-breakdown');
    expect(partial?.kind === 'grouped-bars' && partial.series.map((s) => s.key)).toEqual(['alerts']);
  });

  it('warns once about DLP alerts', async () => {
    const out = await purview(graph({ alerts_v2: Array.from({ length: 9 }, (_, i) => item(i, 'low', 'new', 9)) }).g, TID);
    expect(out.kpis.filter((k) => k.status === 'wn' || k.status === 'cr').map((k) => k.label)).toEqual(['Open DLP alerts']);
    expect(correlateInsights([{ service: 'purview', collectedAt: new Date().toISOString(), kpis: out.kpis, tables: [] }])).toEqual([]);
  });
});

describe('MFA coverage', () => {
  const person = (n: number, registered: boolean, capable = registered, isAdmin = false) => ({ id: uid(n), isMfaRegistered: registered, isMfaCapable: capable, isAdmin });
  const user = (n: number, more = {}) => ({ id: uid(n), accountEnabled: true, userType: 'Member', ...more });
  const mfaRows = (out: Out) => {
    const chart = out.charts?.find((c) => c.id === 'entra-directory-breakdown');
    return chart?.kind === 'progress' ? chart.items.filter((i) => i.label.startsWith('MFA')) : [];
  };

  it('uses report users as the denominator, with one read for the card and the check', async () => {
    const { g, calls } = graph({
      // Two disabled users are in the directory but not in the report. The guest is in both.
      '/users?': [user(1), user(2, { userType: 'Guest' }), user(3), user(4, { accountEnabled: false }), user(5, { accountEnabled: false })],
      userRegistrationDetails: [person(1, true), person(2, true, false), person(3, false, false, true)],
    });
    const shared = collectionGraph(g);
    const out = await entra(shared, TID);
    expect(kpiOf(out, 'Users without MFA')).toMatchObject({ value: '1', status: 'in', statusText: '1 admins' });
    expect(kpiOf(out, 'Administrators without MFA capability')).toMatchObject({ value: '1', status: 'cr' });
    expect(mfaRows(out)).toMatchObject([
      { label: 'MFA registered', value: 2, max: 3 }, { label: 'MFA capable', value: 1, max: 3 },
    ]);
    const check = await policies.find((p) => p.id === 'mfaReadiness')!.run(shared, Date.now());
    expect(check).toMatchObject({ detail: expect.stringContaining('1/3 MFA capable; 2 registered') });
    expect(check).not.toHaveProperty('beyondKpi'); // The card for administrators has the same warning.
    expect(calls.filter((c) => c.includes('userRegistrationDetails'))).toEqual(['/reports/authenticationMethods/userRegistrationDetails']);
  });

  it('shows n/a for an empty, malformed or denied report', async () => {
    const card = async (report: unknown) => kpiOf(await entra(graph({ userRegistrationDetails: report }).g, TID), 'Users without MFA');
    expect(await card([])).toMatchObject({ value: 'n/a', statusText: 'No data' });
    expect(await card([person(1, true), { id: uid(2), isAdmin: false }])).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    expect(await card(denied)).toMatchObject({ value: 'n/a', statusText: 'No access' });
  });
});

describe('Group sites without an owner', () => {
  const groups = (n: number, more = {}) => Array.from({ length: n }, (_, i) => ({
    id: uid(i + 1), displayName: `Group ${i + 1}`, groupTypes: ['Unified'], onPremisesSyncEnabled: null, resourceProvisioningOptions: [], ...more,
  }));
  const routes = {
    '/sites/root': (p: string) => {
      const n = Number(p.split('/')[2].slice(-12));
      return { status: 200, body: { id: `contoso.sharepoint.com,${uid(n)},${uid(n)}`, webUrl: `https://contoso.sharepoint.com/sites/G${n}` } };
    },
    '/owners': { status: 200, body: { value: [] } },
  };
  const card = (out: Out) => out.findings!.find((f) => f.evidence.id === 'I26')!;

  it('lists all 51 sites and keeps their addresses out of the snapshot', async () => {
    const { lists, ...snapshot } = await sharepoint(graph({ "'Unified'": groups(51), ...routes }).g, TID);
    expect(card(snapshot).kpis[0]).toMatchObject({ value: '51', listKey: 'sites-ownerless' });
    const list = lists?.find((l) => l.source === 'ownerless-sites');
    expect(list).toMatchObject({ totals: { all: 51 } });
    expect(list?.items).toHaveLength(51);
    expect(list?.items[0]).toMatchObject({ cells: ['Group 1'], link: 'https://contoso.sharepoint.com/sites/G1' });
    expect(JSON.stringify(snapshot)).not.toContain('sites/G');
  });

  it('leaves teams to the Teams page', async () => {
    const out = await sharepoint(graph({ "'Unified'": groups(3, { resourceProvisioningOptions: ['Team'] }), ...routes }).g, TID);
    expect(card(out)).toMatchObject({ kpis: [{ value: '0', status: 'ok' }], evidence: { coverage: expect.stringContaining('3 teams') } });
  });

  it('finds a human owner behind app owners, also on a later page', async () => {
    const app = { id: 'app', '@odata.type': '#microsoft.graph.servicePrincipal' };
    const person = { id: 'person', '@odata.type': '#microsoft.graph.user' };
    const run = async (value: object[], more: object = {}, rest?: object[]) => {
      const { g, calls } = graph({
        '/teams?': [{ id: uid(1), displayName: 'Team 1' }],
        '/owners': { status: 200, body: { value, ...more } },
      });
      const base = g.list;
      g.list = (async (path: string) => (path.includes('/owners') ? rest ?? denied() : base(path))) as typeof g.list;
      const card = kpiOf(await teams(g, TID), 'Teams without an owner');
      expect(calls.filter((c) => c.includes('/owners'))).toEqual([`/groups/${uid(1)}/owners?$select=id,accountEnabled,userType`]);
      return card;
    };
    const next = { '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next' };
    expect(await run([app, person])).toMatchObject({ value: '0', status: 'ok' });
    expect(await run([app], next, [app, person])).toMatchObject({ value: '0', status: 'ok' });
    expect(await run([app], next, [app, app])).toMatchObject({ value: '1', status: 'wn' });
    expect(await run([app], next)).toMatchObject({ value: 'n/a', statusText: 'No data' });
    expect(await run([app])).toMatchObject({ value: '1', status: 'wn' });
  });

  it('does not show zero ownerless teams when some could not be checked', async () => {
    const run = (failed: boolean) => teams(graph({
      '/teams?': [1, 2].map((n) => ({ id: uid(n), displayName: `Team ${n}` })),
      '/owners': (p: string) => (failed && p.includes(uid(2)) ? { status: 429, body: {} } : { status: 200, body: { value: [{ id: 'o' }] } }),
    }).g, TID);
    expect(kpiOf(await run(true), 'Teams without an owner')).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    expect(kpiOf(await run(false), 'Teams without an owner')).toMatchObject({ value: '0', status: 'ok' });
  });
});

describe('Intune', () => {
  it.each([[0, 'cr'], [7, 'cr'], [7.01, 'wn'], [30, 'wn'], [30.01, 'ok']] as const)(
    'rates an Apple certificate with %d days left the same on the card and in the check', async (days, status) => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-22T12:00:00Z') });
      const { g } = graph({ applePush: { expirationDateTime: iso(days) } });
      const out = await intune(g, TID);
      expect(out.kpis.find((k) => k.label.startsWith('Apple push certificate'))?.status).toBe(status);
      expect((await deviceChecks.find((c) => c.id === 'applePushCertificate')!.run(g, Date.now())).status).toBe(status);
    },
  );

  it('uses one device read and one population for the card, list and check', async () => {
    const device = (n: number, complianceState: string, days = 0) => ({ id: uid(n), deviceName: `PC ${n}`, operatingSystem: n % 2 ? 'Windows' : 'iOS', osVersion: '1', complianceState, lastSyncDateTime: iso(-days) });
    const { g, calls } = graph({
      managedDevices: [device(1, 'noncompliant', 10), device(2, 'noncompliant'), device(2, 'noncompliant'), device(3, 'compliant'), device(4, 'inGracePeriod'), device(5, 'error')],
    });
    const shared = collectionGraph(g);
    const out = await intune(shared, TID);
    expect(kpiOf(out, 'Non-compliant devices')).toMatchObject({ value: '2', hint: expect.stringContaining('Of 3 devices') });
    expect(source(out, 'devices')).toMatchObject({ totals: { all: 2, platform: 2 }, notes: [] });
    expect(out.kpis.some((k) => k.label.startsWith('Platforms'))).toBe(false);
    const check = await deviceChecks.find((c) => c.id === 'deviceHealth')!.run(shared, Date.now());
    expect(check.detail).toMatch(/^2\/3 devices.*1 in conflict or error and 1 in a grace period/);
    expect(calls.filter((c) => c.includes('managedDevices'))).toHaveLength(1);
  });

  it('shows no healthy zero when only the count can be read', async () => {
    const card = async (count: number) => kpiOf(await intune(graph({ "$filter=complianceState eq 'noncompliant'": count }).g, TID), 'Non-compliant devices');
    expect(await card(0)).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Incomplete' });
    expect(await card(3)).toMatchObject({ value: '3', status: 'wn' });
  });

  it('accepts a bounded platform filter', () => {
    expect(listInput.safeParse({ platform: 'iOS' }).success).toBe(true);
    for (const platform of ['', 'x'.repeat(257), 1, null]) expect(listInput.safeParse({ platform }).success).toBe(false);
  });
});

describe('One warning per problem', () => {
  const check = (id: string, more: Partial<PostureFinding> = {}): PostureFinding =>
    ({ id, title: id, permissions: [], refs: [], status: 'cr', state: 'ready', detail: '', coverage: '', action: '', ...more });
  const kpi = (label: string, status: Kpi['status'], value = '1'): Kpi => ({ label, value, status, statusText: '', hint: '' });
  const entraWith = (...kpis: Kpi[]) => ({ service: 'entra' as const, kpis });

  it('hides a check only while its KPI warns at least as strongly', () => {
    const risky = check('riskyUsers');
    expect(coveredByKpi(risky, entraWith(kpi('High-risk users', 'cr')))).toBe(true);
    expect(coveredByKpi(risky, entraWith(kpi('High-risk users', 'wn')))).toBe(false);
    expect(coveredByKpi(risky, entraWith(kpi('High-risk users', 'in', 'n/a')))).toBe(false);
    expect(coveredByKpi(check('riskyUsers', { beyondKpi: true }), entraWith(kpi('High-risk users', 'cr')))).toBe(false);
    expect(coveredByKpi(check('constructor'), entraWith(kpi('High-risk users', 'cr')))).toBe(false);
    expect(coveredByKpi(risky, { service: 'intune', kpis: [kpi('High-risk users', 'cr')] })).toBe(false);
  });

  it('separates expired credentials from expiring ones', async () => {
    const credentials = [-1, 0.5, 30, 31].map((days) => ({ endDateTime: iso(days) }));
    const out = await entra(graph({ '/applications?': [{ id: uid(1), displayName: 'App', passwordCredentials: credentials, keyCredentials: [] }] }).g, TID);
    expect(kpiOf(out, 'Expired app credentials')).toMatchObject({ value: '1', status: 'cr', listKey: 'credentials-expired' });
    expect(kpiOf(out, 'App credentials expiring in 30 days')).toMatchObject({ value: '2', status: 'in' });
    expect(source(out, 'credentials')?.totals).toEqual({ expired: 1, expiring: 2 });
  });

  it('warns about a full mailbox when no forecast is possible', async () => {
    const today = iso(0).slice(0, 10);
    const row = { reportRefreshDate: today, lastActivityDate: today, isDeleted: false, storageUsedInBytes: 50 * GB, prohibitSendReceiveQuotaInBytes: 50 * GB };
    const label = 'Mailboxes at 90% of quota or more';
    const concealed = await exchange(graph({ getMailboxUsageDetail: [{ ...row, userPrincipalName: 'd41d8cd98f00b204e9800998ecf8427e' }] }).g, TID);
    expect(kpiOf(concealed, label)).toMatchObject({ value: '1', status: 'wn' });
  });

  it('leaves the mailbox warning to the limit card only for mailboxes that it could judge', async () => {
    const today = iso(0).slice(0, 10);
    const midnight = Date.parse(today);
    const mailbox = (name: string, used: number, send: number | null, warning: number | null) => ({
      reportRefreshDate: today, lastActivityDate: today, isDeleted: false, userPrincipalName: `${name}@contoso.com`, storageUsedInBytes: used * GB,
      prohibitSendReceiveQuotaInBytes: 50 * GB, prohibitSendQuotaInBytes: send && send * GB, issueWarningQuotaInBytes: warning && warning * GB,
    });
    type Mailbox = ReturnType<typeof mailbox>;
    const run = async (rows: Mailbox[], days = 13, receive = true) => {
      points.clear();
      const data = Object.fromEntries(rows.map((r) => [`${TID}:mailbox:${r.userPrincipalName}:`,
        { used: r.storageUsedInBytes, limit: r.prohibitSendQuotaInBytes, warning: r.issueWarningQuotaInBytes, ...(receive ? { receive: r.prohibitSendReceiveQuotaInBytes } : {}) }]));
      await savePoints(TID, 'capacity:exchange', Array.from({ length: days }, (_, i) => ({ at: midnight - (i + 1) * DAY, data })));
      const out = await exchange(graph({ getMailboxUsageDetail: rows }).g, TID);
      return [out.findings![0].evidence.state, out.findings![0].kpis[0].value, kpiOf(out, 'Mailboxes at 90% of quota or more')] as const;
    };
    const full = mailbox('a', 50, 49, 48);
    expect(await run([full])).toMatchObject(['ready', '1', { value: '1', status: 'in' }]);
    // A reached limit needs no history.
    expect(await run([full], 0)).toMatchObject(['warming', '1', { value: '1', status: 'in' }]);
    // Without a send quota, the receive quota still counts.
    expect(await run([full, mailbox('b', 50, null, null)])).toMatchObject(['incomplete', '2', { value: '2', status: 'in' }]);
    // A steady mailbox at 90% was judged, unless its receive limit has too little history.
    const steady = mailbox('c', 45, 49.5, 49);
    expect(await run([full, steady])).toMatchObject(['ready', '1', { value: '2', status: 'in' }]);
    expect(await run([full, steady], 13, false)).toMatchObject(['ready', '1', { value: '2', status: 'wn' }]);
  });
});

describe('Stale snapshots', () => {
  it('allows "All clear" only when every service was read recently and in full', () => {
    const healthy = (service: ServiceSnapshot['service'], more: Partial<ServiceSnapshot> = {}): ServiceSnapshot => ({
      service, collectedAt: new Date().toISOString(), tables: [], kpis: [{ label: 'A', value: '0', status: 'ok', statusText: '', hint: '' }], ...more,
    });
    const state = (...services: ServiceSnapshot[]) => findingsCoverage(services.map((s) => (s.collectedAt ? present(s, TID) : s)));
    const fresh = healthy('teams');
    expect(state(fresh, healthy('intune'))).toBe('clear');
    expect(state(fresh, healthy('intune', { pending: true }))).toBe('clear');
    expect(state(healthy('teams', { collectedAt: '2026-01-01T00:00:00Z' }), healthy('intune', { collectedAt: '2026-01-01T00:00:00Z' }))).toBe('unknown');
    expect(state(fresh, healthy('intune', { collectedAt: '2026-01-01T00:00:00Z' }))).toBe('unknown');
    expect(state(fresh, healthy('intune', { error: 'failed', kpis: [] }))).toBe('unknown');
    expect(state(fresh, healthy('intune', { collectedAt: '', kpis: [], pending: true }))).toBe('unknown');
    expect(state()).toBe('unknown');
    expect(state(fresh, healthy('intune', { kpis: [{ label: 'A', value: 'n/a', status: 'in', statusText: '', hint: '' }] }))).toBe('partial');
  });

  it('replaces old values with n/a and a reason', () => {
    const snapshot: ServiceSnapshot = {
      service: 'teams', collectedAt: '2026-01-01T00:00:00Z', tables: [],
      kpis: [{ label: 'Active teams', value: '0', status: 'ok', statusText: 'Healthy', hint: '', overview: true, listKey: 'teams-active-90', activityCounts: { 30: 0, 90: 0, 180: 0 } }],
    };
    const [kpi] = present(snapshot, TID).kpis;
    expect(kpi).toEqual({ label: 'Active teams', value: 'n/a', status: 'in', statusText: 'Out of date', hint: expect.stringContaining('Refresh'), overview: true });
    expect(present({ ...snapshot, collectedAt: new Date().toISOString() }, TID).kpis[0].value).toBe('0');
  });
});
