import Fastify from 'fastify';
import { DETAIL_MAX_ITEMS, DETAIL_PAGE_SIZE, isDetailListKey, pageDetailItems } from '@hub/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ loadList: vi.fn(), graphFor: vi.fn() }));
vi.mock('../src/store', () => ({ loadList: mocks.loadList }));
vi.mock('../src/graph', () => ({ graphFor: mocks.graphFor }));

import type { User } from '../src/auth';
import { collect } from '../src/collectors';
import { cfg } from '../src/config';
import { detailRoutes } from '../src/detailRoutes';
import { canReadList, itemRef } from '../src/details/core';
import { liveSections } from '../src/details/live';
import { userKind, usersWithoutMfa } from '../src/details/users';

const SECRET = 'test-only-secret-test-only-secret';
const TID = '11111111-1111-4111-8111-111111111111';
const uid = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const row = (n: number, more: object = {}) => ({
  id: uid(n), userDisplayName: `User ${n}`, userPrincipalName: `user${n}@contoso.com`, isAdmin: false, isMfaRegistered: false, isMfaCapable: false, methodsRegistered: ['mobilePhone'], ...more,
});
const reader: User = { tid: TID, name: 'Reader', hasRole: true };
const ok = (body: unknown) => ({ status: 200, body });
const userSections = (g: { batch: any }, id: string, timeout?: number) => liveSections(g, userKind, id, timeout);
const LIST = '/api/services/entra/lists/users-without-mfa';

beforeEach(() => { cfg.DETAIL_REF_SECRET = SECRET; });
afterEach(() => {
  cfg.DETAIL_REF_SECRET = undefined;
  vi.resetAllMocks();
});

describe('users without MFA list', () => {
  it('keeps the KPI count and puts admins first, then sorts by name', () => {
    const list = usersWithoutMfa([row(3), row(2), row(9, { isAdmin: true }), { isAdmin: true }]);
    expect(list.totals).toEqual({ all: 4 });
    expect(list.items.map((i) => [i.title, i.cells[0]])).toEqual([
      ['Unnamed account', 'Yes'], ['User 9', 'Yes'], ['User 2', 'No'], ['User 3', 'No'],
    ]);
    expect(new Set(list.items.map((i) => i.id)).size).toBe(4);
  });

  it('caps stored items but reports the full total', () => {
    const list = usersWithoutMfa(Array.from({ length: DETAIL_MAX_ITEMS + 1 }, (_, i) => row(i)));
    expect(list.items).toHaveLength(DETAIL_MAX_ITEMS);
    expect(list.totals.all).toBe(DETAIL_MAX_ITEMS + 1);
  });

  it('removes characters that Postgres jsonb rejects', () => {
    expect(usersWithoutMfa([row(1, { userDisplayName: 'A\u0000B\ud800' })]).items[0].title).toBe('A B');
  });

  it('is returned beside the snapshot, and dropped when it cannot be opened', async () => {
    mocks.graphFor.mockReturnValue({
      list: async (path: string) => {
        if (path.includes('userRegistrationDetails')) return [row(1), row(2)];
        throw new Error('Graph 403');
      },
      count: async () => { throw new Error('Graph 403'); },
    });
    const { snapshot, lists } = await collect(TID, 'entra');
    expect(snapshot.kpis.find((k) => k.listKey === 'users-without-mfa')?.value).toBe('2');
    expect(lists.find((l) => l.source === 'users-without-mfa')?.totals).toEqual({ all: 2 });
    expect(JSON.stringify(snapshot)).not.toContain('user1@contoso.com');
    cfg.DETAIL_REF_SECRET = undefined;
    expect((await collect(TID, 'entra')).lists).toEqual([]);
  });
});

describe('paging, keys and references', () => {
  it('pages, clamps and searches names and addresses only', () => {
    const items = usersWithoutMfa(Array.from({ length: DETAIL_PAGE_SIZE + 5 }, (_, i) => row(i))).items;
    expect(pageDetailItems(items)).toMatchObject({ page: 1, pages: 2, matches: 55 });
    expect(pageDetailItems(items, { page: 99 }).items).toHaveLength(5);
    expect(pageDetailItems(items, { search: ' USER7@ ' }).items.map((i) => i.title)).toEqual(['User 7']);
    expect(pageDetailItems(items, { search: 'mobile' })).toMatchObject({ matches: 0, page: 1, pages: 1 });
  });

  it('accepts own list keys only', () => {
    expect(isDetailListKey('users-without-mfa')).toBe(true);
    for (const key of ['toString', '__proto__', '', null]) expect(isDetailListKey(key)).toBe(false);
  });

  it('binds references to the secret, tenant and item', () => {
    const ref = itemRef(SECRET, TID, 'user', uid(1));
    expect(ref).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(itemRef(SECRET, uid(9), 'user', uid(1))).not.toBe(ref);
    expect(itemRef(`${SECRET}x`, TID, 'user', uid(1))).not.toBe(ref);
  });

  it('supports lists that also need the trace role', () => {
    expect(canReadList(reader, { role: 'reader' })).toBe(true);
    expect(canReadList({ ...reader, hasRole: false }, { role: 'reader' })).toBe(false);
    expect(canReadList(reader, { role: 'trace' })).toBe(false);
    expect(canReadList({ ...reader, hasTraceRole: true }, { role: 'trace' })).toBe(true);
  });
});

