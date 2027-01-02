import { calibrate, KPI_ACTIONS, type Kpi } from '@hub/shared';
import { z } from 'zod';
import type { StoredList } from '../../details';
import { opens } from '../../details/core';
import { directRoutingList } from '../../details/feeds';
import type { Graph } from '../../graph';
import { attempt, kpi, unread } from '../kit';
import { repeatedWarn, SIX_HOURS, storeSnapshot, type Snapshot } from './historyWarn';
import { isoSeconds, timeOf } from './time';

const DAY = 86_400_000;
const LABEL = 'Direct Routing failures';
const KIND = 'direct-routing';
const call = z.object({
  finalSipCode: z.number().int().optional(),
  trunkFullyQualifiedDomainName: z.string().optional(),
  callType: z.string().optional(),
  successfulCall: z.boolean().optional(),
  inviteDateTime: z.string().optional(),
});

function bucket(row: z.infer<typeof call>) {
  const trunk = row.trunkFullyQualifiedDomainName?.trim() || 'Unknown trunk';
  const direction = row.callType?.trim() || 'Unknown direction';
  return `${trunk} · ${direction}`;
}

function snapshotOf(rows: z.infer<typeof call>[]): Snapshot {
  const failures = rows.filter((r) => {
    const code = r.finalSipCode ?? 0;
    return code >= 500 && code < 600;
  });
  return { total: rows.length, failures: failures.length };
}

function warnNow(data: Snapshot) {
  return data.total >= 100 && data.failures >= 5 && data.failures / data.total >= 0.03;
}

export async function directRoutingFailures(g: Graph, tid: string, now: number): Promise<{ card: Kpi; list?: StoredList }> {
  const range = `fromDateTime=${isoSeconds(now - DAY)},toDateTime=${isoSeconds(now)}`;
  const read = await attempt(async () => call.array().parse(
    await g.list<unknown>(`/communications/callRecords/getDirectRoutingCalls(${range})`),
  ));
  if (read.failed === 'denied') {
    return { card: unread(LABEL, read.failed, 'Needs CallRecord-PstnCalls.Read.All or CallRecords.Read.All when Direct Routing is in use') };
  }
  if (read.failed) return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', 'Direct Routing logs could not be read.') };
  if (!read.data.length) {
    return { card: kpi(LABEL, 0, 'ok', 'Healthy', 'No Direct Routing calls in the last 24 hours.') };
  }
  const failed = read.data.filter((r) => {
    const code = r.finalSipCode ?? 0;
    return code >= 500 && code < 600 && timeOf(r.inviteDateTime) > now - DAY;
  });
  const snap = snapshotOf(read.data);
  const stored = await attempt(() => storeSnapshot(tid, KIND, now, snap, SIX_HOURS));
  const wouldWarn = warnNow(snap) && (stored.data ? repeatedWarn(stored.data, now, SIX_HOURS, warnNow) : false);
  const hint = 'SIP 5xx results in the last 24 hours. Warns from 3% with at least five failures in 100 attempts, twice six hours apart.';
  const card = kpi(LABEL, snap.failures, wouldWarn ? 'wn' : 'ok', wouldWarn ? 'Investigate' : snap.failures ? 'Review' : 'Healthy', hint);
  const grouped = new Map<string, typeof failed>();
  for (const row of failed) {
    const key = bucket(row);
    grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }
  return {
    card: calibrate(opens(snap.failures ? { ...card, action: KPI_ACTIONS.directRouting } : card, 'direct-routing-failures')),
    list: snap.failures ? directRoutingList(failed, grouped) : undefined,
  };
}