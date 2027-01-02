// Rules for the records that operators enter in the Hub. The API and demo mode both use them, and they
// run when a page is read, so a saved record counts at once and no name is stored in a snapshot.
import { calibrate, inCalibration } from './calibration';
import { KPI_ACTIONS, messageNeedsAction, type Kpi, type MessageCenterItem, type ServiceSnapshot, type Status } from './index';

const DAY = 86_400_000;
const GB = 1024 ** 3;
const SEVERITY: Record<Status, number> = { ok: 0, in: 0, wn: 1, cr: 2 };

/* Message Center changes */

export const CHANGE_STATES = { open: 'Not started', inProgress: 'In progress', done: 'Done' } as const;
export type ChangeState = keyof typeof CHANGE_STATES;

export const MESSAGE_ID = /^MC[0-9]{1,10}$/;
export const OWNER_MAX = 100;
// Invisible and direction-changing characters. Joiners and variation selectors stay allowed, because names in
// Persian, Indic, Mongolian and Japanese scripts can need them. The Mongolian vowel separator (U+180E) is allowed
// only where the script uses it: between a Mongolian letter and a final a or e.
const HIDDEN_TEXT = /(?![\u200c\u200d\u180b-\u180d\u180f\ufe00-\ufe0f\u{e0100}-\u{e01ef}]|(?<=[\u1820-\u1878][\u180b-\u180d\u180f]?)\u180e[\u1820\u1821](?![\u1820-\u1878]))[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/** An owner must be readable: a name that looks empty would clear the warning without naming anyone. */
export const isOwnerName = (name: string) => /[\p{L}\p{N}]/u.test(name) && !HIDDEN_TEXT.test(name);
export const DUE_RANGE = { min: '2020-01-01', max: '2099-12-31' } as const;
/** Days until the due date, counted in UTC calendar days. */
export const CHANGE_DAYS = { warn: 14, critical: 3 } as const;

export interface ChangeInput {
  owner: string | null;
  state: ChangeState;
  /** Calendar date, YYYY-MM-DD. */
  dueOn: string | null;
  /** The version the edit started from. 0 when there was no record. */
  expectedVersion: number;
}

export interface ChangeRecord extends Omit<ChangeInput, 'expectedVersion'> {
  messageId: string;
  version: number;
  updatedAt: string;
}

export interface ChangeItem {
  id: string;
  title: string;
  services: string[];
  microsoftDue: string;
  /** The date that counts: the earlier of Microsoft's date and the operator's date. */
  due: string;
  dueFrom: 'microsoft' | 'operator';
  daysLeft: number;
  overdue: boolean;
  /** Counted by the KPI: due within 14 days or overdue, without an owner and not done. */
  unassigned: boolean;
  record: ChangeRecord | null;
}

export interface ChangesView {
  canEdit: boolean;
  /** Why there is no list. */
  unavailable?: string;
  items: ChangeItem[];
}

export const isTeamsChange = (message: Pick<MessageCenterItem, 'services'>) => message.services.some((s) => /\bteams\b/i.test(s));

/** Nobody has taken the change, and it is not finished. */
const needsOwner = (record: ChangeRecord | null) => !isOwnerName(record?.owner ?? '') && record?.state !== 'done';

/** Teams changes in Microsoft's action window (30 days overdue or later), earliest due date first. */
export function teamsChanges(messages: MessageCenterItem[], records: ChangeRecord[], now: number): ChangeItem[] {
  const byId = new Map(records.map((r) => [r.messageId, r]));
  return messages
    .filter((m) => isTeamsChange(m) && messageNeedsAction(m, now))
    .map((m): ChangeItem => {
      const record = byId.get(m.id) ?? null;
      const microsoft = Date.parse(m.actionRequiredByDateTime!);
      // An operator's date lasts until the end of that day. It can bring the deadline forward, never push it back.
      const operator = record?.dueOn ? Date.parse(`${record.dueOn}T23:59:59.999Z`) : Infinity;
      const at = Math.min(microsoft, operator);
      const daysLeft = Math.floor(at / DAY) - Math.floor(now / DAY);
      return {
        id: m.id, title: m.title, services: m.services,
        microsoftDue: new Date(microsoft).toISOString(), due: new Date(at).toISOString(),
        dueFrom: operator < microsoft ? 'operator' : 'microsoft', daysLeft, overdue: at <= now,
        unassigned: needsOwner(record) && daysLeft <= CHANGE_DAYS.warn,
        record,
      };
    })
    .sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
}

export const CHANGES_LABEL = 'Unassigned upcoming changes';
export const MESSAGES_LABEL = 'Message center changes needing action';
/** Marks the one refusal that loading the latest values can solve. */
export const EDIT_CONFLICT = 'edit_conflict';

/** The form after a save. What was typed while the save ran stays, and the next save starts from the saved version. */
export function afterSave<T extends { expectedVersion: number }>(current: T, sent: T, saved: T): T {
  const edited = (Object.keys(sent) as (keyof T)[]).some((k) => k !== 'expectedVersion' && current[k] !== sent[k]);
  return edited ? { ...current, expectedVersion: saved.expectedVersion } : saved;
}

export const RECORDS_UNREAD = 'The records entered in the Hub could not be read. Check the database grants for migration 006, then reload the page.';

const card = (label: string, value: string, status: Status, statusText: string, hint: string): Kpi => ({ label, value, status, statusText, hint });

/** Null `records` means that they could not be read. */
function changesKpi(snapshot: ServiceSnapshot, source: Kpi | undefined, records: ChangeRecord[] | null, now: number): Kpi {
  const { healthItems } = snapshot;
  if (!healthItems || healthItems.messagesUnavailable || !source || source.value === 'n/a') {
    return card(CHANGES_LABEL, 'n/a', 'in', source?.value === 'n/a' ? source.statusText : 'No data',
      healthItems?.messagesUnavailable ?? 'Message Center has not been read yet. Refresh the service.');
  }
  if (!records) return card(CHANGES_LABEL, 'n/a', 'in', 'Incomplete', RECORDS_UNREAD);
  const found = teamsChanges(healthItems.messages, records, now).filter((c) => c.unassigned);
  const overdue = found.filter((c) => c.overdue).length;
  const urgent = found.filter((c) => c.overdue || c.daysLeft <= CHANGE_DAYS.critical).length;
  return calibrate({
    ...card(CHANGES_LABEL, String(found.length), urgent ? 'cr' : found.length ? 'wn' : 'ok',
      overdue ? `${overdue} overdue` : urgent ? `${urgent} within 3 days` : found.length ? 'Assign owner' : 'Healthy',
      `Teams changes due within ${CHANGE_DAYS.warn} days or up to 30 days overdue, without an owner and not marked as done. The earlier of Microsoft's date and the date entered in the Hub applies.`),
    listKey: 'health-unassigned-changes',
    ...(found.length ? { action: KPI_ACTIONS.changes } : {}),
  });
}

/** Adds the ownership card after the Message Center card. Once it may warn, the older card warns only about what this one leaves out. */
export function withChangesKpi(snapshot: ServiceSnapshot, records: ChangeRecord[] | null, now: number): ServiceSnapshot {
  if (snapshot.error || !snapshot.kpis.length) return snapshot;
  const at = snapshot.kpis.findIndex((k) => k.label === MESSAGES_LABEL);
  const source = snapshot.kpis[at];
  const added = changesKpi(snapshot, source, records, now);
  const kpis = [...snapshot.kpis];
  if (source && added.value !== 'n/a' && !inCalibration(CHANGES_LABEL)) {
    const { messages } = snapshot.healthItems!;
    const others = messages.some((m) => messageNeedsAction(m, now) && !isTeamsChange(m))
      || teamsChanges(messages, records ?? [], now).some((c) => !c.unassigned && needsOwner(c.record));
    kpis[at] = {
      ...source, hint: `${source.hint}. Warns about services other than Teams, and about Teams changes without an owner due in more than ${CHANGE_DAYS.warn} days. Earlier ones have their own card`,
      ...(source.status === 'wn' && !others ? { status: 'in' as const } : {}),
    };
  }
  kpis.splice(at < 0 ? kpis.length : at + 1, 0, added);
  return { ...snapshot, kpis };
}

/* SharePoint storage */

/** Opens the capacity panel. It is not a list, and it opens without a number so that one can be entered. */
export const STORAGE_PANEL = 'storage-capacity';
export const STORAGE_LABEL = 'SharePoint storage runway';
/** Binary units, as in the SharePoint admin center: 1 TB = 1,024 GB. */
export const GB_PER_TB = 1024;
export const CAPACITY_GB = { min: 1, max: 100 * 1024 * 1024 } as const;
export const STORAGE_RULES = {
  windowDays: 28, recentDays: 7, minDates: 21, confirmDays: 90, reportDays: 7,
  warn: { days: 90, percent: 10 }, critical: { days: 30, percent: 5 },
} as const;

/** Total storage of all sites per report date, oldest first. */
export interface StoragePool {
  points: { day: string; bytes: number }[];
  /** Why there is no current total. */
  reason?: string;
}

/** Enabled seats per product that includes SharePoint, by SKU ID. */
export type LicenseBasis = Record<string, number>;

export interface CapacityInput { capacityGb: number; expectedVersion: number }

export interface CapacityRecord {
  capacityGb: number;
  confirmedAt: string;
  /** Null when the licenses could not be read at confirmation. */
  licenses: LicenseBasis | null;
  version: number;
}

/** Typical day, whole window, or the last week. */
export type GrowthBasis = 'median' | 'net' | 'recent';

export interface StorageFacts {
  /** The capacity was confirmed earlier and may no longer apply, so no free space is derived from it. */
  confirmAgain?: boolean;
  usedGb?: number;
  reportDay?: string;
  dates?: number;
  /** Growth per day used for the runway: the highest of three rates. Left out until there are enough dates. */
  growthGb?: number;
  growthFrom?: GrowthBasis;
  freeGb?: number;
  freePercent?: number;
  runwayDays?: number;
}

export interface StorageView {
  canEdit: boolean;
  kpi: Kpi;
  facts: StorageFacts;
  capacity: Omit<CapacityRecord, 'licenses'> | null;
  /** Why the capacity could not be read. An edit would start from the wrong version. */
  unavailable?: string;
}

const sameLicenses = (a: LicenseBasis, b: LicenseBasis) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
};

