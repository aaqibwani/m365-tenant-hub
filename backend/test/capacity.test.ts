import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { capacity } from '../src/insights/capacity';
import { readPoints, savePoints } from '../src/insights/history';

const stored = new Map<string, Map<number, unknown>>();
vi.mock('../src/insights/history', () => ({
  deviceKey: (tid: string, id: string) => createHash('sha256').update(`${tid}:${id}`).digest('hex'),
  savePoints: vi.fn(async (tid: string, kind: string, points: { at: number; data: unknown }[]) => {
    const key = `${tid}/${kind}`;
    const series = stored.get(key) ?? new Map<number, unknown>();
    for (const { at, data } of points) series.set(at, data);
    stored.set(key, series);
  }),
  readPoints: vi.fn(async (tid: string, kind: string, since: number, before: number) =>
    Array.from(stored.get(`${tid}/${kind}`) ?? [])
      .filter(([at]) => at >= since && at < before)
      .sort(([a], [b]) => a - b)
      .map(([at, data]) => ({ at, data }))),
}));

const DAY = 86_400_000;
const time = (day: number) => Date.UTC(2026, 11, 1) + day * DAY;
const date = (day: number) => new Date(time(day)).toISOString().slice(0, 10);
const mailbox = (day: number) => ({
  reportRefreshDate: date(day), userPrincipalName: 'user@example.com', createdDate: '2025-01-01',
  storageUsedInBytes: 10 * day, issueWarningQuotaInBytes: 120, prohibitSendQuotaInBytes: 200,
  prohibitSendReceiveQuotaInBytes: 300, hasArchive: true, isDeleted: false,
});
const site = (day: number) => ({
  reportRefreshDate: date(day), siteId: 'site-1', siteUrl: 'https://example.sharepoint.com/sites/project',
  storageUsedInBytes: 10 * day, storageAllocatedInBytes: 200,
});

beforeEach(() => {
  stored.clear();
  vi.clearAllMocks();
});

