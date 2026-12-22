import { createHash } from 'node:crypto';
import { withTenant } from '../store';

type Point<T> = { at: number; data: T };

// Tenant-specific pseudonym, not an authorization boundary. Never expose the history feed.
export const deviceKey = (tid: string, id: string) =>
  createHash('sha256').update(tid.toLowerCase()).update('\0').update(id.trim().toLowerCase()).digest('hex');

export async function savePoints<T>(tid: string, kind: string, points: Point<T>[]): Promise<void> {
  if (!points.length) return;
  const unique = new Map(points.map(({ at, data }) => [new Date(at).toISOString(), data]));
  await withTenant(tid, async (client) => {
    await client.query(
      `insert into insight_history (tenant_id, kind, observed_at, measures)
       select $1, $2, key::timestamptz, value from jsonb_each($3::jsonb)
       on conflict (tenant_id, kind, observed_at) do update set measures = excluded.measures
       where insight_history.measures is distinct from excluded.measures`,
      [tid, kind, JSON.stringify(Object.fromEntries(unique))],
    );
  });
}

export async function readPoints<T>(tid: string, kind: string, since: number, before: number): Promise<Point<T>[]> {
  return withTenant(tid, async (client) => {
    const { rows } = await client.query<{ observed_at: Date; measures: T }>(
      `select observed_at, measures from insight_history
       where tenant_id = $1 and kind = $2 and observed_at >= $3 and observed_at < $4
       order by observed_at`,
      [tid, kind, new Date(since), new Date(before)],
    );
    return rows.map((row) => ({ at: row.observed_at.getTime(), data: row.measures }));
  });
}
