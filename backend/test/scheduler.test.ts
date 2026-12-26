import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  collect: vi.fn(),
  saveSnapshot: vi.fn(),
  activeTenants: vi.fn(),
  prune: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
}));

vi.mock('../src/collectors', () => ({ collect: mocks.collect }));
vi.mock('../src/store', () => ({
  activeTenants: mocks.activeTenants,
  prune: mocks.prune,
  saveSnapshot: mocks.saveSnapshot,
  pool: { connect: async () => ({ query: mocks.query, release: mocks.release }) },
}));

import { collectAndStore, cycle, inflight, refreshWait } from '../src/scheduler';

const snapshot = { service: 'exchange', collectedAt: '2026-01-01T00:00:00Z', kpis: [], tables: [] };
const lists = [{ source: 'users-without-mfa', totals: { all: 0 }, notes: [], items: [] }];

beforeEach(() => {
  vi.clearAllMocks();
  inflight.clear();
});

describe('refreshWait', () => {
  it('allows the first refresh, then asks the caller to wait, per key', () => {
    expect(refreshWait('tenant-1:all')).toBe(0);
    expect(refreshWait('tenant-1:all')).toBeGreaterThan(0);
    expect(refreshWait('tenant-2:all')).toBe(0);
  });
});

describe('collectAndStore', () => {
  it('deduplicates concurrent collections for the same tenant and service', async () => {
    let resolve!: () => void;
    mocks.collect.mockImplementation(() => new Promise((r) => {
      resolve = () => r({ snapshot, lists });
    }));
    const first = collectAndStore('t1', 'exchange');
    const second = collectAndStore('t1', 'exchange');
    expect(mocks.collect).toHaveBeenCalledTimes(1);
    expect(inflight.has('t1:exchange')).toBe(true);
    resolve();
    await Promise.all([first, second]);
    expect(mocks.saveSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.saveSnapshot).toHaveBeenCalledWith('t1', snapshot, lists);
    expect(inflight.has('t1:exchange')).toBe(false);
  });
});

describe('cycle', () => {
  it('isolates per-tenant prune failures and always releases the advisory lock client', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ ok: true }] })
      .mockRejectedValueOnce(new Error('connection dropped'));
    mocks.activeTenants.mockResolvedValueOnce(['tenant-bad', 'tenant-good']);
    mocks.collect.mockResolvedValue({ snapshot, lists: [] });
    mocks.prune.mockRejectedValueOnce(new Error('prune boom')).mockResolvedValueOnce(undefined);

    await cycle();
    expect(mocks.prune).toHaveBeenCalledTimes(2);
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.release.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  it('skips work when advisory lock is not acquired', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ ok: false }] });
    await cycle();
    expect(mocks.activeTenants).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledWith(undefined);
  });
});
