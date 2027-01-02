import { coveredByKpi, DETAIL_LISTS, KPI_ACTIONS, type DetailListKey, type Kpi, type PostureFinding } from '@hub/shared';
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
import { defender, entra, intune } from '../src/collectors/tenant';
import { exchange } from '../src/collectors/usage';
import type { Graph } from '../src/graph';
import { present } from '../src/insights/evidence';
import { savePoints } from '../src/insights/history';
import { checks } from '../src/posture/catalog';

const TID = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-12-22T12:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const uid = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

type Out = Awaited<ReturnType<Collector>>;

/** The first route found in the path answers. Anything else is denied. */
function graph(routes: Record<string, unknown>) {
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

/** Titles on the list that the card opens. The list total has to equal the count on the card. */
function listed(out: Out, card: Kpi): string[] {
  const { source, tag } = DETAIL_LISTS[card.listKey as DetailListKey];
  const list = out.lists!.find((l) => l.source === source)!;
  const items = list.items.filter((i) => i.tags.includes(tag));
  expect(list.totals[tag]).toBe(items.length);
  expect(items).toHaveLength(Number.parseInt(card.value, 10));
  return items.map((i) => i.title).sort();
}

async function checkOf(id: string, g: Graph): Promise<PostureFinding> {
  const check = checks.find((c) => c.id === id)!;
  return { ...check, state: 'ready', ...(await check.run(g, NOW)) } as unknown as PostureFinding;
}

beforeEach(() => {
  points.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => { vi.useRealTimers(); });

describe('Administrators without MFA capability', () => {
  const LABEL = 'Administrators without MFA capability';
  const person = (n: number, isAdmin: boolean, registered: boolean, capable = registered) =>
    ({ id: uid(n), userDisplayName: `User ${n}`, isAdmin, isMfaRegistered: registered, isMfaCapable: capable });
  const read = (rows: unknown) => entra(graph({ userRegistrationDetails: rows }).g, TID);

  it('is critical from one administrator and lists those with an unusable method too', async () => {
    const out = await read([person(1, true, true), person(2, true, true, false), person(3, true, false), person(4, false, false)]);
    const card = kpiOf(out, LABEL);
    expect(card).toMatchObject({ value: '2', status: 'cr', action: KPI_ACTIONS.adminMfa });
    expect(listed(out, card)).toEqual(['User 2', 'User 3']);
    expect(listed(out, kpiOf(out, 'Users without MFA'))).toEqual(['User 3', 'User 4']);
    expect(JSON.stringify(out.kpis)).not.toContain('User 2');
    expect(kpiOf(await read([person(1, true, true), person(3, true, false)]), LABEL)).toMatchObject({ value: '1', status: 'cr' });
  });

  it('is healthy only when the report has administrators and all are capable', async () => {
    const healthy = kpiOf(await read([person(1, true, true), person(2, false, false)]), LABEL);
    expect(healthy).toMatchObject({ value: '0', status: 'ok' });
    expect(healthy).not.toHaveProperty('action');
    for (const rows of [[], [person(2, false, true)], [{ id: uid(1), isAdmin: true }], () => { throw new Error('Graph 503'); }, () => { throw new Error('Graph 403'); }]) {
      const out = await read(rows);
      expect(kpiOf(out, LABEL)).toMatchObject({ value: 'n/a', status: 'in' });
      expect(out.lists?.find((l) => l.source === 'users-without-mfa')?.totals ?? {}).not.toHaveProperty('admins');
    }
  });

  it('warns once for the same administrators', async () => {
    const { g } = graph({ userRegistrationDetails: [person(1, true, false), person(2, false, true, false)] });
    const out = await entra(g, TID);
    expect(kpiOf(out, 'Users without MFA')).toMatchObject({ value: '1', status: 'in' });
    expect(coveredByKpi(await checkOf('mfaReadiness', g), { service: 'entra', kpis: out.kpis })).toBe(true);
    // Without an affected administrator, the check is the only place for an unusable method.
    const other = graph({ userRegistrationDetails: [person(1, true, true), person(2, false, true, false)] }).g;
    expect(await checkOf('mfaReadiness', other)).toMatchObject({ beyondKpi: true });
  });
});

const queues = [
  { name: 'incidents', label: 'Unassigned high-severity incidents', all: 'High-severity incidents', route: '/security/incidents', collect: defender, service: 'defender', check: 'defenderIncidents', warn: 30 * MINUTE, critical: 4 * HOUR, status: 'active', action: KPI_ACTIONS.incidents },
  { name: 'DLP alerts', label: 'Unassigned high-severity DLP alerts', all: 'Open DLP alerts', route: '/security/alerts_v2', collect: purview, service: 'purview', check: 'dlpAlerts', warn: 4 * HOUR, critical: 24 * HOUR, status: 'new', action: KPI_ACTIONS.dlp },
] as const;

describe.each(queues)('Unassigned high-severity $name', ({ label, all, route, collect, service, check, warn, critical, status, action }) => {
  const item = (n: number, age: number, more: object = {}) =>
    ({ id: String(n), displayName: `Item ${n}`, title: `Item ${n}`, severity: 'high', status, assignedTo: null, createdDateTime: ago(age), ...more });
  const read = (rows: unknown) => collect(graph({ [route]: rows }).g, TID);

  it('warns and turns critical exactly at the age limits', async () => {
    for (const [age, value, expected] of [
      [warn - 1, '0', 'in'], [warn, '1', 'wn'], [critical - 1, '1', 'wn'], [critical, '1', 'cr'],
    ] as const) {
      expect(kpiOf(await read([item(1, age)]), label)).toMatchObject({ value, status: expected });
    }
    expect(kpiOf(await read([]), label)).toMatchObject({ value: '0', status: 'ok' });
  });

  it('counts only open, unassigned, high-severity items, and lists each of them', async () => {
    const out = await read([
      item(1, critical), item(2, warn, { assignedTo: '  ' }), item(3, critical, { assignedTo: 'analyst@contoso.com' }),
      item(4, critical, { severity: 'medium' }), item(5, critical, { status: 'resolved' }), item(6, critical, { status: 'redirected' }), item(7, 0),
    ]);
    const card = kpiOf(out, label);
    expect(card).toMatchObject({ value: '2', status: 'cr', statusText: 'Assign', action });
    expect(listed(out, card)).toEqual(['Item 1', 'Item 2']);
    expect(JSON.stringify(out)).not.toContain('analyst@contoso.com');
  });

  it('shows no healthy zero when something could not be read', async () => {
    const many = Array.from({ length: 5001 }, (_, i) => item(i, critical, { severity: 'low' }));
    for (const rows of [many, [item(1, critical, { assignedTo: undefined })], [item(1, critical, { createdDateTime: null })], [item(1, -HOUR)], () => { throw new Error('Incomplete Graph pagination'); }]) {
      const out = await read(rows);
      expect(kpiOf(out, label)).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Incomplete' });
      for (const list of out.lists ?? []) expect(list.totals).not.toHaveProperty('unassigned');
    }
    expect(kpiOf(await read(() => { throw new Error('Graph 403'); }), label)).toMatchObject({ value: 'n/a', statusText: 'No access' });
    const partial = await read([item(1, warn), item(2, critical, { assignedTo: undefined })]);
    expect(kpiOf(partial, label)).toMatchObject({ value: '1+', status: 'wn', statusText: 'Incomplete' });
    expect(listed(partial, kpiOf(partial, label))).toEqual(['Item 1']);
    expect(kpiOf(await read([item(9999, critical), ...many]), label)).toMatchObject({ value: '1+', status: 'cr', statusText: 'Incomplete' });
  });

  it('warns once, and hides the matching check', async () => {
    const warnings = (out: Out) => out.kpis.filter((k) => k.status === 'cr' || k.status === 'wn').map((k) => k.label);
    for (const age of [warn, critical, 2 * DAY]) {
      const { g } = graph({ [route]: [item(1, age)] });
      const out = await collect(g, TID);
      expect(warnings(out)).toEqual([label]);
      expect(coveredByKpi(await checkOf(check, g), { service, kpis: out.kpis })).toBe(true);
    }
    // An assigned item belongs to the card for all high-severity items.
    const { g } = graph({ [route]: [item(1, 2 * DAY, { assignedTo: 'analyst@contoso.com' })] });
    const out = await collect(g, TID);
    expect(warnings(out)).toEqual([all]);
    expect(coveredByKpi(await checkOf(check, g), { service, kpis: out.kpis })).toBe(true);
  });
});

it('keeps DLP alerts out of the Defender check', async () => {
  const alert = (id: string, serviceSource: string) => ({ id, serviceSource, severity: 'high', status: 'new', assignedTo: null, createdDateTime: ago(HOUR) });
  const { g } = graph({ alerts_v2: [alert('1', 'dataLossPrevention'), alert('2', 'microsoftDefenderForEndpoint')] });
  expect((await checkOf('defenderAlerts', g)).detail).toContain('Open alerts: 1;');
});

describe('Mailboxes approaching enforced limits', () => {
  const LABEL = 'Mailboxes approaching enforced limits';
  const NEAR = 'Mailboxes at 90% of quota or more';
  const GB = 1024 ** 3;
  const today = Date.parse(ago(0).slice(0, 10));
  interface Box { name: string; used: number; growth?: number; send?: number | null; receive?: number | null; warning?: number | null }

  /** `days` of history before the report. `old` is how many of those, oldest first, have no receive limit. `age` is the age of the report in days. */
  async function read(boxes: Box[], { days = 13, old = 0, age = 0 } = {}) {
    points.clear();
    const limits = (b: Box) => ({ warning: b.warning === undefined ? 98 : b.warning, limit: b.send === undefined ? 99 : b.send, receive: b.receive === undefined ? 100 : b.receive });
    const bytes = (n: number | null) => (n === null ? null : Math.round(n * GB));
    await savePoints(TID, 'capacity:exchange', Array.from({ length: days }, (_, i) => ({
      at: today - (age + i + 1) * DAY,
      data: Object.fromEntries(boxes.map((b) => {
        const { warning, limit, receive } = limits(b);
        return [`${TID}:mailbox:${b.name}@contoso.com:`, {
          used: bytes(b.used - (i + 1) * (b.growth ?? 0)), warning: bytes(warning), limit: bytes(limit),
          ...(i < days - old ? { receive: bytes(receive) } : {}),
        }];
      })),
    })));
    const day = ago(age * DAY).slice(0, 10);
    return exchange(graph({
      getMailboxUsageDetail: boxes.map((b) => {
        const { warning, limit, receive } = limits(b);
        return {
          reportRefreshDate: day, lastActivityDate: day, isDeleted: false, userPrincipalName: `${b.name}@contoso.com`, storageUsedInBytes: bytes(b.used),
          issueWarningQuotaInBytes: bytes(warning), prohibitSendQuotaInBytes: bytes(limit), prohibitSendReceiveQuotaInBytes: bytes(receive),
        };
      }),
    }).g, TID);
  }

  it.each([
    ['send in 7 days', { used: 92, growth: 1 }, '1', 'wn'],
    ['send in 8 days', { used: 91, growth: 1 }, '0', 'ok'],
    ['receive in 4 days', { used: 96, growth: 1 }, '1', 'wn'],
    ['receive in 3 days', { used: 97, growth: 1 }, '1', 'cr'],
    ['send reached', { used: 99, growth: 0 }, '1', 'cr'],
    ['receive reached', { used: 100, growth: 0 }, '1', 'cr'],
    ['no growth', { used: 98.5, growth: 0 }, '0', 'ok'],
  ] as const)('rates %s', async (_, box, value, status) => {
    const out = await read([{ name: 'a', ...box }]);
    expect(kpiOf(out, LABEL)).toMatchObject({ value, status });
    // The 90% card only lists what the forecast could judge.
    expect(kpiOf(out, NEAR)).toMatchObject({ value: '1', status: 'in' });
  });

  // The report is from midnight six days ago and it is noon now, so it is 6.5 days old.
  it.each([
    ['send 8 days away', 85, '0', 'ok', 'Healthy'],
    ['send 7 days away', 86, '1', 'wn', 'Review'],
    ['receive 4 days away', 90, '1', 'wn', 'Review'],
    ['receive 3 days away', 91, '1', 'cr', 'Review'],
    ['send estimate already passed', 94, '1', 'cr', 'Review'],
    ['send limit measured as reached', 99, '1', 'cr', '1 at limit'],
  ] as const)('subtracts the age of the report: %s', async (_, used, value, status, statusText) => {
    const out = await read([{ name: 'a', used, growth: 1 }], { age: 6 });
    expect(kpiOf(out, LABEL)).toMatchObject({ value, status, statusText });
    const listedLimits = out.lists!.find((l) => l.source === 'mailbox-capacity')!.items[0].cells[1];
    if (used === 91) expect(listedLimits).toBe('~2 d · ~3 d');
    if (used === 94) expect(listedLimits).toBe('Due now · Due now');
  });

  it('shows a reached limit without history, but never a healthy zero', async () => {
    const reached = await read([{ name: 'full', used: 100 }, { name: 'new', used: 1 }], { days: 0 });
    expect(kpiOf(reached, LABEL)).toMatchObject({ value: '1', status: 'cr', statusText: '1 at limit', action: KPI_ACTIONS.mailboxes });
    expect(listed(reached, kpiOf(reached, LABEL))).toEqual(['full@contoso.com']);
    const fresh = await read([{ name: 'new', used: 95 }], { days: 8 });
    expect(kpiOf(fresh, LABEL)).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Building history' });
    expect(kpiOf(fresh, NEAR)).toMatchObject({ value: '1', status: 'wn' });
    expect(kpiOf(await read([{ name: 'new', used: 95 }], { days: 9 }), LABEL)).toMatchObject({ value: '0', status: 'ok' });
  });

  it('builds history for the receive limit when older samples do not have it', async () => {
    const before = await read([{ name: 'a', used: 50 }], { days: 13, old: 5 });
    expect(kpiOf(before, LABEL)).toMatchObject({ value: 'n/a', statusText: 'Building history' });
    expect(present({ service: 'exchange', collectedAt: ago(0), tables: [], kpis: before.kpis, findings: before.findings }, TID, NOW)
      .kpis.find((k) => k.label === LABEL)).toMatchObject({ value: 'n/a', statusText: 'Building history' });
    expect(kpiOf(await read([{ name: 'a', used: 50 }], { days: 13, old: 4 }), LABEL)).toMatchObject({ value: '0', status: 'ok' });
    // The send limit already has enough dates, so its forecast does not wait.
    expect(kpiOf(await read([{ name: 'a', used: 94, growth: 1 }], { days: 13, old: 13 }), LABEL)).toMatchObject({ value: '1', status: 'wn' });
  });

  it('treats missing or contradicting limits as incomplete', async () => {
    for (const box of [{ receive: null }, { send: null }, { receive: 90 }]) {
      expect(kpiOf(await read([{ name: 'a', used: 50, ...box }]), LABEL)).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    }
  });

  it('keeps the 30-day forecast in the insight and lists each counted mailbox', async () => {
    const out = await read([{ name: 'soon', used: 94, growth: 1 }, { name: 'later', used: 89, growth: 0.5 }, { name: 'calm', used: 10 }]);
    const card = kpiOf(out, LABEL);
    expect(listed(out, card)).toEqual(['soon@contoso.com']);
    expect(out.lists!.find((l) => l.source === 'mailbox-capacity')).toMatchObject({ totals: { review: 2, enforced: 1 } });
    expect(out.findings![0].evidence.detail).toContain('2 at a threshold or estimated within 30 days');
    const far = await read([{ name: 'later', used: 89, growth: 0.5 }]);
    expect(far.findings![0]).toMatchObject({ evidence: { status: 'in' }, kpis: [{ value: '0', status: 'ok' }] });
  });
});

describe('Compliance grace expiring within 48 hours', () => {
  const LABEL = 'Compliance grace expiring within 48 hours';
  const device = (n: number, hours: number | null, more: object = {}) => ({
    id: uid(n), deviceName: `PC ${n}`, operatingSystem: 'Windows', osVersion: '11', complianceState: 'inGracePeriod', lastSyncDateTime: ago(HOUR),
    complianceGracePeriodExpirationDateTime: hours === null ? '0001-01-01T00:00:00Z' : ago(-hours * HOUR), ...more,
  });
  const several = (count: number, hours: number, from = 1) => Array.from({ length: count }, (_, i) => device(from + i, hours));
  const none = { status: 200, body: { deviceActionResults: [] } };
  const read = async (rows: unknown, actions: unknown = none) => {
    const { g, calls } = graph({ deviceActionResults: actions, managedDevices: rows });
    return { out: await intune(g, TID), calls };
  };
  const card = async (rows: unknown, actions?: unknown) => kpiOf((await read(rows, actions)).out, LABEL);

  it('warns from five devices within 48 hours and is critical from five within 12', async () => {
    expect(await card(several(4, 12))).toMatchObject({ value: '4', status: 'in' });
    expect(await card(several(5, 48))).toMatchObject({ value: '5', status: 'wn', action: KPI_ACTIONS.grace });
    expect(await card([...several(4, 12), device(9, 12.1)])).toMatchObject({ value: '5', status: 'wn', statusText: '4 within 12h' });
    expect(await card(several(5, 12))).toMatchObject({ value: '5', status: 'cr' });
    expect(await card(several(5, 48.1))).toMatchObject({ value: '0', status: 'ok' });
  });

  it('counts a grace period that has ended as urgent while Intune still reports it', async () => {
    for (const hours of [0, -1, -72]) {
      expect(await card(several(5, hours))).toMatchObject({ value: '5', status: 'cr', statusText: '5 urgent', hint: expect.stringContaining('5 has already ended') });
    }
    const { out } = await read([device(1, -1), device(2, 20)]);
    expect(kpiOf(out, LABEL)).toMatchObject({ value: '2', status: 'in', statusText: '1 urgent' });
    expect(listed(out, kpiOf(out, LABEL))).toEqual(['PC 1', 'PC 2']);
  });

  it('counts each device once and lists every one', async () => {
    const { out, calls } = await read([...several(6, 20), device(1, 20), device(7, 20, { complianceState: 'compliant' })]);
    expect(listed(out, kpiOf(out, LABEL))).toEqual([1, 2, 3, 4, 5, 6].map((n) => `PC ${n}`));
    expect(calls.find((c) => c.startsWith('/deviceManagement/managedDevices?'))).toContain('complianceGracePeriodExpirationDateTime');
    expect(JSON.stringify(out.kpis)).not.toContain('PC 1');
  });

  it('leaves out stale and retired devices', async () => {
    const stale = device(8, 5, { lastSyncDateTime: ago(7 * DAY + MINUTE) });
    const edge = device(9, 5, { lastSyncDateTime: ago(7 * DAY) });
    expect(await card([stale, edge])).toMatchObject({ value: '1', hint: expect.stringContaining('1 not synced') });
    const state = (actionName: string, actionState: string, lastUpdatedDateTime?: string) => (path: string) =>
      (path.includes(uid(1)) ? { status: 200, body: { deviceActionResults: [{ actionName, actionState, lastUpdatedDateTime, passcode: 'secret-pin' }] } } : none);
    for (const [name, progress, value] of [
      ['retire', 'pending', '4'], ['removeCompanyData', 'done', '4'], ['wipe', 'active', '4'], ['retire', 'failed', '5'], ['retire', 'canceled', '5'], ['syncDevice', 'done', '5'],
    ] as const) {
      const { out } = await read(several(5, 5), state(name, progress, ago(0)));
      expect(kpiOf(out, LABEL).value).toBe(value);
      expect(JSON.stringify(out)).not.toContain('secret-pin');
    }
    expect(await card([device(1, 5)], { status: 404 })).toMatchObject({ value: '0', status: 'ok' });

    // The devices synced an hour ago. A sync after a completed action means that the device is still managed.
    for (const name of ['wipe', 'factoryReset', 'retire']) {
      expect(await card(several(5, 5), state(name, 'done', ago(300 * DAY)))).toMatchObject({ value: '5', status: 'cr' });
      expect(await card(several(5, 5), state(name, 'done', ago(HOUR)))).toMatchObject({ value: '4' });
      expect(await card(several(5, 5), state(name, 'pending', ago(2 * HOUR)))).toMatchObject({ value: '4' });
    }
    for (const time of [undefined, '0001-01-01T00:00:00Z']) {
      expect(await card([device(1, 5)], state('wipe', 'done', time))).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    }
  });

  it('shows no healthy zero without usable data', async () => {
    for (const rows of [[], [device(1, 5, { lastSyncDateTime: ago(30 * DAY) })], [device(1, null)], [device(1, 5, { lastSyncDateTime: null }), device(2, 90)]]) {
      const { out } = await read(rows);
      expect(kpiOf(out, LABEL)).toMatchObject({ value: 'n/a', status: 'in' });
      expect(out.lists?.some((l) => l.source === 'grace-devices')).toBe(false);
    }
    expect(await card([device(1, 5)], { status: 429 })).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    expect(await card([...several(5, 5), device(9, null)])).toMatchObject({ value: '5+', status: 'cr', statusText: 'Incomplete' });
    expect(await card(() => { throw new Error('Graph 403'); })).toMatchObject({ value: 'n/a', statusText: 'No access' });
    expect(await card(() => { throw new Error('Graph 503'); })).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
  });
});
