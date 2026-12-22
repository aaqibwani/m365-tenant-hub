import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ServiceKey, ServiceSnapshot } from '@hub/shared';
import pg from 'pg';
import { cfg } from './config';

export type TenantStatus = 'pending' | 'active' | 'revoked';

export const pool = new pg.Pool({ connectionString: cfg.DATABASE_URL });

// Migrations are idempotent SQL files applied in name order. They run as the owner role
// (MIGRATE_DATABASE_URL) because the app's own role should not be able to change the schema.
export async function migrate() {
  const owner = new pg.Pool({ connectionString: cfg.MIGRATE_DATABASE_URL ?? cfg.DATABASE_URL });
  try {
    const dir = resolve(process.cwd(), 'migrations');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      await owner.query(readFileSync(resolve(dir, file), 'utf8'));
    }
  } finally {
    await owner.end();
  }
}

// Snapshot queries run in a transaction that sets the tenant, which the row-level security policy reads.
export async function withTenant<T>(tid: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('app.tenant_id', $1, true)", [tid]);
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

export const saveSnapshot = (tid: string, s: ServiceSnapshot) =>
  withTenant(tid, (c) =>
    c.query('insert into snapshots (tenant_id, service, collected_at, ok, payload) values ($1, $2, $3, $4, $5)', [
      tid, s.service, s.collectedAt, !s.error, s,
    ]),
  );

export const latest = (tid: string, service: ServiceKey) =>
  withTenant(tid, async (c) => {
    const r = await c.query('select payload from snapshots where tenant_id = $1 and service = $2 order by collected_at desc limit 1', [tid, service]);
    return r.rows[0]?.payload as ServiceSnapshot | undefined;
  });

export const latestAll = (tid: string) =>
  withTenant(tid, async (c) => {
    const r = await c.query('select distinct on (service) payload from snapshots where tenant_id = $1 order by service, collected_at desc', [tid]);
    return r.rows.map((row) => row.payload as ServiceSnapshot);
  });

/** Closest snapshot at least `daysAgo` days before now (for week-over-week trends). */
export const snapshotNearDate = (tid: string, service: ServiceKey, daysAgo: number) =>
  withTenant(tid, async (c) => {
    const r = await c.query(
      `select payload from snapshots
       where tenant_id = $3 and service = $1 and collected_at <= now() - make_interval(days => $2::int)
       order by collected_at desc limit 1`,
      [service, daysAgo, tid],
    );
    return r.rows[0]?.payload as ServiceSnapshot | undefined;
  });

export const saveMaesterRun = (tid: string, payload: unknown, collectedAt: string) =>
  withTenant(tid, (c) =>
    c.query('insert into maester_runs (tenant_id, collected_at, payload) values ($1, $2, $3)', [
      tid,
      collectedAt,
      payload,
    ]),
  );

export const latestMaester = (tid: string) =>
  withTenant(tid, async (c) => {
    const r = await c.query('select collected_at, payload from maester_runs where tenant_id = $1 order by collected_at desc limit 1', [tid]);
    return r.rows[0] as { collected_at: string; payload: unknown } | undefined;
  });

export const prune = (tid: string) =>
  withTenant(tid, async (c) => {
    await c.query('delete from snapshots where tenant_id = $1 and collected_at < now() - make_interval(days => $2::int)', [tid, cfg.RETENTION_DAYS]);
    await c.query(`delete from insight_history where tenant_id = $1 and observed_at < now() -
      make_interval(days => least($2::int, case when kind = 'blocks' then 1 else 30 end))`, [tid, cfg.RETENTION_DAYS]);
  });

// Records a tenant the first time one of its users calls the API and returns its status.
export async function touchTenant(tid: string): Promise<TenantStatus> {
  const r = await pool.query(
    `with ins as (insert into tenants (tenant_id) values ($1) on conflict do nothing returning status, consent_verified)
     select status, consent_verified from ins
     union all select status, consent_verified from tenants where tenant_id = $1 limit 1`,
    [tid],
  );
  if (r.rows[0].status === 'revoked') return 'revoked';
  return r.rows[0].consent_verified ? r.rows[0].status : 'pending';
}

// Consent upgrades a tenant to active but never undoes an operator's revocation.
export const registerTenant = (tid: string, status: TenantStatus) =>
  pool.query(
    `insert into tenants (tenant_id, status, consented_at, consent_verified) values ($1, $2, now(), true)
     on conflict (tenant_id) do update set
       status = case when tenants.status = 'revoked' then 'revoked' else excluded.status end,
       consented_at = coalesce(tenants.consented_at, excluded.consented_at),
       consent_verified = case when tenants.status = 'revoked' then tenants.consent_verified else true end`,
    [tid, status],
  );

export const setTenantStatus = (tid: string, status: TenantStatus) =>
  pool.query('insert into tenants (tenant_id, status) values ($1, $2) on conflict (tenant_id) do update set status = excluded.status', [tid, status]);

// A successful collection proves consent exists, whichever way it was granted.
export const markActive = (tid: string) =>
  pool.query("update tenants set status = 'active', consented_at = coalesce(consented_at, now()) where tenant_id = $1 and status = 'pending'", [tid]);

export const activeTenants = async () =>
  (await pool.query("select tenant_id from tenants where status = 'active' and consent_verified = true")).rows.map((r) => r.tenant_id as string);

export const listTenants = async () =>
  (await pool.query('select tenant_id, status, consented_at from tenants order by created_at')).rows;
