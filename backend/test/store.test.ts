// Needs a real Postgres. Run with TEST_ADMIN_URL (owner), MIGRATE_DATABASE_URL (same owner) and
// DATABASE_URL pointing at the restricted hub_app role, because superusers bypass row-level security.
import pg from 'pg';
import { describe, expect, it } from 'vitest';

const admin = process.env.TEST_ADMIN_URL;

describe.skipIf(!admin)('store on Postgres', () => {
  it('migrates twice, stores snapshots, and isolates tenants with row-level security', async () => {
    const store = await import('../src/store');
    await store.migrate();
    await store.migrate();

    const c = new pg.Client({ connectionString: admin });
    await c.connect();
    await c.query(`do $$ begin if not exists (select from pg_roles where rolname = 'hub_app') then create role hub_app login password 'hub_app'; end if; end $$`);
    await c.query(
      'grant select, insert, update, delete on tenants, snapshots, insight_history, detail_lists to hub_app; grant usage on all sequences in schema public to hub_app',
    );
    await c.end();

    const snap = (label: string) => ({
      service: 'exchange' as const,
      collectedAt: new Date().toISOString(),
      kpis: [{ label, value: '1', status: 'ok' as const, statusText: 'ok', hint: '' }],
      tables: [],
    });
    await store.touchTenant('tenant-a');
    await store.touchTenant('tenant-b');
    await store.saveSnapshot('tenant-a', snap('A'));
    await store.saveSnapshot('tenant-b', snap('B'));

    expect((await store.latest('tenant-a', 'exchange'))?.kpis[0].label).toBe('A');
    expect((await store.latestAll('tenant-b')).map((s) => s.kpis[0].label)).toEqual(['B']);

    const { readPoints, savePoints } = await import('../src/insights/history');
    const at = Date.now();
    await savePoints('tenant-a', 'signins', [{ at, data: [1] }, { at: at + 1, data: [2] }]);
    await savePoints('tenant-b', 'signins', [{ at, data: [3] }]);
    await savePoints('tenant-a', 'signins', [{ at, data: [4] }]);
    expect(await readPoints('tenant-a', 'signins', at, at + 1)).toEqual([{ at, data: [4] }]);
    expect(await readPoints('tenant-b', 'signins', at, at + 2)).toEqual([{ at, data: [3] }]);
    expect((await store.pool.query('select * from insight_history')).rowCount).toBe(0);
    await expect(store.withTenant('tenant-a', (client) => client.query(
      "insert into insight_history values ('tenant-b', 'blocks', now(), '[]')",
    ))).rejects.toThrow();

    // Without a tenant context nothing is visible and nothing can be written.
    expect((await store.pool.query('select * from snapshots')).rowCount).toBe(0);
    await expect(
      store.pool.query("insert into snapshots (tenant_id, service, collected_at, ok, payload) values ('tenant-a', 'exchange', now(), true, '{}')"),
    ).rejects.toThrow();

    expect(await store.touchTenant('tenant-a')).toBe('pending');
    await store.registerTenant('tenant-a', 'active');
    await store.registerTenant('tenant-b', 'active');

    // Item lists: isolated, replaced with each snapshot, and removed on denial, expiry and revocation.
    const key = 'users-without-mfa' as const;
    const entra = (collectedAt = new Date().toISOString()) => ({ service: 'entra' as const, collectedAt, kpis: [], tables: [] });
    const list = (title: string) => ({
      source: key, totals: { all: 1 }, notes: [{ text: 'Partial' }], items: [{ id: title, title, cells: ['No'], tags: ['all'], sections: [] }],
    });
    await store.saveSnapshot('tenant-a', entra(), [list('A1')]);
    await store.saveSnapshot('tenant-b', entra(), [list('B1')]);
    expect(await store.loadList('tenant-a', key)).toMatchObject({ source: key, totals: { all: 1 }, notes: [{ text: 'Partial' }], items: [{ title: 'A1' }] });
    expect((await store.loadList('tenant-b', key))?.items[0].title).toBe('B1');
    expect((await store.pool.query('select * from detail_lists')).rowCount).toBe(0);
    expect((await store.withTenant('tenant-a', (client) => client.query('select * from detail_lists'))).rowCount).toBe(1);
    await expect(store.withTenant('tenant-a', (client) => client.query(
      "insert into detail_lists (tenant_id, service, list_key, collected_at, items) values ('tenant-b', 'entra', 'other', now(), '[]')",
    ))).rejects.toThrow(/row-level security/);
    await store.saveSnapshot('tenant-a', entra(), [list('A2')]);
    expect((await store.loadList('tenant-a', key))?.items.map((i) => i.title)).toEqual(['A2']);
    await store.saveSnapshot('tenant-a', snap('A'));
    expect(await store.loadList('tenant-a', key)).toBeDefined();
    await store.saveSnapshot('tenant-a', entra());
    expect(await store.loadList('tenant-a', key)).toBeUndefined();
    await store.saveSnapshot('tenant-a', entra(new Date(Date.now() - 30 * 86_400_000).toISOString()), [list('Old')]);
    expect(await store.loadList('tenant-a', key)).toBeUndefined();
    await store.prune('tenant-a');
    expect((await store.withTenant('tenant-a', (client) => client.query('select * from detail_lists'))).rowCount).toBe(0);

    await store.setTenantStatus('tenant-b', 'revoked');
    expect(await store.loadList('tenant-b', key)).toBeUndefined();
    await store.saveSnapshot('tenant-b', entra(), [list('B2')]);
    expect(await store.loadList('tenant-b', key)).toBeUndefined();
    await store.registerTenant('tenant-b', 'active');
    expect(await store.touchTenant('tenant-b')).toBe('revoked');
    expect(await store.activeTenants()).toEqual(['tenant-a']);
    await store.pool.end();
  });
});
