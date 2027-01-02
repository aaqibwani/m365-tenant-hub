// Needs a real Postgres. Run with TEST_ADMIN_URL (owner), MIGRATE_DATABASE_URL (same owner) and
// DATABASE_URL pointing at the restricted hub_app role, because superusers bypass row-level security.
import pg from 'pg';
import { describe, expect, it } from 'vitest';

const admin = process.env.TEST_ADMIN_URL;

/** Owner connection. A superuser bypasses row-level security, so it also sees what the app cannot. */
async function asOwner(sql: string, values: unknown[] = []) {
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  try {
    return await c.query(sql, values);
  } finally {
    await c.end();
  }
}

/** Both tenants are active here. tenant-b is revoked at the end. */
async function operatorRecords(store: typeof import('../src/store')) {
  const { loadCapacity, loadChanges, saveCapacity, saveChange } = await import('../src/operatorStore');
  const actor = { oid: '33333333-3333-4333-8333-333333333333', name: 'op@contoso.com' };
  const input = { owner: 'Adele Vance', state: 'open' as const, dueOn: '2027-01-15', expectedVersion: 0 };
  const history = async (tid: string) => (await store.withTenant(tid, (c) =>
    c.query('select actor_id, actor, record_type, record_key, before, after from operator_history order by id'))).rows;
  const as = (tid: string, sql: string) => store.withTenant(tid, (c) => c.query(sql));

  // Each save writes its history. The date is the one entered, whatever the time zone.
  expect(await saveChange('tenant-a', actor, 'MC1', input)).toMatchObject({ record: { messageId: 'MC1', owner: 'Adele Vance', dueOn: '2027-01-15', version: 1 } });
  expect(await saveChange('tenant-a', actor, 'MC1', { ...input, state: 'done', expectedVersion: 1 })).toMatchObject({ record: { state: 'done', version: 2 } });
  const fields = { owner: 'Adele Vance', state: 'open', dueOn: '2027-01-15' };
  const entries = [
    { actor_id: actor.oid, actor: actor.name, record_type: 'change', record_key: 'MC1', before: null, after: fields },
    { actor_id: actor.oid, actor: actor.name, record_type: 'change', record_key: 'MC1', before: fields, after: { ...fields, state: 'done' } },
  ];
  expect(await history('tenant-a')).toEqual(entries);

  // A stale version is refused and a repeated save changes nothing. Neither adds history.
  expect(await saveChange('tenant-a', actor, 'MC1', { ...input, owner: 'Other', expectedVersion: 1 })).toEqual({ failed: 'conflict' });
  expect(await saveChange('tenant-a', actor, 'MC1', { ...input, state: 'done', expectedVersion: 2 })).toMatchObject({ record: { version: 2 } });
  expect(await history('tenant-a')).toEqual(entries);

  // Of several edits at once, for a new and for an existing record, exactly one wins.
  for (const expectedVersion of [0, 1]) {
    const race = await Promise.all(['A', 'B', 'C'].map((owner) => saveChange('tenant-a', actor, 'MC2', { ...input, owner: `${owner}${expectedVersion}`, expectedVersion })));
    expect(race.filter((r) => 'record' in r)).toHaveLength(1);
    expect(race.filter((r) => 'failed' in r && r.failed === 'conflict')).toHaveLength(2);
  }
  expect(await history('tenant-a')).toHaveLength(4);

  // If the history cannot be written, the record is not saved either.
  await expect(saveChange('tenant-a', { ...actor, oid: 'not-a-uuid' }, 'MC3', input)).rejects.toThrow();
  expect((await loadChanges('tenant-a')).map((r) => r.messageId).sort()).toEqual(['MC1', 'MC2']);

  const first = await saveCapacity('tenant-a', actor, { capacityGb: 20992.25, expectedVersion: 0, licenses: { sku: 5 } });
  expect(first).toMatchObject({ record: { capacityGb: 20992.25, licenses: { sku: 5 }, version: 1 } });
  expect(await saveCapacity('tenant-a', actor, { capacityGb: 20992.25, expectedVersion: 1, licenses: null })).toMatchObject({ record: { licenses: null, version: 2 } });
  expect(await saveCapacity('tenant-a', actor, { capacityGb: 1, expectedVersion: 1, licenses: null })).toEqual({ failed: 'conflict' });
  expect((await history('tenant-a')).filter((h) => h.record_type === 'capacity')).toHaveLength(2);

  // Tenants are separate, and nothing is visible without a tenant.
  expect(await loadChanges('tenant-b')).toEqual([]);
  expect(await loadCapacity('tenant-b')).toBeNull();
  expect(await history('tenant-b')).toEqual([]);
  for (const table of ['change_records', 'capacity_records', 'operator_history']) expect((await store.pool.query(`select * from ${table}`)).rowCount).toBe(0);
  for (const sql of [
    `insert into change_records (tenant_id, message_id, state) values ('tenant-b', 'MC9', 'open')`,
    `insert into capacity_records (tenant_id, capacity_gb) values ('tenant-b', 5)`,
    `insert into operator_history (tenant_id, actor_id, actor, record_type, record_key, after) values ('tenant-b', '${actor.oid}', 'x', 'change', 'MC9', '{}')`,
  ]) await expect(as('tenant-a', sql)).rejects.toThrow(/row-level security/);

  // The app role can add history and nothing else. Records can only be deleted by the purge function.
  for (const sql of [
    `update operator_history set actor = 'x'`, 'delete from operator_history', 'truncate operator_history',
    'delete from change_records', 'delete from capacity_records',
  ]) await expect(as('tenant-a', sql)).rejects.toThrow(/permission denied/);

  // The app cannot choose the time of an entry.
  await expect(as('tenant-a', `insert into operator_history (tenant_id, actor_id, actor, record_type, record_key, after, changed_at)
    values ('tenant-a', '${actor.oid}', 'x', 'change', 'MC9', '{}', '2020-01-01')`)).rejects.toThrow(/permission denied/);

  // Retention: 90 days for history and change records, here a minute before and after. The capacity stays.
  let listedAt = Date.now() - 60_000;
  const health = (tid: string, more: object) => store.saveSnapshot(tid, {
    service: 'health', collectedAt: new Date(listedAt += 1000).toISOString(), kpis: [], tables: [], ...more,
  });
  const age = async (key: string, interval: string) => {
    await asOwner(`update operator_history set changed_at = now() - $2::interval where tenant_id = 'tenant-a' and record_key = $1`, [key, interval]);
    await asOwner(`update change_records set updated_at = now() - $2::interval where tenant_id = 'tenant-a' and message_id = $1`, [key, interval]);
  };
  await asOwner(`update capacity_records set confirmed_at = now() - interval '91 days' where tenant_id = 'tenant-a'`);
  await age('MC1', '89 days 23 hours 59 minutes');
  await age('MC2', '89 days 23 hours 59 minutes');
  await store.prune('tenant-a');
  expect(await history('tenant-a')).toHaveLength(6);
  expect(await loadChanges('tenant-a')).toHaveLength(2);
  // A change record stays while its change is listed, or while the list is missing or unreadable. History does not.
  const kept = async (tid = 'tenant-a') => (await loadChanges(tid)).map((r) => r.messageId).sort();
  await age('MC1', '90 days 1 minute');
  await store.prune('tenant-a');
  expect(await kept()).toEqual(['MC1', 'MC2']);
  expect((await history('tenant-a')).map((h) => h.record_key)).toEqual(['MC2', 'MC2', 'sharepoint', 'sharepoint']);

  // Microsoft postponed it: no date that needs action and not among the stored messages, but still listed.
  await health('tenant-a', { messageIds: ['MC7', 'MC1'], healthItems: { issues: [], messages: [] } });
  await store.prune('tenant-a');
  expect(await kept()).toEqual(['MC1', 'MC2']);

  // Another tenant's list decides nothing here, and this purge deletes nothing there.
  expect(await saveChange('tenant-b', actor, 'MC1', input)).toHaveProperty('record');
  await asOwner(`update change_records set updated_at = now() - interval '91 days' where tenant_id = 'tenant-b'`);
  await asOwner(`update operator_history set changed_at = now() - interval '91 days' where tenant_id = 'tenant-b'`);
  await health('tenant-b', { messageIds: [] });
  await store.prune('tenant-a');
  expect([await kept(), await kept('tenant-b')]).toEqual([['MC1', 'MC2'], ['MC1']]);
  await store.prune('tenant-b');
  expect([await kept(), await kept('tenant-b')]).toEqual([['MC1', 'MC2'], []]);
  expect(await history('tenant-b')).toEqual([]);

  // No longer listed earlier, but the newest list cannot be read: a failed collection, a refused list, an older format.
  await health('tenant-a', { messageIds: [] });
  for (const more of [
    { error: 'Microsoft Graph returned 503' }, { healthItems: { issues: [], messages: [], messagesUnavailable: 'Denied' } }, { messageIds: 'MC2' },
  ]) {
    await health('tenant-a', more);
    await store.prune('tenant-a');
    expect(await kept()).toEqual(['MC1', 'MC2']);
  }

  // An installation with the earlier function and policy is upgraded by running the migration again.
  await asOwner(`create or replace function purge_operator_records() returns void language plpgsql security definer as $$
    begin delete from public.change_records where updated_at < now() - interval '365 days'; end $$`);
  await asOwner('grant execute on function purge_operator_records() to public');
  await asOwner('drop policy operator_history_expire on operator_history');
  await asOwner(`create policy operator_history_expire on operator_history for delete using (changed_at < now() - interval '365 days')`);
  await store.migrate();
  const fn = (await asOwner(`select prosecdef, proconfig, pronargs, has_function_privilege('public', oid, 'execute') as public_execute,
    has_function_privilege('hub_app', oid, 'execute') as app_execute from pg_proc where proname = 'purge_operator_records'`)).rows;
  expect(fn).toEqual([{ prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'], pronargs: 0, public_execute: false, app_execute: true }]);
  const policy = (await asOwner(`select qual from pg_policies where policyname = 'operator_history_expire'`)).rows;
  expect(policy).toHaveLength(1);
  expect(policy[0].qual).toMatch(/app\.tenant_id.*90 days/s);
  expect(policy[0].qual).not.toContain('365');

  // No longer listed: the 90 days apply again.
  await health('tenant-a', { messageIds: ['MC7'] });
  await store.prune('tenant-a');
  expect(await kept()).toEqual(['MC2']);
  expect(await loadCapacity('tenant-a')).toMatchObject({ version: 2 });

  // Revocation deletes everything of that tenant only, and later writes are refused.
  await store.registerTenant('tenant-c', 'active');
  await saveChange('tenant-c', actor, 'MC1', input);
  await saveCapacity('tenant-c', actor, { capacityGb: 10, expectedVersion: 0, licenses: null });
  await health('tenant-c', { messageIds: ['MC1'] });
  await store.setTenantStatus('tenant-c', 'revoked');
  const left = await asOwner(`select tenant_id from change_records union select tenant_id from capacity_records union select tenant_id from operator_history`);
  expect(left.rows).toEqual([{ tenant_id: 'tenant-a' }]);
  expect(await saveChange('tenant-c', actor, 'MC1', input)).toEqual({ failed: 'inactive' });
  expect(await saveCapacity('tenant-c', actor, { capacityGb: 10, expectedVersion: 0, licenses: null })).toEqual({ failed: 'inactive' });
}

/** Both tenants are active here. tenant-b is revoked afterwards, and the returned check must then pass. */
async function exchangeConfiguration(store: typeof import('../src/store')) {
  const config = (name: string, collectedAt = new Date().toISOString()) => ({
    collectedAt,
    sections: [
      { source: 'acceptedDomains' as const, status: 'available' as const, total: 700, incomplete: true, rows: [[name, 'Authoritative', 'Yes', 'No']] },
      { source: 'transportRules' as const, status: 'denied' as const, total: 0, incomplete: false, rows: [] },
    ],
    findings: [{ id: 'exoSpamBypass', title: name, status: 'in' as const, state: 'unavailable' as const, detail: '', coverage: '', action: '', refs: [], permissions: [] }],
  });
  const count = async (tid: string) => (await store.withTenant(tid, (c) => c.query('select * from service_config'))).rowCount;

  const first = config('a.com');
  await store.saveConfiguration('tenant-a', 'exchange', first);
  await store.saveConfiguration('tenant-b', 'exchange', config('b.com'));
  const loaded = await store.loadConfiguration('tenant-a', 'exchange');
  expect(loaded?.findings).toEqual(first.findings);
  expect(loaded?.sections).toHaveLength(2);
  expect(loaded?.sections).toEqual(expect.arrayContaining(first.sections));
  expect((await store.loadConfiguration('tenant-b', 'exchange'))?.findings[0].title).toBe('b.com');

  // Tenants are separate, nothing is visible without a tenant, and the table holds at most 500 rows per source.
  expect((await store.pool.query('select * from service_config')).rowCount).toBe(0);
  const insert = (tid: string, items: string) =>
    `insert into service_config (tenant_id, service, source, collected_at, status, total, incomplete, items) values ('${tid}', 'exchange', 'other', now(), 'available', 0, false, ${items})`;
  await expect(store.withTenant('tenant-a', (c) => c.query(insert('tenant-b', `'[]'`)))).rejects.toThrow(/row-level security/);
  await expect(store.withTenant('tenant-a', (c) => c.query(insert('tenant-a', '(select jsonb_agg(n) from generate_series(1, 501) n)')))).rejects.toThrow(/check constraint/);

  // Only the latest result is kept, and it stays out of the snapshots.
  await store.saveConfiguration('tenant-a', 'exchange', { ...config('a2.com'), sections: config('a2.com').sections.slice(0, 1) });
  expect((await store.loadConfiguration('tenant-a', 'exchange'))?.sections.map((s) => s.rows[0][0])).toEqual(['a2.com']);
  expect(JSON.stringify(await store.latestAll('tenant-a'))).not.toContain('a2.com');

  // An old result is not shown, and prune deletes it for this tenant only.
  await store.saveConfiguration('tenant-a', 'exchange', config('old.com', new Date(Date.now() - 30 * 86_400_000).toISOString()));
  expect(await store.loadConfiguration('tenant-a', 'exchange')).toBeUndefined();
  await store.prune('tenant-a');
  expect(await count('tenant-a')).toBe(0);
  expect(await count('tenant-b')).toBeGreaterThan(0);

  // 005 can be added to a database that already has 006.
  await asOwner('drop table service_config');
  await store.migrate();
  await store.saveConfiguration('tenant-a', 'exchange', config('a.com'));
  await store.saveConfiguration('tenant-b', 'exchange', config('b.com'));
  expect(await count('tenant-b')).toBe(3);

  // A delete that fails at revocation is reported, but the other data is still deleted.
  const { saveCapacity } = await import('../src/operatorStore');
  await store.registerTenant('tenant-d', 'active');
  await store.saveConfiguration('tenant-d', 'exchange', config('d.com'));
  expect(await saveCapacity('tenant-d', { oid: '33333333-3333-4333-8333-333333333333', name: 'op' }, { capacityGb: 1, expectedVersion: 0, licenses: null })).toHaveProperty('record');
  await asOwner('revoke delete on detail_lists from hub_app');
  try {
    await expect(store.setTenantStatus('tenant-d', 'revoked')).rejects.toThrow(/permission denied/);
  } finally {
    await asOwner('grant delete on detail_lists to hub_app');
  }
  expect((await asOwner(`select 1 from service_config where tenant_id = 'tenant-d' union all select 1 from capacity_records where tenant_id = 'tenant-d'
    union all select 1 from operator_history where tenant_id = 'tenant-d'`)).rowCount).toBe(0);
  expect(await store.touchTenant('tenant-d')).toBe('revoked');

  return async () => {
    expect(await store.loadConfiguration('tenant-b', 'exchange')).toBeUndefined();
    await store.saveConfiguration('tenant-b', 'exchange', config('b.com'));
    expect((await asOwner('select distinct tenant_id from service_config')).rows).toEqual([{ tenant_id: 'tenant-a' }]);
  };
}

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
    // Migration 006 grants the restricted role itself once the role exists.
    await store.migrate();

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

    await operatorRecords(store);
    const afterRevocation = await exchangeConfiguration(store);

    await store.setTenantStatus('tenant-b', 'revoked');
    await afterRevocation();
    expect(await store.loadList('tenant-b', key)).toBeUndefined();
    await store.saveSnapshot('tenant-b', entra(), [list('B2')]);
    expect(await store.loadList('tenant-b', key)).toBeUndefined();
    await store.registerTenant('tenant-b', 'active');
    expect(await store.touchTenant('tenant-b')).toBe('revoked');
    expect(await store.activeTenants()).toEqual(['tenant-a']);
    await store.pool.end();
  }, 30_000);
});
