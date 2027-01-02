import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DETAIL_SOURCES, isExchangeSource, type DetailSource, type ExchangeSection, type ServiceKey, type ServiceSnapshot } from '@hub/shared';
import pg from 'pg';
import { cfg } from './config';
import { sourcesFor, type StoredList } from './details';
import type { StoredConfiguration } from './exchange/config';
import { safeError } from './safeError';

export type TenantStatus = 'pending' | 'active' | 'revoked';

const MIGRATE_LOCK_ID = 4241;

export const pool = new pg.Pool({
  connectionString: cfg.DATABASE_URL,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
});
pool.on('error', (err) => {
  console.error('Unexpected PostgreSQL pool error', safeError(err));
});

function migrationsDir() {
  const local = resolve(dirname(fileURLToPath(import.meta.url)), '../migrations');
  if (existsSync(local)) return local;
  return resolve(process.cwd(), 'migrations');
}

// Migrations are idempotent SQL files applied in name order. They run as the owner role
// (MIGRATE_DATABASE_URL) because the app's own role should not be able to change the schema.
export async function migrate() {
  const owner = new pg.Pool({ connectionString: cfg.MIGRATE_DATABASE_URL ?? cfg.DATABASE_URL, connectionTimeoutMillis: 10_000 });
  const client = await owner.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATE_LOCK_ID]);
    const dir = migrationsDir();
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      await client.query(readFileSync(resolve(dir, file), 'utf8'));
    }
  } finally {
    let releaseErr: Error | undefined;
    try {
      await client.query('select pg_advisory_unlock($1)', [MIGRATE_LOCK_ID]);
    } catch (e) {
      releaseErr = e as Error;
    }
    client.release(releaseErr);
    await owner.end();
  }
}

// Snapshot queries run in a transaction that sets the tenant, which the row-level security policy reads.
export async function withTenant<T>(tid: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  let broken: Error | undefined;
  try {
    await c.query('begin');
    await c.query("select set_config('app.tenant_id', $1, true)", [tid]);
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    try {
      await c.query('rollback');
    } catch (rollbackErr) {
      broken = rollbackErr as Error;
    }
    throw e;
  } finally {
    c.release(broken);
  }
}

// The snapshot and its lists are saved together, so a list always matches its KPI. Lists the
// collection did not return are deleted: an old list must not stand next to a newer count.
export const saveSnapshot = (tid: string, s: ServiceSnapshot, lists: StoredList[] = []) =>
  withTenant(tid, async (c) => {
    await c.query('insert into snapshots (tenant_id, service, collected_at, ok, payload) values ($1, $2, $3, $4, $5)', [
      tid, s.service, s.collectedAt, !s.error, { ...s, source: 'graph-v1' },
    ]);
    if (!sourcesFor(s.service).length) return;
    await c.query('delete from detail_lists where tenant_id = $1 and service = $2', [tid, s.service]);
    if (!lists.length) return;
    // The row lock makes a concurrent revocation wait, so its delete also removes these lists.
    const tenant = await c.query('select status from tenants where tenant_id = $1 for share', [tid]);
    if (tenant.rows[0]?.status === 'revoked') return;
    for (const list of lists) {
      await c.query(
        `insert into detail_lists (tenant_id, service, list_key, collected_at, totals, notes, items) values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (tenant_id, service, list_key) do update set
           collected_at = excluded.collected_at, totals = excluded.totals, notes = excluded.notes, items = excluded.items`,
        [
          tid, s.service, list.source, s.collectedAt,
          JSON.stringify(list.totals), JSON.stringify(list.notes), JSON.stringify(list.items),
        ],
      );
    }
  });

// Lists name people, so they expire within a day when collection stops, well before snapshots do.
const LIST_MAX_AGE_MINUTES = Math.max(24 * 60, Math.ceil(3 * cfg.COLLECT_MINUTES));