describe('live user sections', () => {
  const section = (all: Awaited<ReturnType<typeof userSections>>, title: string) => all.find((s) => s.title === title)!;

  it('returns method types and never their values', async () => {
    const batch = vi.fn().mockResolvedValue([
      ok({ accountEnabled: true, department: 'Finance' }),
      ok({ value: [
        { '@odata.type': '#microsoft.graph.phoneAuthenticationMethod', id: 'secret-id', phoneNumber: '+1 5550100' },
        { '@odata.type': '#microsoft.graph.phoneAuthenticationMethod', id: 'secret-id-2', phoneNumber: '+1 5550101' },
        { '@odata.type': '#microsoft.graph.emailAuthenticationMethod', emailAddress: 'private@example.org' },
        { '@odata.type': '#microsoft.graph.fido2AuthenticationMethod', displayName: 'My key', aaGuid: 'guid-value' },
        { '@odata.type': 'toString' },
      ] }),
      ok({ value: [{ displayName: 'Finance team' }, { displayName: null }] }),
    ]);
    const out = await userSections({ batch }, uid(1));
    expect(batch.mock.calls[0][0][1]).toBe(`/users/${uid(1)}/authentication/methods`);
    expect(section(out, 'Authentication methods').values).toEqual([
      'Phone', 'Email (password reset only)', 'Passkey or security key (FIDO2)', 'Other method',
    ]);
    expect(JSON.stringify(out)).not.toMatch(/secret-id|5550|private@|My key|guid-value/);
    expect(section(out, 'Groups and roles')).toMatchObject({ values: ['Finance team'], note: 'Showing 1 of 2.' });
  });

  it('limits a missing grant to its own section and names the permission', async () => {
    const batch = vi.fn().mockResolvedValue([ok({ accountEnabled: false }), { status: 403, body: { error: { message: 'raw' } } }, { status: 429, body: {} }]);
    const out = await userSections({ batch }, uid(1));
    expect(section(out, 'Account')).toMatchObject({ state: 'ready' });
    expect(section(out, 'Authentication methods')).toMatchObject({ state: 'permission', note: expect.stringContaining('UserAuthenticationMethod.Read.All') });
    expect(section(out, 'Groups and roles').state).toBe('unavailable');
    expect(JSON.stringify(out)).not.toContain('raw');
  });

  it('never sends an invalid stored ID, and survives failures and timeouts', async () => {
    const batch = vi.fn();
    expect(await userSections({ batch }, '../me')).toEqual([]);
    expect(batch).not.toHaveBeenCalled();
    batch.mockRejectedValueOnce(new Error('Graph 500'));
    expect((await userSections({ batch }, uid(1))).every((s) => s.state === 'unavailable')).toBe(true);
    batch.mockReturnValueOnce(new Promise(() => {}));
    expect((await userSections({ batch }, uid(1), 5)).every((s) => s.state === 'unavailable')).toBe(true);
  });
});

