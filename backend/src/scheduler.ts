import { SERVICES, type ServiceKey } from '@hub/shared';
import { collect } from './collectors';
import { cfg } from './config';
import { applyTrends } from './insights/trends';
import { activeTenants, pool, prune, saveSnapshot } from './store';

export const inflight = new Set<string>();
const lastRefresh = new Map<string, number>();

// Returns 0 and starts the cooldown, or the seconds the caller still has to wait.
export function refreshWait(key: string) {
  const left = Math.ceil(((lastRefresh.get(key) ?? 0) + cfg.REFRESH_COOLDOWN_SECONDS * 1000 - Date.now()) / 1000);
  if (left > 0) return left;
  lastRefresh.set(key, Date.now());
  return 0;
}

export async function collectAndStore(tid: string, service: ServiceKey) {
  const key = `${tid}:${service}`;
  if (inflight.has(key)) return;
  inflight.add(key);
  try {
    let snap = await collect(tid, service);
    snap = await applyTrends(tid, snap);
    await saveSnapshot(tid, snap);
  } catch (e) {
    console.error(`storing ${key} failed`, e);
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

async function cycle() {
  const lock = await pool.connect();
  let held = false;
  try {
    // An advisory lock makes sure only one instance runs a cycle at a time.
    held = (await lock.query('select pg_try_advisory_lock(4242) as ok')).rows[0].ok;
    if (!held) return;
    for (const tid of await activeTenants()) {
      await collectTenant(tid);
      await prune(tid);
    }
  } finally {
    if (held) await lock.query('select pg_advisory_unlock(4242)');
    lock.release();
  }
}

export function startScheduler() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await cycle();
    } catch (e) {
      console.error('collection cycle failed', e);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 5_000);
  setInterval(tick, cfg.COLLECT_MINUTES * 60_000);
}
