import { DETAIL_MAX_ITEMS, type Kpi, type Status } from '@hub/shared';
import type { StoredList } from '../details';
import type { Graph } from '../graph';
import { attempt, kpi, type Attempt } from './kit';

/** Unresolved items, newest first. `truncated` means that older ones were not read. */
export interface Queue { rows: any[]; truncated: boolean }

const CLOSED = new Set(['resolved', 'redirected']);

// Filtered at the source, so that items of other products or closed items do not use up the limit.
export const INCIDENT_QUEUE = "/security/incidents?$filter=status ne 'resolved' and status ne 'redirected'&$top=50";
export const alertQueue = (source: 'microsoftDefenderForOffice365' | 'dataLossPrevention') =>
  `/security/alerts_v2?$filter=serviceSource eq '${source}' and status ne 'resolved'&$top=100`;

export const readQueue = (g: Graph, path: string): Promise<Attempt<Queue>> => attempt(async () => {
  const { rows, truncated } = await g.sample<any>(path, DETAIL_MAX_ITEMS);
  return { rows: rows.filter((row) => !CLOSED.has(row?.status)), truncated };
});

/** At the limit a count is a minimum, and a zero proves nothing about the items that were not read. */
export function queueKpi(
  label: string, count: number, { truncated }: Queue, status: Status, statusText: string, hint: string,
): Kpi {
  if (!truncated) return kpi(label, count, status, statusText, hint);
  const limit = `Only the newest ${DETAIL_MAX_ITEMS.toLocaleString('en-US')} open items were read.`;
  return count
    ? kpi(label, `${count}+`, status === 'ok' ? 'in' : status, 'Incomplete', `At least this many. ${limit} ${hint}`)
    : kpi(label, 'n/a', 'in', 'Incomplete', `None found so far. ${limit}`);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Graph and this server can disagree by a little about the current time. */
const CLOCK_SKEW = 5 * MINUTE;

/** Age since creation at which an unassigned high-severity item warns. The checks use the same limits. */
export const INCIDENT_AGE = { warning: 30 * MINUTE, critical: 4 * HOUR, text: '30 minutes' } as const;
export const DLP_AGE = { warning: 4 * HOUR, critical: 24 * HOUR, text: '4 hours' } as const;
type AgeRule = typeof INCIDENT_AGE | typeof DLP_AGE;

export interface HighSeverity {
  /** Unassigned and old enough to warn. */
  due: any[];
  critical: boolean;
  /** Unassigned, but newer than the warning age. */
  fresh: number;
  assigned: number;
  /** Assignment or creation time could not be read. */
  unknown: number;
}

export function highSeverity(rows: any[], rule: AgeRule, now: number): HighSeverity {
  const found: HighSeverity = { due: [], critical: false, fresh: 0, assigned: 0, unknown: 0 };
  for (const row of rows) {
    if (row?.severity !== 'high') continue;
    const owner = row.assignedTo;
    if (typeof owner === 'string' && owner.trim()) { found.assigned++; continue; }
    const age = typeof row.createdDateTime === 'string' ? now - Date.parse(row.createdDateTime) : NaN;
    // Graph sends null for nobody. A missing field says nothing about the assignment.
    if ((owner !== null && typeof owner !== 'string') || !Number.isFinite(age) || age < -CLOCK_SKEW) found.unknown++;
    else if (age < rule.warning) found.fresh++;
    else {
      found.due.push(row);
      if (age >= rule.critical) found.critical = true;
    }
  }
  return found;
}

/**
 * Status of the card for all high-severity items. The unassigned card owns the items it counts, so
 * they do not warn here again. New ones warn here until they are old enough for that card.
 */
export const highStatus = ({ due, fresh, assigned, unknown }: HighSeverity): Status =>
  (assigned || unknown ? 'cr' : fresh ? 'wn' : due.length ? 'in' : 'ok');

const unreadable = (n: number) => `${n} high-severity ${n === 1 ? 'item has' : 'items have'} no readable assignment or creation time.`;

export function unassignedKpi(label: string, found: HighSeverity, queue: Queue, rule: AgeRule, action: string): Kpi {
  const { due, critical, fresh, unknown } = found;
  const count = due.length;
  if (unknown && !count) return kpi(label, 'n/a', 'in', 'Incomplete', unreadable(unknown));
  const card = queueKpi(label, count, queue, critical ? 'cr' : count ? 'wn' : fresh ? 'in' : 'ok',
    count ? 'Assign' : fresh ? `${fresh} new` : 'Healthy',
    `Open, high severity, without an assignee and created at least ${rule.text} ago.${fresh ? ` ${fresh} newer.` : ''}`);
  if (!count) return card;
  return { ...card, action, ...(unknown ? { value: `${count}+`, statusText: 'Incomplete', hint: `${card.hint} ${unreadable(unknown)}` } : {}) };
}

/** What the lists need: the counted rows, or nothing when the card has no count. */
export const unassignedList = ({ due, unknown }: HighSeverity): { rows?: Set<any>; notes: StoredList['notes'] } => ({
  ...(unknown && !due.length ? {} : { rows: new Set(due) }),
  notes: unknown && due.length ? [{ tag: 'unassigned', text: unreadable(unknown) }] : [],
});

export const queueNotes = ({ truncated }: Queue): StoredList['notes'] => (truncated
  ? [{ text: `Only the newest ${DETAIL_MAX_ITEMS.toLocaleString('en-US')} open items are read, so older ones are missing from this count and list.` }] : []);
