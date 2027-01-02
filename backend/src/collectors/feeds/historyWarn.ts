import { readPoints, savePoints } from '../../insights/history';

const HOUR = 3_600_000;

export type Snapshot = Record<string, number>;

/** Saves this collection and returns prior points in the lookback window. */
export async function storeSnapshot(tid: string, kind: string, at: number, data: Snapshot, lookbackMs: number) {
  await savePoints(tid, kind, [{ at, data }]);
  const prior = await readPoints<Snapshot>(tid, kind, at - lookbackMs, at);
  return [...prior, { at, data }];
}

/**
 * True when the metric cleared the threshold twice: now and the latest earlier point at least
 * `gapMs` ago (for example two collections six hours apart).
 */
export function repeatedWarn(
  history: { at: number; data: Snapshot }[],
  now: number,
  gapMs: number,
  test: (data: Snapshot) => boolean,
): boolean {
  if (!test(history[history.length - 1]?.data ?? {})) return false;
  const earlier = [...history].reverse().find((p) => p.at <= now - gapMs && test(p.data));
  return earlier !== undefined;
}

export const SIX_HOURS = 6 * HOUR;