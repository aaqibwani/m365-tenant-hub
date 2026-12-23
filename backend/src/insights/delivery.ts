import type { DeliveryResult } from '@hub/shared';
import { z } from 'zod';
import type { Graph } from '../graph';

const day = 86_400_000;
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
    return from >= now - 30 * day && from < to && to <= now && to - from <= day;
  }, 'Choose a window of up to 24 hours within the past 30 days.');

type Input = z.infer<typeof deliveryInput>;
const emailEvent = z.object({
  Timestamp: timestamp,
  InternetMessageId: messageId,
  RecipientEmailAddress: recipient,
  DeliveryAction: z.enum(['Delivered', 'Junked', 'Blocked', 'Replaced']),
});

// A Defender observation is not an Exchange transport trace or a current mailbox location.
export async function lookupDelivery(g: Graph, request: Input): Promise<DeliveryResult> {
  try {
    const input = deliveryInput.parse(request);
    const start = new Date(input.start).toISOString();
    const end = new Date(input.end).toISOString();
    const query = `EmailEvents
| where Timestamp between (datetime(${start}) .. datetime(${end}))
| where InternetMessageId == "${input.messageId}" and RecipientEmailAddress =~ "${input.recipient}"
| project Timestamp, InternetMessageId, RecipientEmailAddress, DeliveryAction
| take 2`;
    const rows = emailEvent.array().max(2).parse(await g.hunt<unknown>(query));
    if (!rows.length) return { state: 'notFound' };
    if (rows.some(row => row.InternetMessageId !== input.messageId
      || row.RecipientEmailAddress.toLowerCase() !== input.recipient.toLowerCase()
      || Date.parse(row.Timestamp) < Date.parse(start) || Date.parse(row.Timestamp) > Date.parse(end))) {
      return { state: 'unavailable' };
    }
    if (rows.length > 1) return { state: 'ambiguous' };
    return { state: 'matched', observedAt: rows[0].Timestamp, defenderAction: rows[0].DeliveryAction };
  } catch (e) {
    console.warn('delivery lookup failed', e instanceof Error ? e.name : 'UnknownError');
    return { state: 'unavailable' };
  }
}
