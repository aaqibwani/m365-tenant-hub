import { calibrate, KPI_ACTIONS, type Kpi } from '@hub/shared';
import { z } from 'zod';
import type { StoredList } from '../details';
import { opens } from '../details/core';
import { enrollmentList, type EnrollmentCluster } from '../details/devices';
import type { Graph } from '../graph';
import { readPoints, savePoints } from '../insights/history';
import { attempt, kpi, safe, unread } from './kit';

const DAY = 86_400_000;
export const ENROLLMENT = { users: 5, factor: 2, days: 14, minDays: 10 } as const;
const LABEL = 'Enrollment failure clusters';
const PATH = '/deviceManagement/troubleshootingEvents';
/** Names read per collection. The list says when a cluster has more users. */
const MAX_NAMES = 500;

const event = z.object({
  eventDateTime: z.string().transform(Date.parse).pipe(z.number().finite()),
  operatingSystem: z.string().nullish(), failureCategory: z.string().nullish(), failureReason: z.string().nullish(), userId: z.string().nullish(),
});
const daily = z.record(z.number().int().nonnegative());
const keyOf = (e: { operatingSystem?: string | null; failureCategory?: string | null }) =>
  JSON.stringify([e.operatingSystem?.trim() || 'Unknown platform', e.failureCategory?.trim() || 'unknown']);
const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Distinct users per platform and failure category. */
function usersByGroup(events: { key: string; user: string }[]) {
  const groups = new Map<string, Set<string>>();
  for (const { key, user } of events) groups.set(key, (groups.get(key) ?? new Set()).add(user));
  return groups;
}

export async function enrollmentFailures(g: Graph, tid: string, now: number): Promise<{ card: Kpi; list?: StoredList }> {
  const read = await attempt(() => g.list<unknown>(PATH));
  if (read.failed) return { card: unread(LABEL, read.failed, 'Needs DeviceManagementManagedDevices.Read.All and an Intune license') };
  const parsed = event.array().safeParse(read.data).data;
  if (!parsed) return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', 'Some enrollment events could not be read.') };

  const events = parsed.map((e) => ({ ...e, key: keyOf(e), at: e.eventDateTime, user: e.userId?.trim().toLowerCase() ?? '' }));
  const hasUser = (e: { user: string }) => e.user !== '' && !/^[0-]+$/.test(e.user);
  const named = events.filter(hasUser);
  const inWindow = <T extends { at: number }>(rows: T[]) => rows.filter((e) => e.at > now - DAY && e.at <= now);
  const recent = inWindow(named);
  const anonymous = inWindow(events).filter((e) => !hasUser(e));
  const current = usersByGroup(recent);

  // Microsoft does not document how long events are kept. A past day is complete only when the feed
  // has something older than it. Yesterday always is.
  const today = Math.floor(now / DAY) * DAY;
  const oldest = events.reduce((min, e) => Math.min(min, e.at), Infinity);
  const days = new Map<number, Record<string, number>>();
  for (let n = 1; n <= ENROLLMENT.days; n++) {
    const day = today - n * DAY;
    if (n > 1 && oldest >= day) break;
    const groups = usersByGroup(named.filter((e) => e.at >= day && e.at < day + DAY));
    days.set(day, Object.fromEntries([...groups].map(([key, users]) => [key, users.size])));
  }
  const stored = await safe(async () => {
    await savePoints(tid, 'enrollment', [...days].map(([at, data]) => ({ at, data })));
    return readPoints<unknown>(tid, 'enrollment', today - ENROLLMENT.days * DAY, today);
  });
  for (const { at, data } of stored ?? []) {
    const counts = daily.safeParse(data).data;
    if (counts && !days.has(at)) days.set(at, counts);
  }

  const large = [...current].filter(([, users]) => users.size >= ENROLLMENT.users);
  const note = anonymous.length ? ` ${anonymous.length} events without a user are not counted.` : '';
  const hint = `Platform and failure category with at least ${ENROLLMENT.users} users in 24 hours and twice the ${ENROLLMENT.days}-day median.${note}`;
  if (large.length && days.size < ENROLLMENT.minDays) {
    return { card: stored
      ? kpi(LABEL, 'n/a', 'in', 'Building history', `${large.length} groups have at least ${ENROLLMENT.users} users, but only ${days.size} of ${ENROLLMENT.minDays} days of history are available.${note}`)
      : kpi(LABEL, 'n/a', 'in', 'Incomplete', 'Earlier days could not be read from the database. Refresh the service to try again.') };
  }
  const usualOf = (key: string) => median([...days.values()].map((d) => (Object.hasOwn(d, key) ? d[key] : 0)));
  const clusters = large.flatMap(([key, users]): Omit<EnrollmentCluster, 'names'>[] => {
    const usual = usualOf(key);
    if (users.size < ENROLLMENT.factor * usual) return [];
    const rows = recent.filter((e) => e.key === key);
    const [platform, category] = JSON.parse(key) as [string, string];
    return [{
      key, platform, category, users: [...users], usual, events: rows.length, last: Math.max(...rows.map((e) => e.at)),
      reasons: [...new Set(rows.flatMap((e) => (e.failureReason?.trim() ? [e.failureReason.trim()] : [])))].slice(0, 10),
    }];
  }).sort((a, b) => b.users.length - a.users.length);

  // Each event without a user could be another person, so a group can be larger than it looks.
  const extra = new Map<string, number>();
  for (const { key } of anonymous) extra.set(key, (extra.get(key) ?? 0) + 1);
  const found = new Set(clusters.map((c) => c.key));
  const possible = [...extra].filter(([key, n]) => {
    const most = (current.get(key)?.size ?? 0) + n;
    return !found.has(key) && most >= ENROLLMENT.users && (days.size < ENROLLMENT.minDays || most >= ENROLLMENT.factor * usualOf(key));
  }).length;
  if (!clusters.length && possible) {
    return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', `${hint} They could form ${possible} more.`) };
  }

  const ids = [...new Set(clusters.flatMap((c) => c.users))].filter((id) => z.string().uuid().safeParse(id).success).slice(0, MAX_NAMES);
  const people = ids.length ? await safe(() => g.batch<any>(ids.map((id) => `/users/${id}?$select=displayName,userPrincipalName`))) : [];
  const names = new Map(ids.flatMap((id, i) => (people?.[i]?.status === 200 ? [[id, people[i].body] as const] : [])));
  const card = kpi(LABEL, `${clusters.length}${possible ? '+' : ''}`, clusters.length ? 'wn' : 'ok',
    possible ? 'Incomplete' : clusters.length ? 'Investigate' : 'Healthy', possible ? `${hint} They could form ${possible} more.` : hint);
  return {
    card: calibrate(opens(clusters.length ? { ...card, action: KPI_ACTIONS.enrollment } : card, 'enrollment-failures')),
    list: enrollmentList(clusters.map((c) => ({ ...c, names }))),
  };
}
