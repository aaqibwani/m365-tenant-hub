import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { compliance } from '../src/insights/compliance';
import { deviceKey, readPoints, savePoints } from '../src/insights/history';
import { enabled } from '../src/config';

vi.mock('../src/config', () => ({ enabled: vi.fn() }));

vi.mock('../src/insights/history', () => ({
  readPoints: vi.fn(),
  savePoints: vi.fn(),
  deviceKey: (tid: string, id: string) => `${tid}:${id.trim().toLowerCase()}`,
}));

const tid = 'tenant-a';
const now = Date.parse('2026-06-01T12:00:00Z');
const quarter = 15 * 60_000;
const iso = (at: number) => new Date(at).toISOString();
const list = vi.fn();
const g = { list } as unknown as Graph;
const devices = (compliant: number, total = 30, os = 'Windows', version = '11') =>
  Array.from({ length: total }, (_, i) => ({
    id: `${os}-${version}-${i}`,
    operatingSystem: os,
    osVersion: version,
    lastSyncDateTime: iso(now - 2 * quarter),
    complianceState: i < compliant ? 'compliant' : 'noncompliant',
    azureADDeviceId: `ENTRA-${os}-${version}-${i}`,
  }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(enabled).mockImplementation((_, id) => id === 'I02');
  const history = new Map<string, Map<number, unknown>>();
  vi.mocked(savePoints).mockImplementation(async (tenant, kind, points) => {
    const key = `${tenant}/${kind}`;
    const series = history.get(key) ?? new Map<number, unknown>();
    for (const { at, data } of points) series.set(at, data);
    history.set(key, series);
  });
  vi.mocked(readPoints).mockImplementation(async (tenant, kind, since, before) =>
    [...(history.get(`${tenant}/${kind}`) ?? [])]
      .filter(([at]) => at >= since && at < before)
      .sort(([a], [b]) => a - b)
      .map(([at, data]) => ({ at, data })));
});

