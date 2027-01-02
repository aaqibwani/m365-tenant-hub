import { DETAIL_LISTS, DETAIL_SOURCES, KPI_ACTIONS, serviceStatus, type DetailListKey, type Kpi } from '@hub/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const points = vi.hoisted(() => new Map<string, Map<number, unknown>>());
const broken = vi.hoisted(() => ({ history: false }));
vi.mock('../src/insights/history', () => ({
  deviceKey: (tid: string, id: string) => `${tid}:${id.trim().toLowerCase()}`,
  savePoints: vi.fn(async (tid: string, kind: string, rows: { at: number; data: unknown }[]) => {
    if (broken.history) throw new Error('database down');
    const series = points.get(`${tid}/${kind}`) ?? new Map<number, unknown>();
    for (const { at, data } of rows) series.set(at, structuredClone(data));
    points.set(`${tid}/${kind}`, series);
  }),
  readPoints: vi.fn(async (tid: string, kind: string, since: number, before: number) => {
    if (broken.history) throw new Error('database down');
    return [...(points.get(`${tid}/${kind}`) ?? [])].filter(([at]) => at >= since && at < before)
      .sort(([a], [b]) => a - b).map(([at, data]) => ({ at, data }));
  }),
}));

import { credentialCoverage } from '../src/collectors/credentials';
import { INBOX_COUNT_QUERY, INBOX_LIST_QUERY } from '../src/collectors/inbox';
import type { Collector } from '../src/collectors/kit';
import { teams } from '../src/collectors/teams';
import { defender, entra, intune, licensing } from '../src/collectors/tenant';
import { sharepoint } from '../src/collectors/usage';
import { LIST_RULES } from '../src/details/core';
import type { Graph } from '../src/graph';
import { calibrateAll, enableWarnings } from './calibrationState';

const TID = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const uid = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const range = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
const fail = (status: number) => () => { throw new Error(`Graph ${status}`); };

type Out = Awaited<ReturnType<Collector>>;
type Routes = Record<string, unknown>;

/** The first route found in the path answers. Anything else is denied. */
function graph(routes: Routes) {
  const calls: string[] = [];
  const answer = async (path: string): Promise<any> => {
    calls.push(path);
    const key = Object.keys(routes).find((k) => path.includes(k));
    if (!key) throw new Error('Graph 403');
    const route = routes[key];
    return typeof route === 'function' ? route(path) : route;
  };
  const g = {
    get: answer, list: answer, report: answer, count: answer, hunt: answer,
    sample: async (path: string, max: number) => {
      const rows = await answer(path);
      return { rows: rows.slice(0, max), truncated: rows.length > max };
    },
    batch: async (paths: string[]) => Promise.all(paths.map(answer)),
  } as unknown as Graph;
  return { g, calls };
}

const kpiOf = (out: Out, label: string) =>
  [...out.kpis, ...(out.findings ?? []).flatMap((f) => f.kpis)].find((k) => k.label === label)!;
function itemsOf(out: Out, card: Kpi) {
  const { source, tag } = DETAIL_LISTS[card.listKey as DetailListKey];
  const list = out.lists!.find((l) => l.source === source)!;
  expect(list.totals[tag]).toBe(list.items.length);
  expect(list.items).toHaveLength(Number.parseInt(card.value, 10));
  for (const item of list.items) expect(item.cells).toHaveLength(DETAIL_SOURCES[source].columns.length - 1);
  return list.items;
}
const titles = (out: Out, card: Kpi) => itemsOf(out, card).map((i) => i.title).sort();

