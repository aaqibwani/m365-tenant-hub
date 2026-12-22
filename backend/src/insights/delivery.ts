import type { DeliveryResult } from '@hub/shared';
import { z } from 'zod';
import type { Graph } from '../graph';

const day = 86_400_000;
const traces = '/admin/exchange/tracing/messageTraces';
// A conservative subset of Message-ID and SMTP syntax. Neither literal may
// contain quotes, escapes, wildcards, controls or query delimiters.
const messageId = z.string().max(512).refine((value) => {
  const id = value.startsWith('<') && value.endsWith('>') ? value.slice(1, -1) : value;
  return /^[a-zA-Z0-9._+=/-]+@[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(id);
});
const recipient = z.string().max(254).email().regex(/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/);
const timestamp = z.string().max(35).datetime({ offset: true }).refine((s) => Number.isFinite(Date.parse(s)));
const bound = timestamp.refine((s) => /T\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(s));

export const deliveryInput = z.object({ messageId, recipient, start: bound, end: bound }).strict()
  .refine(({ start, end }) => {
    const from = Date.parse(start);
    const to = Date.parse(end);
    const now = Date.now();
    return from >= now - 90 * day && from < to && to <= now && to - from <= day;
  }, 'Choose a window of up to 24 hours within the past 90 days.');

type Input = z.infer<typeof deliveryInput>;
const traceRow = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  messageId,
  recipientAddress: recipient,
  receivedDateTime: timestamp,
  status: z.enum(['gettingStatus', 'pending', 'failed', 'delivered', 'expanded', 'quarantined',
    'filteredAsSpam', 'unknownFutureValue', 'recalled']),
});

// Graph's event field is free text. Never echo descriptions, actions, data
// or unrecognized event strings: they can include addresses or mail content.
const events = new Set(['Receive', 'Send', 'Deliver', 'Fail', 'Defer', 'Expand', 'Transfer',
  'Resolve', 'Redirect', 'Drop', 'Submit', 'Spam', 'Malware', 'Transport rule']);
// getDetailsByRecipient scopes the collection by address; individual events
// normally only carry the Message-ID. Check any returned address as well.
const detailRow = z.object({
  messageId, dateTime: timestamp, event: z.string().min(1), recipientAddress: recipient.optional(),
});
const emailEvent = z.object({
  Timestamp: timestamp,
  InternetMessageId: messageId,
  RecipientEmailAddress: recipient,
  DeliveryAction: z.enum(['Delivered', 'Junked', 'Blocked', 'Replaced']),
});

function matches(input: Input, id: string, at: string, address?: string) {
  return id === input.messageId && (address === undefined || address.toLowerCase() === input.recipient.toLowerCase())
    && Date.parse(at) >= Date.parse(input.start) && Date.parse(at) <= Date.parse(input.end);
}

async function defenderContext(g: Graph, input: Input, receivedAt: string) {
  const unavailable = { defenderUnavailable: true };
  // runHuntingQuery defaults to 30 days. Don't infer uniqueness from partial coverage.
  if (Date.parse(input.start) < Date.now() - 30 * day) return unavailable;
  const query = `EmailEvents
| where Timestamp between (datetime(${input.start}) .. datetime(${input.end}))
| where InternetMessageId == "${input.messageId}" and RecipientEmailAddress =~ "${input.recipient}"
| project Timestamp, InternetMessageId, RecipientEmailAddress, DeliveryAction
| take 2`;
  try {
    const [row] = emailEvent.array().length(1).parse(await g.hunt<unknown>(query));
    if (!matches(input, row.InternetMessageId, row.Timestamp, row.RecipientEmailAddress)) return unavailable;
    // Even a unique row in the operator's window may be a reused Message-ID.
    if (Math.abs(Date.parse(row.Timestamp) - Date.parse(receivedAt)) > 5 * 60_000) return unavailable;
    return { defenderAction: row.DeliveryAction };
  } catch {
    return unavailable;
  }
}

export async function lookupDelivery(g: Graph, input: Input, defender: boolean): Promise<DeliveryResult> {
  try {
    const checked = deliveryInput.parse(input);
    const start = new Date(checked.start).toISOString().replace('.000Z', 'Z');
    const end = new Date(checked.end).toISOString().replace('.000Z', 'Z');
    const scope = { ...checked, start, end };
    const filter = `receivedDateTime ge ${start} and receivedDateTime le ${end}`
      + ` and messageId eq '${scope.messageId}' and recipientAddress eq '${scope.recipient}'`;
    const rows = traceRow.array().parse(await g.list<unknown>(`${traces}?$filter=${encodeURIComponent(filter)}`));
    const hits = rows.filter((r) => matches(scope, r.messageId, r.receivedDateTime, r.recipientAddress));
    if (hits.length === 0) return { state: 'notFound' };
    if (hits.length > 1) return { state: 'ambiguous' };

    const { id, status, receivedDateTime: receivedAt } = hits[0];
    const path = `${traces}/${id}/getDetailsByRecipient(recipientAddress='${encodeURIComponent(scope.recipient)}')`;
    const details = detailRow.array().parse(await g.list<unknown>(path));
    return {
      state: 'matched', status, receivedAt,
      events: details
        .filter((d) => matches(scope, d.messageId, d.dateTime, d.recipientAddress))
        .map(({ dateTime: at, event }) => ({ at, event: events.has(event) ? event : 'Other' }))
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
      ...(defender === true ? await defenderContext(g, scope, receivedAt) : {}),
    };
  } catch {
    return { state: 'unavailable' };
  }
}
