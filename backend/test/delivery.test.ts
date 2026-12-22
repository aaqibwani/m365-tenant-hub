import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { deliveryInput, lookupDelivery } from '../src/insights/delivery';

const input = {
  messageId: '<AbC+42/7=@example.org>', recipient: 'ops+test@example.org',
  start: '2026-06-01T10:00:00Z', end: '2026-06-01T11:00:00Z',
};
const trace = {
  id: '4451a062-48cb-e80d-e8c0-196330437ae6', messageId: input.messageId,
  receivedDateTime: '2026-06-01T10:30:00Z', recipientAddress: 'OPS+test@example.org',
  status: 'delivered', senderAddress: 'private@example.org', subject: 'Private subject',
};
const detail = {
  messageId: input.messageId, dateTime: '2026-06-01T10:30:05Z', event: 'Deliver',
  action: 'private', description: trace.senderAddress, data: '<root>private</root>',
};
const email = {
  Timestamp: '2026-06-01T10:30:04.1234567Z', InternetMessageId: input.messageId,
  RecipientEmailAddress: input.recipient, DeliveryAction: 'Delivered', Subject: trace.subject,
};
const matched = {
  state: 'matched', status: 'delivered', receivedAt: trace.receivedDateTime,
  events: [{ at: detail.dateTime, event: 'Deliver' }],
};

function mockGraph(rows: unknown[] = [trace], details: unknown[] = [detail]) {
  const list = vi.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce(details);
  const hunt = vi.fn().mockResolvedValue([email]);
  return { g: { list, hunt } as unknown as Graph, list, hunt };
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
    { start: '2026-03-01T10:00:00Z', end: '2026-03-01T11:00:00Z' },
    { start: '2026-06-01T10:00:00' }, { end: '2026-06-01T11:00:00Z) | take 5' },
    { messageId: 'abc' }, { messageId: '<abc@example.org' }, { messageId: '*@example.org' },
    { messageId: '<foo" | union EmailEvents@example.org>' }, { messageId: 'a\\b@example.org' },
    { messageId: `${'x'.repeat(513)}@example.org` }, { messageId: 'a@example.org\n' },
    { recipient: "o'connor@example.org" }, { recipient: 'foo%27@example.org' },
    { recipient: "foo@example.org' or true" }, { query: 'EmailEvents' },
  ])('rejects unsafe or out-of-scope input %j before Graph', async (change) => {
    const bad = { ...input, ...change };
    expect(deliveryInput.safeParse(bad).success).toBe(false);
    const { g, list, hunt } = mockGraph();
    expect(await lookupDelivery(g, bad, true)).toEqual({ state: 'unavailable' });
    expect(list).not.toHaveBeenCalled();
    expect(hunt).not.toHaveBeenCalled();
  });
});