interface Check { dates: number; growth: number | null; from?: GrowthBasis; median: number; free: number; percent: number; days: number | null; severity: Status }

/** One report date judged on its own 28 days. `age` is the days since the newest report. */
function checkStorage(points: StoragePool['points'], index: number, capacity: number, age: number): Check {
  const at = Date.parse(points[index].day);
  const window = points.slice(0, index + 1).filter((p) => at - Date.parse(p.day) < STORAGE_RULES.windowDays * DAY);
  const rates = window.slice(1)
    .map((p, i) => (p.bytes - window[i].bytes) / ((Date.parse(p.day) - Date.parse(window[i].day)) / DAY))
    .sort((a, b) => a - b);
  const mid = Math.floor(rates.length / 2);
  const enough = window.length >= STORAGE_RULES.minDates;
  // Flat and falling days count too. The median alone misses storage that grows in bursts or only recently,
  // so the net growth over the window and over the last week count as well, and the highest rate applies.
  const median = !enough ? 0 : rates.length % 2 ? rates[mid] : (rates[mid - 1] + rates[mid]) / 2;
  const since = (start: StoragePool['points'][number]) => (points[index].bytes - start.bytes) / ((at - Date.parse(start.day)) / DAY);
  let growth: number | null = null;
  let from: GrowthBasis | undefined;
  if (enough) {
    // With a gap in the reports, the recent rate starts at the last date before it.
    const weekAgo = window.filter((p) => at - Date.parse(p.day) >= STORAGE_RULES.recentDays * DAY).at(-1)!;
    const all: [GrowthBasis, number][] = [['median', median], ['net', since(window[0])], ['recent', since(weekAgo)]];
    [from, growth] = all.reduce((a, b) => (b[1] > a[1] ? b : a));
  }
  const free = capacity - points[index].bytes;
  const percent = (100 * free) / capacity;
  const days = growth !== null && growth > 0 ? Math.max(0, Math.floor(free / growth - age)) : null;
  const below = (limit: { days: number; percent: number }) => percent < limit.percent || (days !== null && days < limit.days);
  return {
    dates: window.length, growth, from, median, free, percent, days,
    severity: below(STORAGE_RULES.critical) ? 'cr' : below(STORAGE_RULES.warn) ? 'wn' : 'ok',
  };
}