describe('I07 Intune compliance', () => {
  it('compares exact OS/version cohorts, including a 10 pp drop at the 30-device minimum', async () => {
    list.mockResolvedValueOnce([...devices(24), ...devices(30, 30, 'Windows', '10'), ...devices(30, 30, 'iOS')]);
    const first = await compliance(g, tid, false, now - quarter);
    expect(first.evidence).toMatchObject({ id: 'I07', state: 'warming', status: 'in' });
    expect(first.kpis[0].value).toBe('n/a');
    list.mockResolvedValueOnce([...devices(21), ...devices(28, 30, 'Windows', '10'), ...devices(0, 29, 'iOS')]);
    const result = await compliance(g, tid, false, now);
    expect(result.evidence).toMatchObject({ state: 'ready', status: 'wn', asOf: iso(now) });
    expect(result.kpis[0].value).toBe('1');
    expect(result.tables[0].rows).toEqual([
      ['Windows', '11', '30', '30', '80.0%', '70.0%', '-10.0 pp', 'Yes'],
      ['Windows', '10', '30', '30', '100.0%', '93.3%', '-6.7 pp', 'No'],
    ]);
    expect(list).toHaveBeenCalledTimes(2);
    expect(list.mock.calls.every(([path]) => path.startsWith('/deviceManagement/managedDevices?'))).toBe(true);
    expect(result.evidence.deviceContext).toContain('match unavailable');
  });

  it('excludes stale, uncertain and ungrouped devices, ignores duplicate IDs and stores only aggregate counts', async () => {
    list.mockResolvedValueOnce(devices(30));
    await compliance(g, tid, false, now - quarter);
    const current = devices(30);
    const extra = devices(0, 38).slice(30);
    extra[0].lastSyncDateTime = iso(now - 86_400_001);
    extra[1].lastSyncDateTime = 'invalid';
    extra[2].lastSyncDateTime = iso(now + quarter);
    extra[3].complianceState = 'unknown';
    extra[4].complianceState = 'inGracePeriod';
    extra[5].complianceState = 'error';
    extra[6].osVersion = '';
    extra[7].operatingSystem = 'Unknown';
    list.mockResolvedValueOnce([...current, ...extra, current[0]]);
    const result = await compliance(g, tid, false, now);
    expect(result.evidence.coverage).toMatch(/30 eligible.*1 stale.*5 unknown.*2 missing/);
    expect(result.kpis[0]).toMatchObject({ status: 'ok', value: '0' });
    expect(savePoints).toHaveBeenLastCalledWith(tid, 'compliance', [
      { at: now, data: [{ os: 'Windows', version: '11', eligible: 30, compliant: 30 }] },
    ]);
  });

  it.each([
    { name: 'empty', middle: [] },
    { name: 'undersized', middle: devices(29, 29) },
    { name: 'different version', middle: devices(30, 30, 'Windows', '10') },
  ])(
    'does not skip an intervening snapshot: $name',
    async ({ middle }) => {
      list.mockResolvedValueOnce(devices(30)).mockResolvedValueOnce(middle).mockResolvedValueOnce(devices(0));
      await compliance(g, tid, false, now - 2 * quarter);
      await compliance(g, tid, false, now - quarter);
      const result = await compliance(g, tid, false, now);
      expect(result.evidence).toMatchObject({ state: 'incomplete', status: 'in' });
      expect(result.kpis[0].value).toBe('n/a');
    },
  );

  it('does not compare against stale history, same-time retries or another tenant', async () => {
    list.mockResolvedValueOnce(devices(30).map(d => ({ ...d, lastSyncDateTime: iso(now - 2 * 86_400_000) })))
      .mockResolvedValueOnce(devices(30)).mockResolvedValueOnce(devices(30)).mockResolvedValueOnce(devices(0));
    await compliance(g, tid, false, now - 2 * 86_400_000);
    await compliance(g, 'tenant-b', false, now - quarter);
    await compliance(g, tid, false, now);
    expect((await compliance(g, tid, false, now)).evidence.state).toBe('warming');
  });

  it('distinguishes stale syncs, failed Graph pagination and failed history from zero regressions', async () => {
    list.mockRejectedValueOnce(new Error('page cap'));
    expect((await compliance(g, tid, true, now)).evidence.state).toBe('unavailable');
    expect(savePoints).not.toHaveBeenCalled();
    list.mockResolvedValueOnce(devices(30).map(d => ({ ...d, lastSyncDateTime: iso(now - 86_400_001) })));
    expect((await compliance(g, tid, false, now)).evidence.state).toBe('delayed');
    vi.mocked(readPoints).mockRejectedValueOnce(new Error('database unavailable'));
    list.mockResolvedValueOnce(devices(30));
    const result = await compliance(g, tid, false, now);
    expect(result.evidence).toMatchObject({ state: 'incomplete', status: 'in', confidence: 'unknown' });
    expect(result.kpis[0].value).toBe('n/a');
  });

  it('matches distinct identifiable noncompliant devices in completed buckets, without exposing identifiers', async () => {
    const current = devices(27);
    current[29].azureADDeviceId = '';
    const match = deviceKey(tid, current[27].azureADDeviceId.toLowerCase());
    const unrelated = deviceKey(tid, current[0].azureADDeviceId);
    await savePoints(tid, 'blocks', [
      { at: now - 2 * quarter, data: [match, unrelated] },
      { at: now - quarter, data: [match] },
      { at: now, data: [deviceKey(tid, current[28].azureADDeviceId)] },
    ]);
    list.mockResolvedValueOnce(current);
    const result = await compliance(g, tid, false, now);
    expect(result.evidence.deviceContext).toContain('matched 1/2');
    expect(JSON.stringify(result)).not.toContain('ENTRA-');
    expect(JSON.stringify(result)).not.toContain(match);
    await savePoints(tid, 'blocks', [{ at: now - quarter, data: [] }, { at: now - 2 * quarter, data: [] }]);
    list.mockResolvedValueOnce(current);
    expect((await compliance(g, tid, false, now)).evidence.deviceContext).toContain('partial coverage');
    list.mockResolvedValueOnce(current);
    expect((await compliance(g, tid, false, now + 8 * quarter)).evidence.deviceContext).toContain('match unavailable');
    vi.mocked(enabled).mockReturnValue(false);
    list.mockResolvedValueOnce(current);
    expect((await compliance(g, tid, false, now)).evidence.deviceContext).toBeUndefined();
  });

  it('limits optional audit context to successful changes between snapshots, without inferring cause', async () => {
    const event = { activityDateTime: iso(now - 1), activityOperationType: 'Patch', activityResult: 'Success' };
    list.mockResolvedValueOnce(devices(30)).mockResolvedValueOnce(devices(27)).mockResolvedValueOnce([
      event, { ...event, activityDateTime: iso(now - 2 * quarter) },
      { ...event, activityResult: 'Failure' }, { ...event, activityOperationType: 'Read' },
    ]);
    await compliance(g, tid, true, now - quarter);
    const result = await compliance(g, tid, true, now);
    expect(list).toHaveBeenLastCalledWith(expect.stringContaining('/deviceManagement/auditEvents?'));
    expect(result.evidence.auditContext).toMatch(/Recorded Intune changes between snapshots: 1\. Timing does not establish deployment or causation/);
    list.mockResolvedValueOnce(devices(24)).mockRejectedValueOnce(new Error('Graph 403'));
    const denied = await compliance(g, tid, true, now + quarter);
    expect(denied.evidence).toMatchObject({ state: 'ready', status: 'wn' });
    expect(denied.evidence.auditContext).toContain('audit context unavailable');
  });
});