describe('lookupDelivery', () => {
  it('filters the collection, scopes details to the recipient, and emits only safe event fields', async () => {
    const { g, list, hunt } = mockGraph([trace], [
      detail, { ...detail, event: 'Receive', dateTime: trace.receivedDateTime },
      { ...detail, messageId: 'other@example.org' }, { ...detail, dateTime: '2026-06-01T11:00:01Z' },
      { ...detail, recipientAddress: 'other@example.org' },
      { ...detail, event: trace.senderAddress, dateTime: input.end },
    ]);
    const result = await lookupDelivery(g, { ...input, start: '2026-06-01T15:30:00+05:30' }, false);
    const base = '/admin/exchange/tracing/messageTraces';
    const url = new URL(list.mock.calls[0][0], 'https://graph.microsoft.com');
    expect(url.pathname).toBe(base);
    expect(url.searchParams.get('$filter')).toBe(
      `receivedDateTime ge ${input.start} and receivedDateTime le ${input.end}`
      + ` and messageId eq '${input.messageId}' and recipientAddress eq '${input.recipient}'`,
    );
    expect(list).toHaveBeenNthCalledWith(2,
      `${base}/${trace.id}/getDetailsByRecipient(recipientAddress='ops%2Btest%40example.org')`);
    expect(result).toEqual({ ...matched, events: [
      { at: trace.receivedDateTime, event: 'Receive' }, ...matched.events, { at: input.end, event: 'Other' },
    ] });
    expect(hunt).not.toHaveBeenCalled();
  });

  it('rechecks the exact ID, address and time before requesting details', async () => {
    const { g, list, hunt } = mockGraph([
      { ...trace, messageId: input.messageId.toLowerCase() },
      { ...trace, recipientAddress: 'other@example.org' },
      { ...trace, receivedDateTime: '2026-06-01T09:59:59Z' },
    ]);
    expect(await lookupDelivery(g, input, true)).toEqual({ state: 'notFound' });
    expect(list).toHaveBeenCalledOnce();
    expect(hunt).not.toHaveBeenCalled();
  });

  it('suppresses ambiguous matches even when both report the same status', async () => {
    const { g, list, hunt } = mockGraph([trace, { ...trace, id: 'another' }]);
    expect(await lookupDelivery(g, input, true)).toEqual({ state: 'ambiguous' });
    expect(list).toHaveBeenCalledOnce();
    expect(hunt).not.toHaveBeenCalled();
  });

  it.each([{ id: '../messages' }, { status: trace.subject }, { receivedDateTime: 'unknown' }, { recipientAddress: undefined }])(
    'fails closed on invalid trace data %j', async (change) => {
      const { g, list } = mockGraph([{ ...trace, ...change }]);
      expect(await lookupDelivery(g, input, true)).toEqual({ state: 'unavailable' });
      expect(list).toHaveBeenCalledOnce();
    },
  );

  it.each([false, true])('hides collection errors (details: %s)', async (details) => {
    const { g, list, hunt } = mockGraph();
    list.mockReset();
    if (details) list.mockResolvedValueOnce([trace]);
    list.mockRejectedValueOnce(new Error(`page cap: ${input.recipient}`));
    expect(await lookupDelivery(g, input, true)).toEqual({ state: 'unavailable' });
    expect(hunt).not.toHaveBeenCalled();
  });

  it('uses a fixed, bounded EmailEvents query with the Internet Message-ID, never the trace ID', async () => {
    const { g, hunt } = mockGraph();
    expect(await lookupDelivery(g, input, true)).toEqual({ ...matched, defenderAction: 'Delivered' });
    expect(hunt).toHaveBeenCalledWith(`EmailEvents
| where Timestamp between (datetime(${input.start}) .. datetime(${input.end}))
| where InternetMessageId == "${input.messageId}" and RecipientEmailAddress =~ "${input.recipient}"
| project Timestamp, InternetMessageId, RecipientEmailAddress, DeliveryAction
| take 2`);
  });

  it.each([
    { rows: [] }, { rows: [email, email] }, { rows: [{ ...email, InternetMessageId: 'x@example.org' }] },
    { rows: [{ ...email, RecipientEmailAddress: 'other@example.org' }] },
    { rows: [{ ...email, Timestamp: input.start }] }, { rows: [{ ...email, DeliveryAction: trace.subject }] },
  ])('keeps the trace but suppresses unverifiable Defender context %#', async ({ rows }) => {
    const { g, hunt } = mockGraph();
    hunt.mockResolvedValueOnce(rows);
    expect(await lookupDelivery(g, input, true)).toEqual({ ...matched, defenderUnavailable: true });
  });

  it('keeps the trace on license failure, and skips hunting outside its default coverage', async () => {
    const { g, hunt } = mockGraph();
    hunt.mockRejectedValueOnce(new Error(`403 ${trace.subject}`));
    expect(await lookupDelivery(g, input, true)).toEqual({ ...matched, defenderUnavailable: true });
    vi.setSystemTime(new Date('2026-07-03T00:00:00Z'));
    const older = mockGraph();
    expect(await lookupDelivery(older.g, input, true)).toEqual({ ...matched, defenderUnavailable: true });
    expect(older.hunt).not.toHaveBeenCalled();
  });
});
