import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { deviceKey, readPoints, savePoints } from '../src/insights/history';
import { signInClusters } from '../src/insights/signins';

vi.mock('../src/insights/history', async importOriginal => ({
  ...await importOriginal<typeof import('../src/insights/history')>(),
  readPoints: vi.fn(), savePoints: vi.fn(),
}));

const Q = 15 * 60_000;
const DAY = 96 * Q;
const end = Date.parse('2026-12-22T12:00:00Z');
const now = end + Q + 30_000;
const tid = 'tenant-one';
const iso = (time: number) => new Date(time).toISOString();
const graph = (rows: unknown) => ({ list: vi.fn().mockResolvedValue(rows) }) as unknown as Graph;
const collect = (rows: unknown[], time = now) => signInClusters(graph(rows), tid, time);
const writes = (kind: string) => vi.mocked(savePoints).mock.calls.filter(c => c[1] === kind).map(c => c[2]);

function events(at: number, failures = 10, attempts = 100, appId = 'app-a', code = 53003) {
  return Array.from({ length: attempts }, (_, i) => ({
    id: `event-${at}-${appId}-${i}`, createdDateTime: iso(at), appId,
    isInteractive: true, userId: `person-${i}`, status: { errorCode: i < failures ? code : 0 },
  }));
}

function history(at: number, failures = 5, days = 28, appId = 'app-a') {
  return Array.from({ length: days }, (_, i) => ({
    at: at - (i + 1) * DAY,
    data: [{ appId, attempts: 100, usersByError: failures ? { '53003': failures } : {} }],
  }));
}

const first = end - 2 * Q;
const second = end - Q;
const pair = () => [...events(first), ...events(second)];

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readPoints).mockResolvedValue(history(first));
});