export const loadList = (tid: string, source: DetailSource) =>
  withTenant(tid, async (c): Promise<(StoredList & { collectedAt: string }) | undefined> => {
    const r = await c.query(
      `select collected_at, totals, notes, items from detail_lists where tenant_id = $1 and service = $2 and list_key = $3
       and collected_at > now() - make_interval(mins => $4::int)`,
      [tid, DETAIL_SOURCES[source].service, source, LIST_MAX_AGE_MINUTES],
    );
    const row = r.rows[0];
    return row && {
      source, collectedAt: (row.collected_at as Date).toISOString(), totals: row.totals, notes: row.notes, items: row.items,
    };
  });

const FINDINGS = 'findings';

/** Replaces the whole stored configuration, so a source that failed does not keep showing old rows. */
export const saveConfiguration = (tid: string, service: ServiceKey, { collectedAt, sections, findings }: StoredConfiguration) =>
  withTenant(tid, async (c) => {
    // The row lock makes a concurrent revocation wait, so its delete also removes these rows.
    const tenant = await c.query('select status from tenants where tenant_id = $1 for share', [tid]);
    await c.query('delete from service_config where tenant_id = $1 and service = $2', [tid, service]);
    if (!tenant.rows.length || tenant.rows[0].status === 'revoked') return;
    const rows = [
      ...sections.map((s) => ({ ...s, source: s.source as string, items: s.rows as unknown[] })),
      { source: FINDINGS, status: 'available', total: findings.length, incomplete: false, items: findings as unknown[] },
    ];
    for (const row of rows) {
      await c.query(
        `insert into service_config (tenant_id, service, source, collected_at, status, total, incomplete, items) values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (tenant_id, service, source) do update set collected_at = excluded.collected_at, status = excluded.status,
           total = excluded.total, incomplete = excluded.incomplete, items = excluded.items`,
        [tid, service, row.source, collectedAt, row.status, row.total, row.incomplete, JSON.stringify(row.items)],
      );
    }
  });

/** Expires like the item lists. */
export const loadConfiguration = (tid: string, service: ServiceKey) =>
  withTenant(tid, async (c): Promise<StoredConfiguration | undefined> => {
    const { rows } = await c.query(
      `select source, collected_at, status, total, incomplete, items from service_config where tenant_id = $1 and service = $2
       and collected_at > now() - make_interval(mins => $3::int)`,
      [tid, service, LIST_MAX_AGE_MINUTES],
    );
    if (!rows.length) return undefined;
    return {
      collectedAt: (rows[0].collected_at as Date).toISOString(),
      sections: rows.filter((r) => isExchangeSource(r.source)).map(({ source, status, total, incomplete, items }): ExchangeSection =>
        ({ source, status, total, incomplete, rows: items })),
      findings: rows.find((r) => r.source === FINDINGS)?.items ?? [],
    };
  });

const deleteConfiguration = (tid: string, olderThanMinutes = 0) => withTenant(tid, (c) =>
  c.query('delete from service_config where tenant_id = $1 and ($2::int = 0 or collected_at < now() - make_interval(mins => $2::int))', [tid, olderThanMinutes]));

// A pre-upgrade snapshot can contain mixed sources, including sample rows in user
// lookup. Treat it as a cache miss and let the normal first-load path refresh it.
export function graphSnapshot(payload: ServiceSnapshot & { source?: string }): ServiceSnapshot | undefined {
  const { source, ...snapshot } = payload;
  return source === 'graph-v1' ? snapshot : undefined;
}

export const latest = (tid: string, service: ServiceKey) =>
  withTenant(tid, async (c) => {
    const r = await c.query('select payload from snapshots where tenant_id = $1 and service = $2 order by collected_at desc limit 1', [tid, service]);
    return r.rows.length ? graphSnapshot(r.rows[0].payload) : undefined;
  });

export const latestAll = (tid: string) =>
  withTenant(tid, async (c) => {
    const r = await c.query('select distinct on (service) payload from snapshots where tenant_id = $1 order by service, collected_at desc', [tid]);
    return r.rows.map(row => graphSnapshot(row.payload)).filter((s): s is ServiceSnapshot => s !== undefined);
  });

