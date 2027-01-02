import { KPI_ACTIONS, type Kpi } from '@hub/shared';
import type { StoredList } from '../details';
import { opens } from '../details/core';
import { expiringApps, type ExpiringApp } from '../details/users';
import { kpi, unread, type Attempt } from './kit';

export const APP_EXPIRY = { warn: 30, critical: 7 } as const;
const DAY = 86_400_000;
const LABEL = 'Apps approaching credential expiry';

const time = (value: unknown) => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};

/**
 * When an app runs out of valid credentials, counting a later credential only if it starts before the
 * earlier ones end. `end` is undefined when nothing is known to be valid now. `ends` has every known later end.
 */
export function credentialCoverage(app: any, now: number): { end?: number; type?: string; ends: number[]; unknown: boolean } {
  const secrets = Array.isArray(app?.passwordCredentials) ? app.passwordCredentials : null;
  const keys = Array.isArray(app?.keyCredentials) ? app.keyCredentials : null;
  let unknown = !secrets && !keys;
  const ends: number[] = [];
  const periods: { start: number; end: number; type: string }[] = [];
  for (const [type, rows] of [['Secret', secrets ?? []], ['Certificate', keys ?? []]] as const) {
    for (const c of rows) {
      // A token encryption key does not sign the app in.
      if (type === 'Certificate' && typeof c?.usage === 'string' && c.usage.toLowerCase() === 'encrypt') continue;
      const end = time(c?.endDateTime);
      const start = c?.startDateTime === undefined || c?.startDateTime === null ? -Infinity : time(c.startDateTime);
      if (end !== null && end > now) ends.push(end);
      if (end === null || start === null) unknown = true;
      else if (end > now) periods.push({ start, end, type });
    }
  }
  let end: number | undefined;
  let type: string | undefined;
  for (const p of periods.sort((a, b) => a.start - b.start)) {
    if (p.start > (end ?? now)) break;
    if (end === undefined || p.end > end) ({ end, type } = p);
  }
  return { end, type, ends, unknown };
}

/** `unclear`: apps with a credential that expires soon, where an unreadable date hides whether another one stays valid. */
export function appExpiry(read: Attempt<any[]>, now: number): { card: Kpi; list?: StoredList; unclear: number } {
  if (read.failed) return { card: unread(LABEL, read.failed, 'Needs Application.Read.All'), unclear: 0 };
  const due: ExpiringApp[] = [];
  let unknown = 0;
  let unclear = 0;
  const daysTo = (end: number) => Math.ceil((end - now) / DAY);
  for (const app of read.data) {
    const c = credentialCoverage(app, now);
    const left = c.end === undefined ? undefined : daysTo(c.end);
    if (left !== undefined && left > APP_EXPIRY.warn) continue;
    // The unreadable credential could be the one that keeps the app working.
    if (c.unknown) {
      unknown++;
      if (c.ends.some((end) => daysTo(end) <= APP_EXPIRY.warn)) unclear++;
    } else if (c.end !== undefined && left !== undefined) due.push({ appId: app.id, app: app.displayName, type: c.type!, end: c.end, left });
  }
  due.sort((a, b) => a.end - b.end);
  const urgent = due.filter(({ left }) => left <= APP_EXPIRY.critical).length;
  const hint = `Apps whose last valid secret or certificate expires within ${APP_EXPIRY.warn} days. Critical within ${APP_EXPIRY.critical} days. Federated credentials are not checked.`
    + (unknown ? ` ${unknown} apps have credentials with unreadable dates.` : '');
  if (!due.length && unknown) return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', hint), unclear };
  const card = kpi(LABEL, `${due.length}${unknown ? '+' : ''}`, urgent ? 'cr' : due.length ? 'wn' : 'ok',
    unknown ? 'Incomplete' : urgent ? `${urgent} within 7 days` : due.length ? 'Rotate' : 'Healthy', hint);
  return { card: opens(due.length ? { ...card, action: KPI_ACTIONS.appExpiry } : card, 'apps-expiring'), list: expiringApps(due), unclear };
}