// The rules are tested with their warnings enabled. Tests of the calibration call calibrateAll.
beforeEach(() => {
  enableWarnings();
  points.clear();
  broken.history = false;
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => { vi.useRealTimers(); });

describe('License assignment failures', () => {
  const LABEL = 'License assignment failures';
  const SKU = uid(900);
  const state = (more: object = {}) => ({ skuId: SKU, state: 'Error', error: 'CountViolation', lastUpdatedDateTime: ago(HOUR), ...more });
  const person = (n: number, ...states: unknown[]) =>
    ({ id: uid(n), displayName: `User ${n}`, userPrincipalName: `user${n}@contoso.com`, licenseAssignmentStates: states });
  const read = async (users: unknown) => {
    const out = await licensing(graph({
      '/subscribedSkus': [{ skuId: SKU, skuPartNumber: 'SPE_E5', consumedUnits: 1, prepaidUnits: { enabled: 100 } }], '/users?': users,
    }).g, TID);
    return { out, card: kpiOf(out, LABEL) };
  };

  it('warns from five users with the same product and error', async () => {
    const four = await read(range(4, (i) => person(i, state())));
    expect(four.card).toMatchObject({ value: '4', status: 'in' });
    const five = await read(range(5, (i) => person(i, state({ state: i % 2 ? 'Error' : 'ActiveWithError' }))));
    expect(five.card).toMatchObject({ value: '5', status: 'wn', action: KPI_ACTIONS.licenseErrors });
    expect(itemsOf(five.out, five.card)[0].cells).toEqual(['SPE_E5', 'Not enough seats', '2026-12-22']);
    expect(JSON.stringify(five.out.kpis)).not.toContain('User 1');
    const mixed = await read(range(6, (i) => person(i, state({ error: i % 2 ? 'CountViolation' : 'UniquenessViolation' }))));
    expect(mixed.card).toMatchObject({ value: '6', status: 'in' });
    calibrateAll();
    const held = await read(range(5, (i) => person(i, state())));
    expect(held.card).toMatchObject({ value: '5', status: 'in', statusText: 'Calibrating', calibrating: { status: 'wn', statusText: 'Fix' } });
    expect(itemsOf(held.out, held.card)).toHaveLength(5);
    expect((await read(fail(403))).card).toMatchObject({ value: 'n/a', statusText: 'No access' });
  });

  it('counts a failure only after 60 minutes, and once per user, product and error', async () => {
    const early = await read(range(5, (i) => person(i, state({ lastUpdatedDateTime: ago(HOUR - 1) }))));
    expect(early.card).toMatchObject({ value: '0', status: 'in', statusText: '5 recent' });
    const twice = await read([person(1, state(), state({ assignedByGroup: uid(5), lastUpdatedDateTime: ago(MINUTE) }))]);
    expect(twice.card).toMatchObject({ value: '1', status: 'in' });
  });

  it('is healthy only when every assignment state was read', async () => {
    expect((await read([person(1, state({ state: 'Active', error: 'None' })), person(2)])).card).toMatchObject({ value: '0', status: 'ok' });
    for (const users of [[], [{ id: uid(1) }], [person(1, state({ lastUpdatedDateTime: null }))], fail(503), fail(403)]) {
      expect((await read(users)).card).toMatchObject({ value: 'n/a', status: 'in' });
    }
    expect((await read(fail(403))).card.statusText).toBe('No access');
    expect((await read([...range(5, (i) => person(i, state())), { id: uid(9) }])).card).toMatchObject({ value: '5+', status: 'wn' });
  });
});

describe('Apps approaching credential expiry', () => {
  const LABEL = 'Apps approaching credential expiry';
  const cred = (left: number, start = -100, more: object = {}) =>
    ({ startDateTime: ago(-start * DAY), endDateTime: ago(-left * DAY), ...more });
  const app = (n: number, secrets: unknown[], keys: unknown[] = []) =>
    ({ id: uid(n), displayName: `App ${n}`, passwordCredentials: secrets, keyCredentials: keys });
  const read = async (apps: unknown) => {
    const out = await entra(graph({ '/applications?': apps }).g, TID);
    return { out, card: kpiOf(out, LABEL) };
  };

  it.each([[30, 'wn', '1'], [30.01, 'ok', '0'], [7, 'cr', '1'], [7.01, 'wn', '1']] as const)('%s days left gives %s', async (left, status, value) => {
    const { out, card } = await read([app(1, [cred(left)])]);
    expect(card).toMatchObject({ status, value });
    if (value === '1') {
      expect(card.action).toBe(KPI_ACTIONS.appExpiry);
      expect(titles(out, card)).toEqual(['App 1']);
    }
  });

  it('looks at the last valid credential only', async () => {
    const { out, card } = await read([
      app(1, [cred(5)], [cred(200)]), // A newer certificate is already valid.
      app(2, [cred(5), cred(200, 10)]), // The next secret starts after a gap.
      app(3, [cred(5), cred(200, 4)]), // The next secret starts in time.
      app(4, [cred(-3)]), // Already expired, which has its own card.
      app(5, []),
      app(6, [cred(5)], [cred(200, -10, { usage: 'Encrypt' })]),
    ]);
    expect(card).toMatchObject({ value: '2', status: 'cr' });
    expect(titles(out, card)).toEqual(['App 2', 'App 6']);
    expect(kpiOf(out, 'App credentials expiring in 30 days').status).toBe('in');
  });

  it('does not guess when a date is unreadable', async () => {
    const bad = { endDateTime: 'soon' };
    expect((await read([app(1, [bad])])).card).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    expect((await read([app(1, [bad, cred(90)])])).card).toMatchObject({ value: '0', status: 'ok' });
    expect((await read([app(1, [bad, cred(5)]), app(2, [cred(20)])])).card).toMatchObject({ value: '1+', status: 'wn' });
    expect(credentialCoverage({}, NOW)).toMatchObject({ unknown: true });
    expect((await read(fail(403))).card).toMatchObject({ value: 'n/a', statusText: 'No access' });
    expect((await read(fail(503))).card).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
  });
});

describe('App credentials expiring in 30 days, when a date is unreadable', () => {
  const OLD = 'App credentials expiring in 30 days';
  const bad = { endDateTime: '2027-99-99' };
  const cred = (left: number, more: object = {}) => ({ startDateTime: ago(100 * DAY), endDateTime: ago(-left * DAY), ...more });
  const read = async (...secrets: unknown[][]) => {
    const out = await entra(graph({
      '/applications?': secrets.map((passwordCredentials, i) => ({ id: uid(i + 1), displayName: `App ${i + 1}`, passwordCredentials, keyCredentials: [] })),
    }).g, TID);
    return { old: kpiOf(out, OLD), card: kpiOf(out, 'Apps approaching credential expiry') };
  };

  it('warns about the known one, without calling it the last', async () => {
    const { old, card } = await read([cred(10), bad]);
    expect(card).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Incomplete' });
    expect(old).toMatchObject({ value: '1', status: 'wn', statusText: 'Review', listKey: 'credentials-expiring' });
    expect(old.hint).toContain('1 app has a credential that expires soon and another with an unreadable date');
    expect(old.hint).not.toMatch(/last/i);
  });

  it('also warns when another app is confirmed', async () => {
    const { old, card } = await read([cred(10), bad], [cred(20)]);
    expect(card).toMatchObject({ value: '1+', status: 'wn' });
    expect(old).toMatchObject({ value: '2', status: 'wn' });
  });

  it('stays informational when the app is known to have a newer one, or nothing is unreadable', async () => {
    expect((await read([cred(10), cred(200), bad])).old).toMatchObject({ value: '1', status: 'in' });
    expect((await read([cred(10)])).old).toMatchObject({ value: '1', status: 'in' });
    expect((await read([bad])).old).toMatchObject({ value: '0', status: 'ok' });
    expect((await read([cred(40), bad])).old).toMatchObject({ value: '0', status: 'ok' });
  });

  it('warns when only the start date is unreadable', async () => {
    expect((await read([cred(10, { startDateTime: 'soon' })])).old).toMatchObject({ value: '1', status: 'wn' });
  });
});

const member = (more: object = {}) => ({ '@odata.type': '#microsoft.graph.user', id: uid(700), accountEnabled: true, userType: 'Member', ...more });
const guest = member({ userType: 'Guest' });
const ok = (value: unknown[]) => ({ status: 200, body: { value } });
const day = (age: number) => ago(age * DAY).slice(0, 10);

/** One workspace, as a team or as a group site without a team. */
interface Space { owners?: unknown; members?: unknown; teamsAge?: number | null; siteAge?: number | null; changed?: number; site?: number; visibility?: string }
const scopes = {
  teams: {
    collect: teams, ownership: 'teams-weak-ownership', dormant: 'teams-dormant-guests', old: 'Teams without an owner',
    routes: (s: Space): Routes => ({
      getTeamsTeamActivityDetail: () => [{ teamId: uid(1), teamName: 'Team 1', teamType: 'Private', reportRefreshDate: day(1), lastActivityDate: s.teamsAge === null ? null : day(s.teamsAge ?? 1) }],
      '/teams?': [{ id: uid(1), displayName: 'Team 1' }],
      '/groups?': [{ id: uid(1), displayName: 'Team 1', visibility: s.visibility ?? 'Private' }],
    }),
  },
  sites: {
    collect: sharepoint, ownership: 'sites-weak-ownership', dormant: 'sites-dormant-guests', old: 'Group sites without an owner',
    routes: (s: Space): Routes => ({
      '/groups?': [{ id: uid(1), displayName: 'Group 1', groupTypes: ['Unified'], onPremisesSyncEnabled: null, visibility: s.visibility ?? 'Private' }],
    }),
  },
} as const;

const SITE = `contoso.sharepoint.com,${uid(801)},${uid(802)}`;
function collect(scope: keyof typeof scopes, s: Space, more: Routes = {}) {
  const { g, calls } = graph({
    ...scopes[scope].routes(s),
    getSharePointSiteUsageDetail: () => (s.siteAge === undefined ? [{ siteId: uid(999), reportRefreshDate: day(1), isDeleted: false, lastActivityDate: day(1) }]
      : [{ siteId: uid(801), siteUrl: '', isDeleted: false, reportRefreshDate: day(1), lastActivityDate: s.siteAge === null ? null : day(s.siteAge) }]),
    '/sites/root': () => (s.site ? { status: s.site, body: {} }
      : { status: 200, body: { id: SITE, webUrl: 'https://contoso.sharepoint.com/sites/one', lastModifiedDateTime: ago((s.changed ?? 200) * DAY) } }),
    '/owners': () => s.owners ?? ok([member(), member()]),
    '/members': () => s.members ?? ok([member(), guest]),
    ...more,
  });
  return scopes[scope].collect(g, TID).then((out) => ({ out, calls }));
}
const at = (ms: number) => vi.setSystemTime(NOW + ms);

describe.each(['teams', 'sites'] as const)('Workspaces without resilient ownership (%s)', (scope) => {
  const LABEL = 'Workspaces without resilient ownership';
  const { old, ownership } = scopes[scope];
  const run = async (owners: unknown) => {
    const { out } = await collect(scope, { owners });
    return { out, card: kpiOf(out, LABEL) };
  };

  it('warns about no owner after two checks a day apart, and then owns the warning', async () => {
    const first = await run(ok([]));
    expect(first.card).toMatchObject({ value: 'n/a', statusText: 'Building history' });
    expect(kpiOf(first.out, old)).toMatchObject({ value: '1', status: 'wn' });
    at(DAY - 1);
    expect((await run(ok([]))).card.value).toBe('n/a');
    at(DAY);
    const second = await run(ok([]));
    expect(second.card).toMatchObject({ value: '1', status: 'wn', listKey: ownership, action: KPI_ACTIONS.ownership });
    expect(itemsOf(second.out, second.card)[0].cells[0]).toBe('None');
    expect(kpiOf(second.out, old)).toMatchObject({ value: '1', status: 'in' });
    expect(JSON.stringify([...points.values()].map((p) => [...p.values()]))).not.toMatch(/Team 1|Group 1/);
  });

  it('leaves the warning to the older card during calibration', async () => {
    calibrateAll();
    await run(ok([]));
    at(DAY);
    const { out, card } = await run(ok([]));
    expect(card).toMatchObject({ value: '1', status: 'in', statusText: 'Calibrating', calibrating: { status: 'wn', statusText: '1 no owner' }, listKey: ownership });
    expect(itemsOf(out, card)).toHaveLength(1);
    expect(kpiOf(out, old)).toMatchObject({ value: '1', status: 'wn', statusText: 'Review' });
    if (scope === 'sites') expect(out.findings!.find((f) => f.evidence.id === 'I26')!.evidence.status).toBe('wn');
    const page = { kpis: [...out.kpis, ...(out.findings ?? []).flatMap((f) => f.kpis)] };
    expect(serviceStatus(page)).toBe('wn');
  });

  it('warns about a single owner only after seven days of daily checks', async () => {
    for (let d = 0; d < 7; d++) {
      at(d * DAY);
      expect((await run(ok([member()]))).card.value).toBe('n/a');
    }
    at(7 * DAY);
    const { out, card } = await run(ok([member()]));
    expect(card).toMatchObject({ value: '1', status: 'wn', statusText: 'Single owner' });
    expect(itemsOf(out, card)[0].cells[0]).toBe('One');
  });

  it('starts again after a second owner or a gap of more than three days', async () => {
    await run(ok([]));
    at(DAY);
    expect((await run(ok([member(), member()]))).card).toMatchObject({ value: '0', status: 'ok' });
    at(2 * DAY);
    expect((await run(ok([]))).card.value).toBe('n/a');
    at(7 * DAY);
    expect((await run(ok([]))).card).toMatchObject({ value: 'n/a', statusText: 'Building history' });
  });

  it('keeps the start through a short read failure, but not through a long one', async () => {
    const unreadable = { status: 503, body: {} };
    await run(ok([]));
    for (const d of [1, 2]) {
      at(d * DAY);
      expect((await run(unreadable)).card).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    }
    at(3 * DAY);
    expect((await run(ok([]))).card).toMatchObject({ value: '1', status: 'wn' });
    // Daily saves must not keep an unreadable condition alive.
    for (const d of [4, 5, 6, 7]) {
      at(d * DAY);
      await run(unreadable);
    }
    at(8 * DAY);
    expect((await run(ok([]))).card).toMatchObject({ value: '0', status: 'in', statusText: '1 pending' });
    at(9 * DAY);
    expect((await run(ok([]))).card).toMatchObject({ value: '1', status: 'wn' });
  });

  it('ends the period without an owner when one owner is readable', async () => {
    await run(ok([]));
    at(DAY);
    await run(ok([member(), { '@odata.type': '#microsoft.graph.user', id: uid(4) }]));
    at(2 * DAY);
    expect((await run(ok([]))).card).toMatchObject({ value: 'n/a', statusText: 'Building history' });
  });

  it('does not count guests, disabled accounts or apps as owners', async () => {
    const owners = ok([guest, member({ accountEnabled: false }), { '@odata.type': '#microsoft.graph.servicePrincipal', id: uid(3) }]);
    await run(owners);
    at(DAY);
    const { out, card } = await run(owners);
    expect(card).toMatchObject({ value: '1', statusText: '1 no owner' });
    // The older card counts any user, so it has nothing to report here.
    expect(kpiOf(out, old)).toMatchObject({ value: '0' });
  });

  it('shows n/a for unreadable owners and a failed history, but not for a healthy workspace', async () => {
    const nameless = { '@odata.type': '#microsoft.graph.user', id: uid(4) };
    for (const owners of [{ status: 403, body: {} }, { status: 429, body: {} }, ok([nameless, member()])]) {
      expect((await run(owners)).card).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    }
    expect((await run(ok([nameless, member(), member()]))).card).toMatchObject({ value: '0', status: 'ok' });
    broken.history = true;
    expect((await run(ok([]))).card).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    expect((await run(ok([member(), member()]))).card).toMatchObject({ value: '0', status: 'ok' });
  });
});

describe.each(['teams', 'sites'] as const)('Dormant workspaces with guests (%s)', (scope) => {
  const LABEL = 'Dormant workspaces with guests';
  const run = async (s: Space, more?: Routes) => {
    const { out, calls } = await collect(scope, { teamsAge: 120, siteAge: 120, ...s }, more);
    return { out, calls, card: kpiOf(out, LABEL) };
  };

  it('needs two checks a week apart', async () => {
    expect((await run({})).card).toMatchObject({ value: 'n/a', statusText: 'Building history' });
    at(7 * DAY - 1);
    expect((await run({})).card.value).toBe('n/a');
    at(7 * DAY);
    const { out, card } = await run({});
    expect(card).toMatchObject({ value: '1', status: 'wn', listKey: scopes[scope].dormant, action: KPI_ACTIONS.dormant });
    expect(itemsOf(out, card)[0].cells[1]).toBe('1');
  });

  it('turns critical at 180 days', async () => {
    const quiet = { teamsAge: 181, siteAge: 181, changed: 300 };
    await run(quiet);
    at(7 * DAY);
    expect((await run({ ...quiet, teamsAge: 178, siteAge: 178 })).card.status).toBe('wn');
    expect((await run(quiet)).card).toMatchObject({ status: 'cr', statusText: '1 over 180 days' });
    calibrateAll();
    expect((await run(quiet)).card).toMatchObject({ value: '1', status: 'in', statusText: 'Calibrating', calibrating: { status: 'cr', statusText: '1 over 180 days' } });
    enableWarnings();
    // 180 days before now, but only 179 before the report date.
    expect((await run({ ...quiet, teamsAge: 180, siteAge: 180 })).card.status).toBe('wn');
  });

  it('treats a malformed or later site date as unknown, and a blank one as no activity', async () => {
    const report = (lastActivityDate: unknown) => ({ getSharePointSiteUsageDetail: [{ siteId: uid(801), siteUrl: '', isDeleted: false, reportRefreshDate: day(1), lastActivityDate }] });
    for (const date of ['soon', '2026-13-45', day(0), undefined]) {
      expect((await run({}, report(date))).card).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    }
    expect((await run({}, report(null))).card).toMatchObject({ value: 'n/a', statusText: 'Building history' });
  });

  it('is healthy when one source is active or there are no guests', async () => {
    const active: Space[] = [{ siteAge: 20 }, { changed: 20 }, { siteAge: undefined, changed: 20 }, { members: ok([member()]) }];
    for (const s of scope === 'teams' ? [...active, { teamsAge: 20 }] : active) {
      expect((await run(s)).card).toMatchObject({ value: '0', status: 'ok' });
    }
    // Activity rules the workspace out before its members are read.
    expect((await run({ siteAge: 20 })).calls.some((c) => c.includes('/members'))).toBe(false);
  });

  it('shows n/a when activity or guests are unknown', async () => {
    const unknown: Space[] = [{ siteAge: undefined }, { members: { status: 403, body: {} } }, { members: ok([{ '@odata.type': '#microsoft.graph.user', id: uid(5) }]) }];
    for (const s of unknown) expect((await run(s)).card).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    const hidden = await run({ visibility: 'HiddenMembership', members: ok([]) });
    expect(hidden.card).toMatchObject({ value: 'n/a', hint: expect.stringContaining('Member.Read.Hidden') });
    expect((await run({}, { getSharePointSiteUsageDetail: fail(403) })).card).toMatchObject({ value: 'n/a', statusText: 'No access' });
    const stale = [{ siteId: uid(801), isDeleted: false, reportRefreshDate: day(9), lastActivityDate: day(120) }];
    expect((await run({}, { getSharePointSiteUsageDetail: stale })).card.value).toBe('n/a');
  });
});

describe('Dormant workspaces, sources per page', () => {
  const LABEL = 'Dormant workspaces with guests';
  it('needs the Teams report, and accepts a team without a site', async () => {
    expect(kpiOf((await collect('teams', { teamsAge: 120 }, { getTeamsTeamActivityDetail: fail(403) })).out, LABEL).value).toBe('n/a');
    await collect('teams', { teamsAge: 120, site: 404 });
    at(7 * DAY);
    expect(kpiOf((await collect('teams', { teamsAge: 120, site: 404 })).out, LABEL)).toMatchObject({ value: '1', status: 'wn' });
    expect(kpiOf((await collect('teams', { teamsAge: null, siteAge: 120 })).out, LABEL)).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
  });

  it('keeps confirmed SharePoint warnings after one failed site read', async () => {
    const OWNERSHIP = 'Workspaces without resilient ownership';
    const s: Space = { siteAge: 120, owners: ok([member()]) };
    for (let d = 0; d < 7; d++) {
      at(d * DAY);
      await collect('sites', s);
    }
    const labels = [OWNERSHIP, LABEL];
    at(7 * DAY);
    const before = (await collect('sites', s)).out;
    for (const label of labels) expect(kpiOf(before, label)).toMatchObject({ value: '1', status: 'wn' });
    at(8 * DAY);
    const failed = (await collect('sites', { ...s, site: 503 })).out;
    for (const label of labels) expect(kpiOf(failed, label)).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    at(9 * DAY);
    const after = (await collect('sites', s)).out;
    for (const label of labels) expect(kpiOf(after, label)).toMatchObject({ value: '1', status: 'wn' });
  });

  it('downloads the SharePoint report once', async () => {
    const { calls } = await collect('sites', { siteAge: 120 });
    expect(calls.filter((c) => c.includes('getSharePointSiteUsageDetail'))).toHaveLength(1);
  });
});

describe('Potential malicious inbox exposure', () => {
  const LABEL = 'Potential malicious inbox exposure';
  const mail = (n: number) => ({ Timestamp: ago(n * HOUR), NetworkMessageId: `m${n}`, SenderFromAddress: 'a@evil.example', RecipientEmailAddress: `user${n}@contoso.com`, Subject: `Mail ${n}`, ThreatTypes: 'Phish', Location: 'Inbox/Folder' });
  const read = async (counts: unknown, rows: unknown = []) => {
    const { g } = graph({ 'summarize Inbound': counts, 'where exposed': rows });
    const out = await defender(g, TID);
    return { out, card: kpiOf(out, LABEL) };
  };

  it('warns from one message and keeps addresses out of the snapshot', async () => {
    const { out, card } = await read([{ Inbound: 900, Exposed: 2 }], [mail(1), mail(2)]);
    expect(card).toMatchObject({ value: '2', status: 'wn', action: KPI_ACTIONS.inbox });
    expect(titles(out, card)).toEqual(['Mail 1', 'Mail 2']);
    expect(JSON.stringify([out.kpis, out.charts, out.tables])).not.toMatch(/evil|user1|Mail 1/);
    expect(LIST_RULES['inbox-threats'].role).toBe('trace');
  });

  it('is healthy only when inbound mail was seen', async () => {
    expect((await read([{ Inbound: '900', Exposed: '0' }])).card).toMatchObject({ value: '0', status: 'ok' });
    for (const [counts, text] of [[[{ Inbound: 0, Exposed: 0 }], 'No data'], [[], 'Incomplete'], [fail(400), 'Incomplete'], [fail(403), 'No access']] as const) {
      expect((await read(counts)).card).toMatchObject({ value: 'n/a', status: 'in', statusText: text, hint: expect.stringContaining('Defender for Office 365') });
    }
  });

  it('keeps the warning when the message list cannot be read', async () => {
    const { card } = await read([{ Inbound: 900, Exposed: 3 }], fail(503));
    expect(card).toMatchObject({ value: '3', status: 'wn' });
    expect(card).not.toHaveProperty('listKey');
  });

  it('applies the same rule to the count and the list', () => {
    for (const query of [INBOX_COUNT_QUERY, INBOX_LIST_QUERY]) {
      for (const part of ['ago(24h)', 'EmailDirection =~ "Inbound"', 'LatestDeliveryLocation', 'startswith "Inbox"', 'has "Malware"', 'phishConf =~ "High"', 'not(OrgLevelPolicy has "Phishing simulation")']) {
        expect(query).toContain(part);
      }
    }
  });
});

describe('Enrollment failure clusters', () => {
  const LABEL = 'Enrollment failure clusters';
  const event = (user: number | null, age: number, more: object = {}) => ({
    eventDateTime: ago(age), operatingSystem: 'iOS', failureCategory: 'authorization', failureReason: 'Not licensed', userId: user === null ? null : uid(user), ...more,
  });
  const recent = (users: number, more?: object) => range(users, (i) => event(i, HOUR, more));
  /** The feed reaches past the baseline, with the given number of users on each earlier day. */
  const past = (perDay: number) => [event(99, 20 * DAY), ...range(14, (d) => range(perDay, (i) => event(i, (d + 1) * DAY + 2 * HOUR))).flat()];
  const people = (path: string) => ({ status: 200, body: { displayName: `Person ${Number(/(\d+)\?/.exec(path)![1])}` } });
  const read = async (events: unknown) => {
    const out = await intune(graph({ troubleshootingEvents: events, '/users/': people }).g, TID);
    return { out, card: kpiOf(out, LABEL) };
  };

  it('needs five users and twice the median', async () => {
    expect((await read([...past(0), ...recent(4)])).card).toMatchObject({ value: '0', status: 'ok' });
    const { out, card } = await read([...past(0), ...recent(5)]);
    expect(card).toMatchObject({ value: '1', status: 'wn', action: KPI_ACTIONS.enrollment });
    const [item] = itemsOf(out, card);
    expect(item).toMatchObject({ title: 'iOS · Authorization', cells: ['5', '0'] });
    expect(item.sections.at(-1)?.values).toHaveLength(5);
    expect(JSON.stringify(out.kpis)).not.toContain('Person');
    calibrateAll();
    expect((await read([...past(0), ...recent(5)])).card).toMatchObject({ value: '1', status: 'in', statusText: 'Calibrating', calibrating: { status: 'wn', statusText: 'Investigate' } });
    enableWarnings();
    points.clear();
    expect((await read([...past(3), ...recent(6)])).card.value).toBe('1');
    points.clear();
    expect((await read([...past(3), ...recent(5)])).card).toMatchObject({ value: '0', status: 'ok' });
  });

  it('counts distinct users per platform and reason within 24 hours', async () => {
    const split = [...recent(3), ...range(3, (i) => event(i + 10, HOUR, { operatingSystem: 'Android' }))];
    const repeated = range(6, () => event(1, HOUR));
    const late = range(5, (i) => event(i, DAY));
    for (const rows of [split, repeated, late]) {
      points.clear();
      expect((await read([...past(0), ...rows])).card.value).toBe('0');
    }
  });

  it('does not show zero when events without a user could form a cluster', async () => {
    const nobody = (n: number, more?: object) => range(n, () => event(null, HOUR, more));
    const zeros = { userId: '00000000-0000-0000-0000-000000000000' };
    for (const rows of [nobody(50), nobody(5, zeros), nobody(5, { userId: '' }), [...recent(3), ...nobody(2)]]) {
      for (const base of [past(0), []]) {
        points.clear();
        const { out, card } = await read([...base, ...rows]);
        expect(card).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Incomplete' });
        expect(card).not.toHaveProperty('listKey');
        expect(out.lists?.some((l) => l.source === 'enrollment-failures')).toBe(false);
      }
    }
    points.clear();
    expect((await read([...past(0), ...nobody(4)])).card).toMatchObject({ value: '0', status: 'ok', hint: expect.stringContaining('4 events without a user') });
    // Five more people would still be below twice the median of three.
    points.clear();
    expect((await read([...past(3), ...nobody(5)])).card).toMatchObject({ value: '0', status: 'ok' });
  });

  it('shows a minimum when another cluster is possible', async () => {
    const other = (n: number) => range(n, () => event(null, HOUR, { operatingSystem: 'Android' }));
    const { out, card } = await read([...past(0), ...recent(5), ...other(5)]);
    expect(card).toMatchObject({ value: '1+', status: 'wn', statusText: 'Incomplete', action: KPI_ACTIONS.enrollment });
    expect(itemsOf(out, card)).toHaveLength(1);
    points.clear();
    expect((await read([...past(0), ...recent(5), ...other(4), event(null, HOUR)])).card).toMatchObject({ value: '1', statusText: 'Investigate' });
  });

  it('builds a baseline before it judges a large group', async () => {
    expect((await read([])).card).toMatchObject({ value: '0', status: 'ok' });
    for (let d = 0; d < 9; d++) {
      at(d * DAY);
      expect((await read(recent(5))).card).toMatchObject({ value: 'n/a', statusText: 'Building history' });
    }
    at(9 * DAY);
    expect((await read(recent(5))).card).toMatchObject({ value: '1', status: 'wn' });
  });

  it('shows n/a for denied, failed and unreadable events', async () => {
    expect((await read(fail(403))).card).toMatchObject({ value: 'n/a', statusText: 'No access' });
    expect((await read(fail(503))).card).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    expect((await read([event(1, HOUR, { eventDateTime: null })])).card).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    broken.history = true;
    expect((await read(recent(5))).card).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
  });
});