/** Deletes expired operator records, or all of them once the tenant is revoked. The database decides which (migration 006). */
const purgeOperatorRecords = (tid: string) => withTenant(tid, (c) => c.query('select purge_operator_records()'));

export async function prune(tid: string) {
  await withTenant(tid, async (c) => {
    await c.query('delete from snapshots where tenant_id = $1 and collected_at < now() - make_interval(days => $2::int)', [tid, cfg.RETENTION_DAYS]);
    await c.query(`delete from insight_history where tenant_id = $1 and observed_at < now() -
      make_interval(days => least($2::int, case when kind in ('blocks', 'polls') then 2 else 30 end))`, [tid, cfg.RETENTION_DAYS]);
    await c.query('delete from detail_lists where tenant_id = $1 and collected_at < now() - make_interval(mins => $2::int)', [tid, LIST_MAX_AGE_MINUTES]);
  });
  // Each on its own, so that a missing grant cannot keep the other data from expiring.
  try {
    await purgeOperatorRecords(tid);
  } finally {
    await deleteConfiguration(tid, LIST_MAX_AGE_MINUTES);
  }
}

// Records a tenant the first time one of its users calls the API and returns its status.
export async function touchTenant(tid: string): Promise<TenantStatus> {
  const r = await pool.query(
    `with ins as (insert into tenants (tenant_id) values ($1) on conflict do nothing returning status, consent_verified)
     select status, consent_verified from ins
     union all select status, consent_verified from tenants where tenant_id = $1 limit 1`,
    [tid],
  );
  if (!r.rows.length) return 'pending';
  if (r.rows[0].status === 'revoked') return 'revoked';
  return r.rows[0].consent_verified ? r.rows[0].status : 'pending';
}

// Consent upgrades a tenant to active but never undoes an operator's revocation.
// Returns true if the tenant is active and verified after this call.
export async function registerTenant(tid: string, status: TenantStatus): Promise<boolean> {
  const r = await pool.query(
    `insert into tenants (tenant_id, status, consented_at, consent_verified) values ($1, $2, now(), true)
     on conflict (tenant_id) do update set
       status = case when tenants.status = 'revoked' then 'revoked' else excluded.status end,
       consented_at = coalesce(tenants.consented_at, excluded.consented_at),
       consent_verified = case when tenants.status = 'revoked' then tenants.consent_verified else true end
     returning status, consent_verified`,
    [tid, status],
  );
  return r.rows[0]?.status === 'active' && r.rows[0]?.consent_verified === true;
}

export async function setTenantStatus(tid: string, status: TenantStatus) {
  await pool.query(
    `insert into tenants (tenant_id, status, consented_at, consent_verified)
     values ($1, $2, case when $2 = 'active' then now() else null end, $2 = 'active')
     on conflict (tenant_id) do update set
       status = excluded.status,
       consented_at = case when excluded.status = 'active' then coalesce(tenants.consented_at, now()) else tenants.consented_at end,
       consent_verified = case when excluded.status = 'active' then true else tenants.consent_verified end`,
    [tid, status],
  );
  // After the status is committed, so a failed delete cannot undo the revocation.
  if (status === 'revoked') {
    // Each on its own: one failed delete must not keep the other data. The failure is still reported.
    const deleted = await Promise.allSettled([
      withTenant(tid, (c) => c.query('delete from detail_lists where tenant_id = $1', [tid])),
      purgeOperatorRecords(tid),
      deleteConfiguration(tid),
    ]);
    const failed = deleted.find((d) => d.status === 'rejected');
    if (failed) throw failed.reason;
  }
}

// A successful collection proves consent exists, whichever way it was granted.
export const markActive = (tid: string) =>
  pool.query(
    "update tenants set status = 'active', consent_verified = true, consented_at = coalesce(consented_at, now()) where tenant_id = $1 and status = 'pending'",
    [tid],
  );

export const activeTenants = async () =>
  (await pool.query("select tenant_id from tenants where status = 'active' and consent_verified = true")).rows.map((r) => r.tenant_id as string);

export const listTenants = async () =>
  (await pool.query('select tenant_id, status, consented_at from tenants order by created_at')).rows;
