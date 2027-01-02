import type { CapacityRecord, ChangeInput, ChangeRecord, LicenseBasis } from '@hub/shared';
import type pg from 'pg';
import { withTenant } from './store';

/** From the validated token, never from a request body. */
export interface Actor { oid: string; name: string }

/** `conflict`: someone else saved first. `inactive`: the tenant was revoked in the meantime. */
export type Saved<T> = { record: T } | { failed: 'conflict' | 'inactive' };

// Dates are read as text, because the driver would turn them into local time.
const CHANGE = "message_id, owner, state, to_char(due_on, 'YYYY-MM-DD') as due_on, version, updated_at";
const CAPACITY = 'capacity_gb, confirmed_at, licenses, version';

const change = (row: any): ChangeRecord => ({
  messageId: row.message_id, owner: row.owner, state: row.state, dueOn: row.due_on, version: row.version, updatedAt: row.updated_at.toISOString(),
});
const capacity = (row: any): CapacityRecord => ({
  capacityGb: Number(row.capacity_gb), confirmedAt: row.confirmed_at.toISOString(), licenses: row.licenses, version: row.version,
});

export const loadChanges = (tid: string) =>
  withTenant(tid, async (c) => (await c.query(`select ${CHANGE} from change_records where tenant_id = $1`, [tid])).rows.map(change));

export const loadCapacity = (tid: string) =>
  withTenant(tid, async (c): Promise<CapacityRecord | null> => {
    const { rows } = await c.query(`select ${CAPACITY} from capacity_records where tenant_id = $1`, [tid]);
    return rows.length ? capacity(rows[0]) : null;
  });

/** The lock makes a revocation wait for this write, so the deletion that follows it also removes the record. */
async function isActive(c: pg.PoolClient, tid: string) {
  return (await c.query('select status from tenants where tenant_id = $1 for share', [tid])).rows[0]?.status === 'active';
}

const append = (c: pg.PoolClient, tid: string, actor: Actor, type: 'change' | 'capacity', key: string, before: object | null, after: object) =>
  c.query(
    `insert into operator_history (tenant_id, actor_id, actor, record_type, record_key, before, after)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [tid, actor.oid, actor.name.slice(0, 320), type, key, before && JSON.stringify(before), JSON.stringify(after)],
  );

/** Saves the record and its history entry in one transaction. */
export const saveChange = (tid: string, actor: Actor, messageId: string, input: ChangeInput) =>
  withTenant(tid, async (c): Promise<Saved<ChangeRecord>> => {
    if (!await isActive(c, tid)) return { failed: 'inactive' };
    const found = (await c.query(`select ${CHANGE} from change_records where tenant_id = $1 and message_id = $2 for update`, [tid, messageId])).rows[0];
    const before = found ? change(found) : null;
    if ((before?.version ?? 0) !== input.expectedVersion) return { failed: 'conflict' };
    const { owner, state, dueOn } = input;
    if (before && before.owner === owner && before.state === state && before.dueOn === dueOn) return { record: before };
    const values = [tid, messageId, owner, state, dueOn];
    // Two first saves can both find no record. The second one then inserts nothing.
    const { rows } = before
      ? await c.query(
        `update change_records set owner = $3, state = $4, due_on = $5, version = version + 1, updated_at = now()
         where tenant_id = $1 and message_id = $2 returning ${CHANGE}`, values)
      : await c.query(
        `insert into change_records (tenant_id, message_id, owner, state, due_on) values ($1, $2, $3, $4, $5)
         on conflict do nothing returning ${CHANGE}`, values);
    if (!rows.length) return { failed: 'conflict' };
    const fields = (r: Pick<ChangeRecord, 'owner' | 'state' | 'dueOn'>) => ({ owner: r.owner, state: r.state, dueOn: r.dueOn });
    await append(c, tid, actor, 'change', messageId, before && fields(before), fields(input));
    return { record: change(rows[0]) };
  });

/** Always writes, because confirming the same value again renews its date. */
export const saveCapacity = (tid: string, actor: Actor, input: { capacityGb: number; expectedVersion: number; licenses: LicenseBasis | null }) =>
  withTenant(tid, async (c): Promise<Saved<CapacityRecord>> => {
    if (!await isActive(c, tid)) return { failed: 'inactive' };
    const found = (await c.query(`select ${CAPACITY} from capacity_records where tenant_id = $1 for update`, [tid])).rows[0];
    const before = found ? capacity(found) : null;
    if ((before?.version ?? 0) !== input.expectedVersion) return { failed: 'conflict' };
    const values = [tid, input.capacityGb, input.licenses && JSON.stringify(input.licenses)];
    const { rows } = before
      ? await c.query(
        `update capacity_records set capacity_gb = $2, licenses = $3, confirmed_at = now(), version = version + 1
         where tenant_id = $1 returning ${CAPACITY}`, values)
      : await c.query(
        `insert into capacity_records (tenant_id, capacity_gb, licenses) values ($1, $2, $3)
         on conflict do nothing returning ${CAPACITY}`, values);
    if (!rows.length) return { failed: 'conflict' };
    const record = capacity(rows[0]);
    const fields = (r: CapacityRecord) => ({ capacityGb: r.capacityGb, confirmedAt: r.confirmedAt });
    await append(c, tid, actor, 'capacity', 'sharepoint', before && fields(before), fields(record));
    return { record };
  });
