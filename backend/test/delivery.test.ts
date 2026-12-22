import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { deliveryInput, lookupDelivery } from '../src/insights/delivery';

const input = {
  messageId: '<AbC+42/7=@example.org>', recipient: 'ops+test@example.org',
  start: '2026-06-01T10:00:00Z', end: '2026-06-01T11:00:00Z',
};
const email = {
  Timestamp: '2026-06-01T10:30:04.1234567Z', InternetMessageId: input.messageId,
  RecipientEmailAddress: input.recipient.toUpperCase(), DeliveryAction: 'Delivered', Subject: 'Private subject',
};

function mockGraph(rows: unknown[] = [email]) {
  const hunt = vi.fn().mockResolvedValue(rows);
  return { g: { hunt } as unknown as Graph, hunt };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-02T10:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('deliveryInput', () => {
  it('accepts up to 24 hours, including UTC offsets and milliseconds', () => {
    expect(deliveryInput.safeParse({
      ...input, start: '2026-06-01T15:30:00+05:30', end: '2026-06-02T10:00:00.000Z',
    }).success).toBe(true);
  });

  it.each([
    { start: input.end }, { end: input.start }, { start: '2026-06-01T12:00:00Z' },
    { start: '2026-05-31T10:59:59.999Z' }, { end: '2026-06-02T10:00:00.001Z' },
    { start: '2026-05-03T09:59:59Z', end: '2026-05-03T11:00:00Z' },
    { start: '2026-06-01T10:00:00' }, { end: '2026-06-01T11:00:00Z) | take 5' },
    { messageId: 'abc' }, { messageId: '<abc@example.org' }, { messageId: '*@example.org' },
    { messageId: '<foo" | union EmailEvents@example.org>' }, { messageId: 'a\\b@example.org' },
    { messageId: `${'x'.repeat(513)}@example.org` }, { messageId: 'a@example.org\n' },
    { recipient: "o'connor@example.org" }, { recipient: 'foo%27@example.org' },
    { recipient: "foo@example.org' or true" }, { query: 'EmailEvents' },
  ])('rejects unsafe or out-of-scope input %j before Graph', async (change) => {
    const bad = { ...input, ...change };
    expect(deliveryInput.safeParse(bad).success).toBe(false);
    const { g, hunt } = mockGraph();
    expect(await lookupDelivery(g, bad)).toEqual({ state: 'unavailable' });
    expect(hunt).not.toHaveBeenCalled();
  });
});

describe('Defender delivery lookup', () => {
  it('queries only Graph EmailEvents and returns a bounded observation without mail content', async () => {
    const { g, hunt } = mockGraph();
    expect(await lookupDelivery(g, { ...input, start: '2026-06-01T15:30:00+05:30' }))
      .toEqual({ state: 'matched', observedAt: email.Timestamp, defenderAction: 'Delivered' });
    expect(hunt).toHaveBeenCalledTimes(1);
    expect(hunt).toHaveBeenCalledWith(`EmailEvents
| where Timestamp between (datetime(2026-06-01T10:00:00.000Z) .. datetime(2026-06-01T11:00:00.000Z))
| where InternetMessageId == "${input.messageId}" and RecipientEmailAddress =~ "${input.recipient}"
| project Timestamp, InternetMessageId, RecipientEmailAddress, DeliveryAction
| take 2`);
  });

  it('separates missing and ambiguous observations from denied access', async () => {
    expect(await lookupDelivery(mockGraph([]).g, input)).toEqual({ state: 'notFound' });
    expect(await lookupDelivery(mockGraph([email, email]).g, input)).toEqual({ state: 'ambiguous' });
    const { g, hunt } = mockGraph();
    hunt.mockRejectedValueOnce(new Error(`Graph 403 ${input.recipient}`));
    expect(await lookupDelivery(g, input)).toEqual({ state: 'unavailable' });
  });

  it.each([
    { InternetMessageId: input.messageId.toLowerCase() }, { RecipientEmailAddress: 'other@example.org' },
    { Timestamp: '2026-06-01T11:00:01Z' }, { Timestamp: 'invalid' }, { DeliveryAction: email.Subject },
  ])('suppresses unverifiable event %#', async change => {
    expect(await lookupDelivery(mockGraph([{ ...email, ...change }]).g, input)).toEqual({ state: 'unavailable' });
  });
});
