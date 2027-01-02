import { SERVICES, type ServiceKey } from '@hub/shared';
import { collect } from './collectors';
import { cfg } from './config';
import { collectExchangeConfiguration } from './exchange/config';
import { safeError } from './safeError';
import { activeTenants, pool, prune, saveConfiguration, saveSnapshot } from './store';

const CYCLE_LOCK_ID = 4242;

export const inflight = new Set<string>();
const lastRefresh = new Map<string, number>();

// Returns 0 and starts the cooldown, or the seconds the caller still has to wait.
export function refreshWait(key: string) {
  const now = Date.now();
  const ttlMs = cfg.REFRESH_COOLDOWN_SECONDS * 1000;
  if (lastRefresh.size > 1000) {
    for (const [k, ts] of lastRefresh) {
      if (ts + ttlMs <= now) lastRefresh.delete(k);
    }
  }
  const left = Math.ceil(((lastRefresh.get(key) ?? 0) + ttlMs - now) / 1000);
  if (left > 0) return left;
  lastRefresh.set(key, now);
  return 0;
}

export const configurationKey = (tid: string) => `${tid}:exchange-configuration`;

/** Separate from the snapshot, so neither Exchange nor Graph can fail or delay the other's data. */
export async function collectConfiguration(tid: string) {
  const key = configurationKey(tid);
  if (inflight.has(key)) return;
  inflight.add(key);
  try {
    await saveConfiguration(tid, 'exchange', await collectExchangeConfiguration(tid));
  } catch (e) {
    console.error(`storing ${key} failed`, safeError(e));
  } finally {
    inflight.delete(key);
  }
}

export async function collectAndStore(tid: string, service: ServiceKey) {
  await Promise.all([collectSnapshot(tid, service), service === 'exchange' ? collectConfiguration(tid) : undefined]);
}

async function collectSnapshot(tid: string, service: ServiceKey) {
  const key = `${tid}:${service}`;
  if (inflight.has(key)) return;
  inflight.add(key);
  try {
    const { snapshot, lists } = await collect(tid, service);
    await saveSnapshot(tid, snapshot, lists);
  } catch (e) {
    console.error(`storing ${key} failed`, safeError(e));
  } finally {
    inflight.delete(key);
  }
}

// Three services at a time per tenant keeps Graph throttling manageable.
export async function collectTenant(tid: string, services: ServiceKey[] = SERVICES.map((s) => s.key)) {
  const queue = [...services];
  const worker = async () => {
    for (let k = queue.shift(); k; k = queue.shift()) await collectAndStore(tid, k);
  };
  await Promise.all([worker(), worker(), worker()]);
}

export async function cycle() {
  const lock = await pool.connect();
  let held = false;
  let releaseErr: Error | undefined;
  try {
    // An advisory lock makes sure only one instance runs a cycle at a time.
    held = (await lock.query('select pg_try_advisory_lock($1) as ok', [CYCLE_LOCK_ID])).rows[0].ok;
    if (!held) return;
    for (const tid of await activeTenants()) {
      try {
        await collectTenant(tid);
        await prune(tid);
      } catch (e) {
        console.error(`collection/prune failed for tenant ${tid}`, safeError(e));
      }
    }
  } finally {
    if (held) {
      try {
        await lock.query('select pg_advisory_unlock($1)', [CYCLE_LOCK_ID]);
      } catch (e) {
        releaseErr = e as Error;
      }
    }
    lock.release(releaseErr);
  }
}

export function startScheduler() {
  let running = false;
  let stopped = false;
  let activeRun: Promise<void> | null = null;
  const tick = () => {
    if (running || stopped) return;
    running = true;
    activeRun = cycle()
      .catch((e) => {
        console.error('collection cycle failed', safeError(e));
      })
      .finally(() => {
        running = false;
        activeRun = null;
      });
  };
  const initialTimer = setTimeout(tick, 5_000);
  const intervalTimer = setInterval(tick, cfg.COLLECT_MINUTES * 60_000);
  initialTimer.unref?.();
  intervalTimer.unref?.();

  return async function stopScheduler() {
    stopped = true;
    clearTimeout(initialTimer);
    clearInterval(intervalTimer);
    if (activeRun) await activeRun;
  };
}