describe('I14 primary mailbox forecast', () => {
  it('counts report days rather than polls, normalizes UPN case and estimates both primary thresholds', async () => {
    for (let d = 0; d < 9; d++) {
      await capacity('t', 'exchange', [mailbox(d)], time(d));
    }
    const repeat = await capacity('t', 'exchange', [mailbox(8)], time(9));
    expect(repeat.evidence.state).toBe('warming');
    expect(repeat.kpis[0].value).toBe('n/a');
    expect(repeat.tables[0].rows[0][2]).toBe('9/10 dates');
    const result = await capacity('t', 'exchange', [{ ...mailbox(9), userPrincipalName: 'User@Example.com' }], time(11));
    expect(result.evidence).toMatchObject({ id: 'I14', state: 'ready', status: 'in', asOf: new Date(time(9)).toISOString() });
    expect(result.tables[0].rows[0]).toEqual(['user@example.com', '90 B', '10 B', '120 B · ~1 d', '200 B · ~9 d', '300 B · ~19 d']);
    expect(result.evidence.detail).toContain('1 at a threshold or estimated within 30 days');
    expect(result.kpis[0]).toMatchObject({ value: '0', status: 'ok' });
    expect(readPoints).toHaveBeenLastCalledWith('t', expect.any(String), time(-4), time(9));
    const replaced = await capacity('t', 'exchange', [{ ...mailbox(9), createdDate: date(9) }], time(9));
    expect(replaced.tables[0].rows[0][2]).toBe('1/10 dates');
    expect((await capacity('another', 'exchange', [mailbox(9)], time(9))).evidence.state).toBe('warming');
  });

  it('retains every usable object before ranking the displayed eight, without persisting identifiers', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ ...mailbox(0), userPrincipalName: `u${i}@example.com`, storageUsedInBytes: i * 20 }));
    const out = await capacity('t', 'exchange', rows, time(0));
    const points = vi.mocked(savePoints).mock.calls[0][2];
    expect(points).toHaveLength(1);
    const daily = points[0].data as object;
    expect(Object.keys(daily)).toHaveLength(12);
    for (const [key, measurement] of Object.entries(daily)) {
      expect(key).toMatch(/^[a-f0-9]{64}$/);
      expect(measurement).toEqual({ used: expect.any(Number), warning: 120, limit: 200, receive: 300 });
    }
    expect(out.tables[0].rows).toHaveLength(8);
    expect(out.tables[0].rows[0][4]).toContain('Reached');
    expect(out.kpis[0].value).toBe('2');
  });

  it('lists every counted mailbox but keeps eight in the snapshot', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ ...mailbox(0), userPrincipalName: `u${i}@example.com`, storageUsedInBytes: 200 }));
    const onList = vi.fn();
    const out = await capacity('t', 'exchange', rows, time(0), onList);
    expect(out.kpis[0]).toMatchObject({ value: '60', listKey: 'mailboxes-near-limit' });
    expect(onList.mock.calls[0][0]).toHaveLength(60);
    expect(onList.mock.calls[0][0][0]).toMatchObject({ used: '200 B', end: 'Reached · 1/10 dates', tags: ['review', 'enforced'] });
    expect(out.tables[0].rows).toHaveLength(8);
    expect(new Set(JSON.stringify(out).match(/u\d+@example/g)).size).toBe(8);
    expect(out.evidence.status).toBe('cr');
  });

  it('rejects masked, ambiguous, missing and malformed identities and storage; ignores deleted rows', async () => {
    const row = mailbox(0);
    const out = await capacity('t', 'exchange', [
      row, { ...row, userPrincipalName: 'USER@example.com' },
      ...['', 'a***@example.com', 'redacted@example.com', 'f'.repeat(32), `${'a'.repeat(32)}@example.com`]
        .map(userPrincipalName => ({ ...row, userPrincipalName })),
      ...[null, -1, NaN, Infinity, '', '5GB', false, 1.1].map((storageUsedInBytes, i) =>
        ({ ...row, userPrincipalName: `bad${i}@example.com`, storageUsedInBytes })),
      { ...row, userPrincipalName: 'deleted@example.com', isDeleted: true },
      { ...row, userPrincipalName: 'future@example.com', createdDate: date(1) },
    ], time(0));
    expect(out.evidence.state).toBe('incomplete');
    expect(out.tables).toEqual([]);
    expect(savePoints).not.toHaveBeenCalled();
  });

  it.each(['issueWarningQuotaInBytes', 'prohibitSendQuotaInBytes'])('suppresses estimates when %s changes', async field => {
    for (let d = 0; d < 9; d++) await capacity('t', 'exchange', [mailbox(d)], time(d));
    const out = await capacity('t', 'exchange', [{ ...mailbox(9), [field]: 150 }], time(9));
    expect(out.evidence.state).toBe('incomplete');
    expect(out.tables[0].rows[0][3]).toContain('Quota changed');
    expect(out.tables[0].rows[0][4]).toContain('Quota changed');
  });

  it('makes no estimate for a new mailbox alongside a mature one or for invalid quota pairs', async () => {
    for (let d = 0; d < 9; d++) await capacity('t', 'exchange', [mailbox(d)], time(d));
    const out = await capacity('t', 'exchange', [
      mailbox(9), { ...mailbox(9), userPrincipalName: 'new@example.com' },
      { ...mailbox(9), userPrincipalName: 'invalid@example.com', prohibitSendQuotaInBytes: 50 },
    ], time(9));
    expect(out.evidence.state).toBe('incomplete');
    expect(out.evidence.detail).toContain('1 at a threshold');
    expect(out.kpis[0]).toMatchObject({ value: 'n/a', statusText: 'Building history' });
    expect(out.tables[0].rows.find(r => r[0] === 'new@example.com')?.[4]).toContain('1/10 dates');
    expect(out.tables[0].rows.find(r => r[0] === 'invalid@example.com')?.slice(3)).toEqual(['Unknown', 'Unknown', '300 B · 1/10 dates']);
  });
});

