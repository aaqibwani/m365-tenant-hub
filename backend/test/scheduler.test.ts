import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  collect: vi.fn(),
  saveSnapshot: vi.fn(),
  collectExchangeConfiguration: vi.fn(),
  saveConfiguration: vi.fn(),
  activeTenants: vi.fn(),
  prune: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
}));

vi.mock('../src/collectors', () => ({ collect: mocks.collect }));
vi.mock('../src/exchange/config', () => ({ collectExchangeConfiguration: mocks.collectExchangeConfiguration }));
vi.mock('../src/store', () => ({
  saveConfiguration: mocks.saveConfiguration,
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

describe('Exchange configuration', () => {
  const stored = { collectedAt: '2026-01-01T00:00:00Z', sections: [], findings: [] };

  it('is stored when the Graph collection fails, and the other way round', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.collectExchangeConfiguration.mockResolvedValue(stored);
    mocks.collect.mockRejectedValueOnce(new Error('graph down'));
    await collectAndStore('t1', 'exchange').catch(() => {});
    await vi.waitFor(() => expect(mocks.saveConfiguration).toHaveBeenCalledWith('t1', 'exchange', stored));

    mocks.collect.mockResolvedValue({ snapshot, lists });
    mocks.saveConfiguration.mockRejectedValueOnce(new Error('database down'));
    await collectAndStore('t1', 'exchange').catch(() => {});
    await vi.waitFor(() => expect(mocks.saveSnapshot).toHaveBeenCalledWith('t1', snapshot, lists));
    log.mockRestore();
  });

  it('is not collected with other services', async () => {
    mocks.collect.mockResolvedValue({ snapshot: { ...snapshot, service: 'teams' }, lists: [] });
    await collectAndStore('t1', 'teams');
    expect(mocks.collectExchangeConfiguration).not.toHaveBeenCalled();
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

  it('logs the name and code of an error, never its message or details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = Object.assign(new Error('bad value "Adele Vance"'), { code: '22P02', detail: 'Failing row contains (Adele Vance)' });
    mocks.query.mockResolvedValueOnce({ rows: [{ ok: true }] }).mockResolvedValueOnce({ rows: [] });
    mocks.activeTenants.mockResolvedValueOnce(['t1']);
    mocks.collect.mockResolvedValue({ snapshot, lists: [] });
    mocks.saveSnapshot.mockRejectedValueOnce(failure);
    mocks.prune.mockRejectedValueOnce(failure);
    await cycle();
    expect(log).toHaveBeenCalledWith('collection/prune failed for tenant t1', 'Error 22P02');
    expect(log.mock.calls).toHaveLength(2);
    // Every argument is text, so no error object with more fields reaches the log.
    expect(log.mock.calls.flat().every((v) => typeof v === 'string' && !v.includes('Adele'))).toBe(true);
    log.mockRestore();
  });

  it('skips work when advisory lock is not acquired', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ ok: false }] });
    await cycle();
    expect(mocks.activeTenants).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledWith(undefined);
  });
});