describe('I02 interactive sign-in clusters', () => {
  it('retains device match buckets alongside sign-in history by default', async () => {
    await collect(pair());
    expect(writes('blocks')).toHaveLength(1);
    expect(writes('signins')).toHaveLength(1);
  });

  it('rebuilds overlapping UTC quarters with ingestion lag, deduplication and an exclusive end', async () => {
    const rows = pair();
    const g = graph([...rows, ...rows, ...events(end), { ...rows[0], id: 'background', isInteractive: false }]);
    const result = await signInClusters(g, tid, now);
    expect(decodeURIComponent(vi.mocked(g.list).mock.calls[0][0])).toBe(
      `/auditLogs/signIns?$filter=createdDateTime ge ${iso(end - 4 * Q)} and createdDateTime le ${iso(end)}&$top=1000`,
    );
    expect(readPoints).toHaveBeenCalledWith(tid, 'signins', end - 4 * Q - 28 * DAY, end - 4 * Q);
    expect(result.evidence).toMatchObject({ id: 'I02', state: 'ready', status: 'wn', asOf: iso(end) });
    expect(result.evidence.coverage).toContain('CA policy details unknown');
    expect(result.tables[0].rows).toEqual([
      ['app-a', '53003', iso(first), '10/100', '10/100', '10.00% / 10.00%', '5.00% / 5.00%'],
    ]);
    // Late events replace the old counts for the same timestamps on the next poll.
    await collect([...events(first, 11, 101), ...events(second), ...events(end + Q)], now + 2 * Q);
    const [old, refreshed] = writes('signins');
    expect(old.slice(2).map(p => p.at)).toEqual(refreshed.slice(0, 2).map(p => p.at));
    expect(refreshed[0].data).toEqual([{ appId: 'app-a', attempts: 101, usersByError: { '53003': 11 } }]);
  });

  it('requires 28 distinct prior dates for the same application and UTC hour', async () => {
    vi.mocked(readPoints).mockResolvedValue([
      ...history(first, 5, 27), ...history(second, 5, 27), ...history(first - 4 * Q),
      ...history(first, 0, 28, 'app-b'), ...history(first, 0, 29).slice(-1),
    ]);
    const result = await collect(pair());
    expect(result.evidence).toMatchObject({ state: 'warming', status: 'in' });
    expect(result.evidence.detail).toContain('27/28');
    expect(result.kpis).toMatchObject([{ label: 'Apps with enough sign-ins to detect clusters', value: '1 of 1' }]);
  });

  it('pools historical attempts including zero-error quarters and reports long runs only once', async () => {
    const heavy = history(first, 0).map(p => ({
      at: p.at, data: [{ ...p.data[0], attempts: 300 }],
    }));
    vi.mocked(readPoints).mockResolvedValue([...history(second, 20), ...heavy]);
    const result = await collect([...events(first - Q), ...pair()]);
    expect(result.tables[0].rows).toHaveLength(1);
    expect(result.tables[0].rows[0]).toContain(iso(first));
    expect(result.tables[0].rows[0]).toContain('5.00% / 5.00%');
  });

  it('never treats inadequate or corrupt historical counts as a zero baseline', async () => {
    const past = history(first);
    past[0].data[0].attempts = 99;
    vi.mocked(readPoints).mockResolvedValue(past);
    expect((await collect(pair())).evidence.state).toBe('warming');
    vi.mocked(readPoints).mockResolvedValue(history(first, -1));
    expect((await collect(pair())).evidence.state).toBe('unavailable');
  });

  it('uses each quarter’s own hour across midnight and checks the pair spanning two polls', async () => {
    const midnight = end + 12 * 4 * Q;
    const across = [...events(midnight - Q), ...events(midnight), ...events(midnight + Q, 0)];
    vi.mocked(readPoints).mockResolvedValue([...history(midnight - Q), ...history(midnight, 6)]);
    expect((await collect(across, midnight + 3 * Q)).kpis[0].value).toBe('0');
    vi.mocked(readPoints).mockResolvedValue([...history(midnight - Q), ...history(midnight, 0)]);
    const result = await collect(across, midnight + 3 * Q);
    expect(result.tables[0].rows[0]).toContain(iso(midnight - Q));
    expect(result.tables[0].rows[0]).toContain('5.00% / 0.00%');
  });

  it('does not dilute app rates with unrelated traffic or inflate rates with challenges and retries', async () => {
    const rows = [first, second].flatMap(at => {
      const app = events(at);
      const extra = [50058, 50072, 50074, 50076, 50079, 50097, 50140, 50158, 65001, 70046, 90025, 53003];
      return [
        ...app, ...events(at, 0, 500, 'large-app'),
        ...extra.map(code => ({ ...app[0], id: `extra-${at}-${code}`, status: { errorCode: code } })),
      ];
    });
    const result = await collect(rows);
    expect(result.tables[0].rows[0].slice(3, 5)).toEqual(['10/100', '10/100']);
    expect(result.kpis[0].value).toBe('1');
  });

  it.each([
    ['fewer than ten users', events(second, 9)],
    ['less than twice the baseline', events(second, 10, 101)],
    ['different error', events(second, 10, 100, 'app-a', 50126)],
    ['only one spike', events(second, 0)],
  ] as const)('reports a measured zero for %s in one window', async (_, later) => {
    const result = await collect([...events(first), ...later]);
    expect(result.evidence).toMatchObject({ state: 'ready', status: 'ok' });
    expect(result.kpis[0].value).toBe('0');
    expect(result.tables).toEqual([]);
  });

  it('does not count repeated failed attempts by one user as distinct users', async () => {
    vi.mocked(readPoints).mockResolvedValue(history(first, 0));
    const rows = events(second, 20, 119).map((r, i) => i < 20 ? { ...r, userId: 'same-person' } : r);
    expect((await collect([...events(first), ...rows])).kpis[0].value).toBe('0');
  });

  it('does not merge nonadjacent spikes, small samples or unrelated applications', async () => {
    const rows = [...events(first - Q), ...events(first, 10, 99), ...events(first, 10, 100, 'app-b'), ...events(second)];
    const result = await collect(rows);
    expect(result.evidence.state).toBe('incomplete');
    expect(result.kpis).toMatchObject([{ label: 'Apps with enough sign-ins to detect clusters', value: '0 of 2' }]);
  });

  it('stores only aggregate counts and tenant-scoped device keys for actual CA failures', async () => {
    const rows = pair().map((r, i) => ({
      ...r, userPrincipalName: 'hidden@example.org',
      deviceDetail: { deviceId: i < 2 ? 'device-A' : `device-${i}` },
      conditionalAccessStatus: i < 2 || i === 10 ? 'failure' : 'notApplied',
      appliedConditionalAccessPolicies: [{ result: i === 2 ? 'failure' : 'reportOnlyFailure', displayName: 'private-policy' }],
    }));
    const result = await collect(rows);
    expect(result.evidence.coverage).toContain('CA policy details available');
    expect(writes('blocks')[0].slice(2)).toEqual([
      { at: first, data: [deviceKey(tid, 'device-a'), deviceKey(tid, 'device-2')].sort() },
      { at: second, data: [] },
    ]);
    expect(JSON.stringify([result, vi.mocked(savePoints).mock.calls])).not.toMatch(/device-|person-|event-|hidden@|private-policy/);
  });

  it('keeps explicit CA failures for I07 even if policy details are omitted', async () => {
    const row = { ...events(second)[0], conditionalAccessStatus: 'failure', deviceDetail: { deviceId: 'device-x' } };
    const result = await collect([row]);
    expect(result.evidence.coverage).toContain('unknown');
    expect(writes('blocks')[0].at(-1)).toEqual({ at: second, data: [deviceKey(tid, 'device-x')] });
  });

  it.each([{ id: '' }, { createdDateTime: 'bad-date' }, { status: {} }, { isInteractive: undefined }, { appId: '' }])(
    'rejects malformed sign-in data without persisting partial results: %j', async invalid => {
      const rows = pair();
      const result = await collect([...rows, { ...rows[0], ...invalid }]);
      expect(result.evidence.state).toBe('incomplete');
      expect(savePoints).not.toHaveBeenCalled();
    },
  );

  it('suppresses windows with missing failure identities and contradictory duplicate IDs', async () => {
    const rows = pair();
    expect((await collect([...rows, { ...rows[0], userId: 'other' }])).evidence.state).toBe('incomplete');
    expect(savePoints).not.toHaveBeenCalled();
    rows[0].userId = '00000000-0000-0000-0000-000000000000';
    expect((await collect(rows)).evidence.state).toBe('incomplete');
    expect(writes('signins')[0][2].data).toEqual([]);
  });

  it('does not report healthy zeroes from delayed data, failed pagination, denial or a missing store', async () => {
    expect((await collect([])).evidence.state).toBe('delayed');
    // The quiet quarters are recorded as polled, never as measured.
    expect(writes('polls')[0].map(p => p.at)).toEqual([end - 4 * Q, end - 3 * Q, first, second]);
    expect([writes('blocks'), writes('signins')]).toEqual([[], []]);
    vi.mocked(savePoints).mockClear();
    const g = graph([]);
    vi.mocked(g.list).mockRejectedValueOnce(new Error('Incomplete Graph pagination')).mockRejectedValueOnce(new Error('Graph 403'));
    expect((await signInClusters(g, tid, now)).evidence.state).toBe('incomplete');
    expect((await signInClusters(g, tid, now)).evidence.state).toBe('unavailable');
    expect(savePoints).not.toHaveBeenCalled();
    vi.mocked(readPoints).mockRejectedValueOnce(new Error('offline'));
    expect((await collect(pair())).evidence.state).toBe('unavailable');
  });
});