describe('detail routes', () => {
  const logs: string[] = [];
  async function server(user: User = reader) {
    logs.length = 0;
    const app = Fastify({ logger: { level: 'trace', stream: { write: (line: string) => { logs.push(line); } } } });
    app.addHook('preHandler', async (req) => { req.user = user; });
    await app.register(detailRoutes);
    return app;
  }
  const stored = (rows: any[], collectedAt = new Date().toISOString()) => ({ ...usersWithoutMfa(rows), collectedAt });

  it('returns the tenant list without directory IDs or stored sections', async () => {
    mocks.loadList.mockResolvedValue(stored([row(1), row(2, { isAdmin: true })]));
    const app = await server();
    const res = await app.inject({ method: 'POST', url: LIST, payload: { page: 1, search: '' } });
    expect(mocks.loadList).toHaveBeenCalledWith(TID, 'users-without-mfa');
    expect(res.json()).toMatchObject({ state: 'ready', total: 2, matches: 2, truncated: false });
    expect(res.json().items[0]).toEqual({ ref: itemRef(SECRET, TID, 'user', uid(2)), title: 'User 2', subtitle: 'user2@contoso.com', cells: ['Yes'] });
    expect(res.body).not.toContain(uid(1));
  });

  it('marks truncated and stale lists', async () => {
    mocks.loadList.mockResolvedValue({ ...stored([row(1)], new Date(Date.now() - 3 * cfg.COLLECT_MINUTES * 60_000).toISOString()), totals: { all: 9 } });
    const res = await (await server()).inject({ method: 'POST', url: LIST, payload: {} });
    expect(res.json()).toMatchObject({ state: 'stale', total: 9, truncated: true, matches: 1 });
  });

  it('explains a missing secret or a missing list', async () => {
    const app = await server();
    mocks.loadList.mockResolvedValue(undefined);
    expect((await app.inject({ method: 'POST', url: LIST, payload: {} })).json())
      .toMatchObject({ state: 'unavailable', items: [], reason: expect.stringContaining('AuditLog.Read.All') });
    cfg.DETAIL_REF_SECRET = undefined;
    expect((await app.inject({ method: 'POST', url: LIST, payload: {} })).json())
      .toMatchObject({ state: 'unavailable', items: [], reason: expect.stringContaining('DETAIL_REF_SECRET') });
    expect((await app.inject({ method: 'POST', url: `${LIST}/item`, payload: { ref: 'a'.repeat(22) } })).statusCode).toBe(503);
  });

  it('rejects unknown lists, bad input, unknown items and missing roles', async () => {
    mocks.loadList.mockResolvedValue(stored([row(1)]));
    const app = await server();
    const status = async (url: string, payload: object) => (await app.inject({ method: 'POST', url, payload })).statusCode;
    expect(await status('/api/services/nope/lists/users-without-mfa', {})).toBe(404);
    expect(await status('/api/services/teams/lists/users-without-mfa', {})).toBe(404);
    expect(await status('/api/services/entra/lists/__proto__', {})).toBe(404);
    for (const body of [{ page: 0 }, { page: 101 }, { page: '1' }, { search: 'x'.repeat(101) }, { tid: uid(1) }]) {
      expect(await status(LIST, body)).toBe(400);
    }
    for (const body of [{}, { ref: 'short' }, { ref: uid(1) }, { ref: 'a'.repeat(22), id: uid(1) }]) {
      expect(await status(`${LIST}/item`, body)).toBe(400);
    }
    expect(await status(`${LIST}/item`, { ref: 'a'.repeat(22) })).toBe(404);
    expect(await status(`${LIST}/item`, { ref: itemRef(SECRET, uid(9), 'user', uid(1)) })).toBe(404);
    expect(mocks.graphFor).not.toHaveBeenCalled();

    const denied = await server({ ...reader, hasRole: false });
    expect((await denied.inject({ method: 'POST', url: LIST, payload: {} })).statusCode).toBe(403);
    expect((await denied.inject({ method: 'POST', url: `${LIST}/item`, payload: { ref: 'a'.repeat(22) } })).statusCode).toBe(403);
  });

  it('limits how many items a tenant can open in a minute', async () => {
    const tid = uid(77);
    const batch = vi.fn().mockResolvedValue([]);
    mocks.loadList.mockResolvedValue(stored([row(1)]));
    mocks.graphFor.mockReturnValue({ batch });
    const open = async (tenant: string) => (await server({ ...reader, tid: tenant }))
      .inject({ method: 'POST', url: `${LIST}/item`, payload: { ref: itemRef(SECRET, tenant, 'user', uid(1)) } });
    for (let i = 0; i < 60; i++) expect((await open(tid)).statusCode).toBe(200);
    const limited = await open(tid);
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(batch).toHaveBeenCalledTimes(60);
    expect((await open(uid(78))).statusCode).toBe(200);
  });

  it('returns stored fields when Graph fails, and logs nothing personal', async () => {
    mocks.loadList.mockResolvedValue(stored([row(1)]));
    mocks.graphFor.mockReturnValue({ batch: vi.fn().mockRejectedValue(new Error(`Graph 500 for /users/${uid(1)}`)) });
    const app = await server();
    const ref = itemRef(SECRET, TID, 'user', uid(1));
    await app.inject({ method: 'POST', url: LIST, payload: { search: 'user1@contoso.com' } });
    const res = await app.inject({ method: 'POST', url: `${LIST}/item`, payload: { ref } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ title: 'User 1', sections: [
      { title: 'MFA registration', state: 'ready' }, { state: 'unavailable' }, { state: 'unavailable' }, { state: 'unavailable' },
    ] });
    expect(res.body).not.toContain(uid(1));
    expect(logs.length).toBeGreaterThan(0);
    for (const value of [ref, 'contoso.com', 'User 1', uid(1)]) expect(logs.join('')).not.toContain(value);
  });
});