const gb = (bytes: number) => bytes / GB;

const GROWTH_TEXT: Record<GrowthBasis, string> = {
  median: 'median daily growth', net: `average growth over ${STORAGE_RULES.windowDays} days`, recent: `average growth over the last ${STORAGE_RULES.recentDays} days`,
};

/** `licenses` is the current basis, or null when it is not known. */
export function assessStorage(
  pool: StoragePool | undefined, record: CapacityRecord | null | undefined, licenses: LicenseBasis | null, now: number,
): { kpi: Kpi; facts: StorageFacts } {
  const points = pool?.points ?? [];
  const latest = points.at(-1);
  const facts: StorageFacts = latest ? { usedGb: gb(latest.bytes), reportDay: latest.day } : {};
  const result = (value: string, status: Status, statusText: string, hint: string) => ({
    kpi: calibrate({
      ...card(STORAGE_LABEL, value, status, statusText, hint), listKey: STORAGE_PANEL,
      ...(status === 'wn' || status === 'cr' ? { action: KPI_ACTIONS.storage } : {}),
    }),
    facts,
  });
  const none = (statusText: string, hint: string) => result('n/a', 'in', statusText, hint);

  // Undefined means that the record could not be read, null that there is none.
  if (record === undefined) return none('Incomplete', RECORDS_UNREAD);
  if (!record) return none('Confirm capacity', 'Microsoft does not report the total SharePoint storage through Graph. A Hub operator needs to enter it from the SharePoint admin center.');
  const confirmedFor = now - Date.parse(record.confirmedAt);
  const again = !(confirmedFor <= STORAGE_RULES.confirmDays * DAY)
    ? `The capacity was confirmed more than ${STORAGE_RULES.confirmDays} days ago. A Hub operator needs to check and confirm it again.`
    : licenses && record.licenses && !sameLicenses(licenses, record.licenses)
      ? 'The licenses that include SharePoint changed after the capacity was confirmed, which can change the storage that Microsoft provides. A Hub operator needs to confirm it again.'
      : undefined;
  if (again) facts.confirmAgain = true;
  const age = latest ? (now - Date.parse(latest.day)) / DAY : NaN;
  const measured = latest && !pool?.reason && age >= 0 && age <= STORAGE_RULES.reportDays;
  if (again && !measured) return none('Confirm again', again);
  if (!latest || pool?.reason) return none('No data', pool?.reason ?? 'Storage has not been measured yet. Refresh the service.');
  if (!measured) return none('Delayed', `The SharePoint usage report is more than ${STORAGE_RULES.reportDays} days old.`);

  const capacity = record.capacityGb * GB;
  const last = points.length - 1;
  const current = checkStorage(points, last, capacity, age);
  // Two checks are the two newest report dates. Collections in between read the same report again.
  const close = last > 0 && Date.parse(latest.day) - Date.parse(points[last - 1].day) <= STORAGE_RULES.reportDays * DAY;
  const before: Status = close ? checkStorage(points, last - 1, capacity, age).severity : 'ok';
  const severity = SEVERITY[before] < SEVERITY[current.severity] ? before : current.severity;
  if (again) {
    // No number, because the old capacity may be wrong. A warning it already gave must not disappear though.
    return severity === 'ok' ? none('Confirm again', again)
      : result('n/a', severity, 'Low space, confirm again', `${again} Space was low against the earlier confirmed capacity, so this warning stays until then.`);
  }
  Object.assign(facts, {
    dates: current.dates, freeGb: gb(current.free), freePercent: current.percent,
    ...(current.growth === null ? {} : { growthGb: gb(current.growth), growthFrom: current.from }),
    ...(current.days === null ? {} : { runwayDays: current.days }),
  } satisfies StorageFacts);

  const free = `${Math.max(0, Math.floor(current.percent * 10) / 10)}% free`;
  const hint = [
    `${free} of the confirmed capacity, from the ${latest.day} usage report.`,
    current.growth === null ? `A runway needs ${STORAGE_RULES.minDates} report dates in ${STORAGE_RULES.windowDays} days; there are ${current.dates}.`
      : current.days === null ? 'No positive growth, so no runway is estimated.' : `The runway uses the ${GROWTH_TEXT[current.from!]}, the highest of three rates, and counts from today.`,
    'Warns below 90 days or 10% free in two consecutive reports, and is critical below 30 days or 5% free.',
  ].join(' ');
  const value = current.days === null ? free : current.days > 365 ? '>365 days' : `${current.days} ${current.days === 1 ? 'day' : 'days'}`;
  if (severity !== 'ok') {
    return result(value, severity, current.free < 0 ? 'Over capacity' : current.days === null ? 'Low space' : free, hint);
  }
  if (current.severity !== 'ok') return result(value, 'in', 'Not confirmed yet', `${hint} Only the newest report is below a limit so far.`);
  if (current.growth === null) return none('Building history', hint);
  if (current.growth > 0 && current.median <= 0) {
    return result(value, 'in', 'Uneven growth', `${hint} Storage does not grow on a typical day, but it grew overall or in the last week, so the runway is uncertain.`);
  }
  if (!licenses || !record.licenses) {
    return result(value, 'in', 'Licenses unknown', `${hint} ${record.licenses ? 'Current licenses could not be read' : 'Licenses could not be read when the capacity was confirmed'}, so a license change would go unnoticed.${record.licenses ? '' : ' Confirm the capacity again.'}`);
  }
  return result(value, 'ok', 'Healthy', hint);
}

/** Adds the runway card after the storage total. Undefined `record` means that it could not be read. */
export function withStorageKpi(
  snapshot: ServiceSnapshot, record: CapacityRecord | null | undefined, licenses: LicenseBasis | null, now: number,
): ServiceSnapshot {
  if (snapshot.error || !snapshot.kpis.length) return snapshot;
  const at = snapshot.kpis.findIndex((k) => k.label === 'Total storage used');
  const kpis = [...snapshot.kpis];
  kpis.splice(at < 0 ? kpis.length : at + 1, 0, assessStorage(snapshot.storagePool, record, licenses, now).kpi);
  return { ...snapshot, kpis };
}
