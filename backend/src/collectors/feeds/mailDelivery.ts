import { calibrate, KPI_ACTIONS, type Kpi } from '@hub/shared';
import { z } from 'zod';
import type { StoredList } from '../../details';
import { opens } from '../../details/core';
import { mailDeliveryList } from '../../details/feeds';
import type { Graph } from '../../graph';
import { readPoints } from '../../insights/history';
import { attempt, kpi, unread } from '../kit';
import { repeatedWarn, SIX_HOURS, storeSnapshot, type Snapshot } from './historyWarn';
import { isoSeconds, median, timeOf } from './time';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const DAY = 24 * HOUR;
const LABEL = 'Mail delivery exceptions';
const KIND = 'mail-delivery';
const MESSAGE_TRACE_APP = '8bd644d1-64a1-4d4b-ae52-2e0cbf64e373';
const TRACE_STATUSES = new Set(['pending', 'failed']);
const STUCK_MS = 30 * MINUTE;
const LOOKBACK_DAYS = 28;
const trace = z.object({
  receivedDateTime: z.string(),
  status: z.string(),
  recipientAddress: z.string().optional(),
  id: z.string().optional(),
});

export const MAIL_DELIVERY = {
  minRate: 0.02,
  minRecipients: 20,
  baselineFactor: 3,
  minBaselineDays: 14,
} as const;

function rateOf({ total, exceptions }: Snapshot) {
  return total > 0 ? exceptions / total : 0;
}

function warnNow(data: Snapshot, baseline: number) {
  return data.exceptions >= MAIL_DELIVERY.minRecipients
    && rateOf(data) >= MAIL_DELIVERY.minRate
    && (baseline <= 0 || rateOf(data) >= MAIL_DELIVERY.baselineFactor * baseline);
}

export async function mailDeliveryExceptions(g: Graph, tid: string, now: number): Promise<{ card: Kpi; list?: StoredList }> {
  const read = await attempt(async () => {
    const end = now - MINUTE;
    const start = now - 2 * HOUR;
    const filter = `receivedDateTime ge ${isoSeconds(start)} and receivedDateTime le ${isoSeconds(end)}`;
    const path = `/admin/exchange/tracing/messageTraces?$top=999&$filter=${encodeURIComponent(filter)}`;
    return trace.array().parse(await g.list<unknown>(path));
  });
  if (read.failed === 'denied') {
    return { card: unread(LABEL, read.failed, 'Needs ExchangeMessageTrace.Read.All and Microsoft message trace setup') };
  }
  if (read.failed) {
    return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', 'Message traces could not be read. An administrator may still need to create the Microsoft message trace service principal in this tenant.') };
  }
  const rows = read.data;
  if (!rows.length) {
    return { card: kpi(LABEL, 0, 'ok', 'Healthy', 'No message traces in the last two hours.') };
  }

  const exceptions = rows.filter((r) => {
    if (!TRACE_STATUSES.has(r.status.toLowerCase())) return false;
    const received = timeOf(r.receivedDateTime);
    return received > 0 && now - received >= STUCK_MS;
  });
  const recipients = new Set(
    exceptions.flatMap((r) => (r.recipientAddress && /^[^\s@]+@[^\s@]+$/.test(r.recipientAddress) ? [r.recipientAddress.toLowerCase()] : [])),
  );
  const snap: Snapshot = { total: rows.length, exceptions: recipients.size };
  const today = Math.floor(now / DAY) * DAY;
  const daily = new Map<number, Snapshot>();
  daily.set(today, snap);
  const stored = await attempt(async () => storeSnapshot(tid, KIND, now, snap, SIX_HOURS));
  if (stored.data) {
    const prior = await readPoints<Snapshot>(tid, KIND, today - LOOKBACK_DAYS * DAY, now);
    for (const { at, data } of prior) daily.set(Math.floor(at / DAY) * DAY, data);
  }
  const rates = [...daily.values()].map(rateOf).filter((r) => r > 0);
  const baseline = rates.length >= MAIL_DELIVERY.minBaselineDays ? median(rates) : 0;
  const building = rates.length < MAIL_DELIVERY.minBaselineDays && snap.exceptions > 0;
  const wouldWarn = warnNow(snap, baseline) && (stored.data ? repeatedWarn(stored.data, now, SIX_HOURS, (d) => warnNow(d, baseline)) : false);
  const hint = [
    `Pending or failed traces at least ${STUCK_MS / MINUTE} minutes old in a two-hour sample (${snap.exceptions} of ${snap.total} recipients).`,
    baseline > 0 ? `28-day median exception rate: ${(baseline * 100).toFixed(2)}%.` : 'Baseline builds over 14 days of collections.',
    `Microsoft traces require service principal ${MESSAGE_TRACE_APP} in the tenant. Limit is 100 requests per 5 minutes.`,
  ].join(' ');
  const status = wouldWarn ? 'wn' : 'ok';
  const card = kpi(LABEL, recipients.size, building ? 'in' : status, building ? 'Building history' : wouldWarn ? 'Investigate' : 'Healthy', building
    ? `${hint} Threshold review is still in calibration.`
    : hint);
  const withAction = wouldWarn ? { ...card, action: KPI_ACTIONS.mailDelivery } : card;
  return {
    card: calibrate(opens(recipients.size ? withAction : card, 'mail-delivery-exceptions')),
    list: recipients.size ? mailDeliveryList(exceptions) : undefined,
  };
}