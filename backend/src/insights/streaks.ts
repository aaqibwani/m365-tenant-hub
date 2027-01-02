import { z } from 'zod';
import { deviceKey, readPoints, savePoints } from './history';

const DAY = 86_400_000;
const state = z.object({
  start: z.number(),
  /** When each condition was first seen, and when it was last confirmed by a successful read. */
  held: z.record(z.object({ since: z.number(), lastConfirmed: z.number() })),
});
type Held = z.infer<typeof state>['held'];

export interface Streaks {
  /** When unbroken observation began. A condition cannot be known to be older than this. */
  start: number;
  /** For each condition that holds now, when it was first seen without a break. */
  since: Map<string, number>;
}

/**
 * Remembers how long a condition has held, for KPIs that warn only after repeated checks. One point
 * per UTC day carries the start times forward under pseudonymous keys, so only the last one is read.
 * `null` means that the condition could not be read: its start is kept, but it is not reported as
 * holding. More than `maxGapDays` after the last successful read nothing is known about continuity, so
 * the condition starts again. Saving an unreadable condition every day does not extend that limit.
 */
export async function streaks(
  tid: string, kind: string, conditions: Map<string, boolean | null>, maxGapDays: number, now: number,
): Promise<Streaks> {
  const today = Math.floor(now / DAY) * DAY;
  const points = await readPoints<unknown>(tid, kind, today - maxGapDays * DAY, now + 1);
  const last = state.safeParse(points.at(-1)?.data).data;
  const oldest = today - maxGapDays * DAY;
  const before = new Map(Object.entries(last?.held ?? {}).filter(([, h]) => h.lastConfirmed >= oldest));
  const start = Math.min(last?.start ?? now, now);
  const since = new Map<string, number>();
  const next: Held = {};
  for (const [id, holds] of conditions) {
    if (holds === false) continue;
    const key = deviceKey(tid, `${kind}:${id}`);
    const prior = before.get(key);
    if (holds === null) {
      if (prior) next[key] = prior;
      continue;
    }
    const first = Math.min(prior?.since ?? now, now);
    next[key] = { since: first, lastConfirmed: now };
    since.set(id, first);
  }
  await savePoints(tid, kind, [{ at: today, data: { start, held: next } }]);
  return { start, since };
}