describe('I06 site growth', () => {
  it('joins by site ID across renames, normalizes gaps and resists spikes within a 14-date window', async () => {
    for (const d of [0, 2, 4, 6, 7, 8, 9, 10, 12]) {
      await capacity('t', 'sharepoint', [{ ...site(d), storageUsedInBytes: d === 8 ? 900 : 10 * d }], time(d));
    }
    const out = await capacity('t', 'sharepoint', [{ ...site(13), siteUrl: 'https://example.sharepoint.com/sites/moved' }], time(13));
    expect(out.evidence).toMatchObject({ id: 'I06', state: 'ready', status: 'wn' });
    expect(out.tables[0].rows[0]).toEqual(['https://example.sharepoint.com/sites/moved', '130 B', '10 B', '65%', '200 B · ~7 d']);
    expect(JSON.stringify(vi.mocked(savePoints).mock.calls)).not.toMatch(/site-1|example/);
    const aged = await capacity('t', 'sharepoint', [site(16)], time(16));
    expect(aged.evidence.state).toBe('warming');
    expect(aged.tables[0].rows[0][2]).toBe('9/10 dates');
  });

  it('reports growth without projecting a changed or missing allocation and never joins on URL alone', async () => {
    for (let d = 0; d < 9; d++) await capacity('t', 'sharepoint', [site(d)], time(d));
    const out = await capacity('t', 'sharepoint', [
      { ...site(9), siteId: null }, { ...site(9), storageAllocatedInBytes: 300 },
    ], time(9));
    expect(out.evidence.coverage).toContain('1/2');
    expect(out.evidence.state).toBe('incomplete');
    expect(out.tables[0].rows[0].slice(2)).toEqual(['10 B', '30%', '300 B · Allocation changed']);
    const zero = await capacity('t', 'sharepoint', [{ ...site(9), storageAllocatedInBytes: 0 }], time(9));
    expect(zero.tables[0].rows[0].slice(2)).toEqual(['10 B', 'Unknown', 'Unknown']);
    expect(zero.kpis[0].value).toBe('n/a');
  });

  it('keeps zero and negative intervals in the median and distinguishes measured zero from missing data', async () => {
    for (let d = 0; d < 9; d++) {
      await capacity('t', 'sharepoint', [{ ...site(d), storageUsedInBytes: d < 4 ? d * 10 : 0 }], time(d));
    }
    const out = await capacity('t', 'sharepoint', [{ ...site(9), storageUsedInBytes: 0 }], time(9));
    expect(out.evidence).toMatchObject({ state: 'ready', status: 'ok' });
    expect(out.tables[0].rows[0].slice(1)).toEqual(['0 B', '0 B', '0%', '200 B · No positive growth']);
    expect(out.kpis[0].value).toBe('0');
  });

  it('reports storage added only when the reports cover the window', async () => {
    const GB = 1024 ** 3;
    const at = (d: number) => ({ ...site(d), storageUsedInBytes: (10 + d) * GB, storageAllocatedInBytes: 500 * GB });
    for (let d = 0; d < 11; d++) await capacity('t', 'sharepoint', [at(d)], time(d));
    const early = await capacity('t', 'sharepoint', [at(11)], time(11));
    expect(early.kpis[1]).toMatchObject({ label: 'Storage added, 14 days', value: 'n/a', statusText: 'Building history' });
    const out = await capacity('t', 'sharepoint', [at(13)], time(13));
    expect(out.kpis[1]).toMatchObject({ value: '13.0 GB', status: 'in' });
    const shrunk = await capacity('t', 'sharepoint', [{ ...at(13), storageUsedInBytes: 4 * GB }], time(13));
    expect(shrunk.kpis[1].value).toBe('-6.0 GB');
  });

  it('stores one point per recent date and evaluates only the latest report', async () => {
    const out = await capacity('t', 'sharepoint', [site(0), site(8), site(7)], time(8));
    expect(vi.mocked(savePoints).mock.calls[0][2].map(p => p.at).sort()).toEqual([time(7), time(8)]);
    expect(out.tables[0].rows[0].slice(1, 3)).toEqual(['80 B', '2/10 dates']);
  });

  it('does not resurface a deleted site from an older report', async () => {
    const out = await capacity('t', 'sharepoint', [site(2), { ...site(3), isDeleted: 'TRUE' }], time(3));
    expect(out.evidence.state).toBe('unavailable');
    expect(out.tables).toEqual([]);
  });

  it('does not persist stale, missing, future or malformed reports or treat them as healthy', async () => {
    for (const [rows, state] of [
      [[], 'unavailable'], [[site(0)], 'delayed'], [[site(9)], 'incomplete'],
      [[{ ...site(0), reportRefreshDate: '2026-11-31' }], 'incomplete'],
      [[{ ...site(0), reportRefreshDate: null }], 'incomplete'],
    ] as const) {
      const out = await capacity('t', 'sharepoint', [...rows], time(8));
      expect(out.evidence).toMatchObject({ state, status: 'in', confidence: 'unknown' });
      expect(out.kpis[0].value).toBe('n/a');
      expect(out.tables).toEqual([]);
    }
    expect(savePoints).not.toHaveBeenCalled();
  });

  it('does not expose storage failures or fabricate a trend', async () => {
    vi.mocked(readPoints).mockRejectedValueOnce(new Error('database detail'));
    const out = await capacity('t', 'sharepoint', [site(0)], time(0));
    expect(out.evidence.state).toBe('unavailable');
    expect(JSON.stringify(out)).not.toContain('database detail');
  });
});
