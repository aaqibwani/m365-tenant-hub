import { calibrate, inCalibration } from '@hub/shared';
import { describe, expect, it, vi } from 'vitest';
import { mailDeliveryExceptions } from '../src/collectors/feeds/mailDelivery';
import { repeatedWarn, storeSnapshot } from '../src/collectors/feeds/historyWarn';
import { pendingQuarantineRequests } from '../src/collectors/feeds/quarantineRequests';
import { persistentPolicyErrors } from '../src/collectors/feeds/policyDeployment';

const TID = '00000000-0000-4000-8000-000000000001';

vi.mock('../src/insights/history', () => ({
  savePoints: vi.fn(async () => {}),
  readPoints: vi.fn(async () => []),
}));

vi.mock('../src/exchange/client', () => ({
  ExchangeError: class extends Error {},
  exchangeFor: () => ({
    hasAppRole: async () => true,
    quarantineRequested: async () => ({ rows: [], warned: false }),
  }),
}));

describe('Phase 3C calibration', () => {
  it('lists all five new KPIs in calibration', () => {
    for (const label of [
      'Mail delivery exceptions',
      'Pending quarantine release requests',
      'Persistent policy deployment errors',
      'Direct Routing failures',
      'Degraded audio quality',
    ]) {
      expect(inCalibration(label)).toBe(true);
    }
  });
});

describe('mail delivery exceptions', () => {
  it('stays healthy on an empty trace sample', async () => {
    const g = { list: vi.fn(async () => []) };
    const { card } = await mailDeliveryExceptions(g as any, TID, Date.now());
    expect(card).toMatchObject({ label: 'Mail delivery exceptions', value: '0', status: 'ok' });
  });

  it('counts stuck pending recipients', async () => {
    const old = new Date(Date.now() - 45 * 60_000).toISOString();
    const g = {
      list: vi.fn(async () => [
        { receivedDateTime: old, status: 'pending', recipientAddress: 'a@contoso.com' },
        { receivedDateTime: old, status: 'delivered', recipientAddress: 'b@contoso.com' },
      ]),
    };
    const raw = await mailDeliveryExceptions(g as any, TID, Date.now());
    const card = calibrate(raw.card);
    expect(card.value).toBe('1');
    expect(card.status).toBe('in');
    expect(card.statusText).toBe('Building history');
  });
});

describe('quarantine requests', () => {
  it('is healthy when nothing is waiting', async () => {
    const { card } = await pendingQuarantineRequests(TID, Date.now());
    expect(card).toMatchObject({ value: '0', status: 'ok' });
  });
});

describe('policy deployment', () => {
  it('reports no data when Intune rejects the report', async () => {
    const g = { post: vi.fn(async () => { throw new Error('Graph 400'); }) };
    const { card } = await persistentPolicyErrors(g as any, TID, Date.now());
    expect(card).toMatchObject({ value: 'n/a', statusText: 'No data' });
  });
});

describe('historyWarn', () => {
  it('requires two spaced breaches', async () => {
    const now = Date.now();
    const history = await storeSnapshot(TID, 'test', now, { failures: 10, total: 100 }, 10_000);
    const breach = (d: Record<string, number>) => (d.failures ?? 0) >= 5;
    expect(repeatedWarn(history, now, 1000, breach)).toBe(false);
    history.unshift({ at: now - 7 * 3_600_000, data: { failures: 10, total: 100 } });
    expect(repeatedWarn(history, now, 6 * 3_600_000, breach)).toBe(true);
  });
});