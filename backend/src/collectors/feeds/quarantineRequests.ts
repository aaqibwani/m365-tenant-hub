import { calibrate, KPI_ACTIONS, type Kpi } from '@hub/shared';
import { z } from 'zod';
import type { StoredList } from '../../details';
import { opens } from '../../details/core';
import { quarantineRequestList } from '../../details/feeds';
import { ExchangeError, exchangeFor } from '../../exchange/client';
import { attempt, kpi, unread } from '../kit';
import { timeOf } from './time';

const HOUR = 3_600_000;
const LABEL = 'Pending quarantine release requests';
const WAIT_MS = 4 * HOUR;
const EXPIRE_SOON_MS = 24 * HOUR;

const field = (row: Record<string, unknown>, name: string) => {
  const key = Object.keys(row).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : row[key];
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function pendingQuarantineRequests(tid: string, now: number): Promise<{ card: Kpi; list?: StoredList }> {
  if (!z.string().uuid().safeParse(tid).success) {
    return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', 'Quarantine requests could not be evaluated for this tenant.') };
  }
  const exchange = exchangeFor(tid);
  const held = await attempt(() => exchange.hasAppRole());
  if (held.failed || !held.data) {
    return { card: unread(LABEL, held.failed ?? 'denied', 'Needs Exchange.ManageAsApp and an Exchange or Entra role that allows Get-QuarantineMessage') };
  }
  const read = await exchangeAttempt(() => exchange.quarantineRequested());
  if (read.failed) {
    return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', 'Quarantine messages could not be read. If access was just granted, wait for propagation and refresh.') };
  }
  if (read.data.warned) {
    return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', 'Exchange reported that some rows may be missing. Refresh later before acting on the count.') };
  }
  const rows = read.data.rows.filter((r) => {
    const status = field(r, 'ReleaseStatus');
    return typeof status === 'string' && same(status, 'Requested');
  });
  const waiting = rows.filter((r) => {
    const expires = timeOf(field(r, 'Expires'));
    return expires > now && expires - now <= EXPIRE_SOON_MS;
  });
  const longWaiting = rows.filter((r) => {
    const received = timeOf(field(r, 'ReceivedTime'));
    return received > 0 && now - received >= WAIT_MS;
  });
  const count = rows.length;
  const wouldWarn = waiting.length > 0 || longWaiting.length >= 5;
  const hint = [
    `${count} release request(s) waiting. Warns when at least 5 waited four hours or any expires within 24 hours.`,
    'Microsoft Entra Security Reader on the enterprise app is the documented read path for apps. The Hub never releases messages.',
  ].join(' ');
  const card = kpi(LABEL, count, wouldWarn ? 'wn' : 'ok', wouldWarn ? 'Review' : 'Healthy', hint);
  return {
    card: calibrate(opens(count ? { ...card, action: KPI_ACTIONS.quarantineRequests } : card, 'quarantine-release-requests')),
    list: count ? quarantineRequestList(rows, now) : undefined,
  };
}

/** Maps Exchange failures to attempt-style results for the collector. */
export function exchangeAttempt<T>(fn: () => Promise<T>): Promise<{ data: T; failed?: undefined } | { data: null; failed: 'denied' | 'incomplete' }> {
  return fn().then((data) => ({ data })).catch((e) => {
    const status = e instanceof ExchangeError ? e.status : undefined;
    const denied = status === 401 || status === 403;
    return { data: null, failed: denied ? 'denied' : 'incomplete' };
  });
}