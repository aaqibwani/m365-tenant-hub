import type { PostureFinding, ServiceKey } from '@hub/shared';
import type { Graph } from '../graph';
import { deviceInventoryPath } from '../collectors/devices';
import { userActivityPath } from '../collectors/inventory';
import { mfaReportPath } from '../collectors/mfa';
import { checks } from './catalog';
import { mailboxDirectory } from './mail';
import type { PostureCheck } from './types';

const sharedLists = new Set([mailboxDirectory, userActivityPath, mfaReportPath, deviceInventoryPath]);

// Per service collection only. Share settings with the existing collector and
// reuse the directory reads across checks without retaining them globally.
export function collectionGraph(g: Graph): Graph {
  const reads = new Map<string, Promise<unknown>>();
  function once<T>(path: string, read: () => Promise<T>): Promise<T> {
    if (!reads.has(path)) {
      const pending = read().catch((err) => {
        reads.delete(path);
        throw err;
      });
      reads.set(path, pending);
    }
    return reads.get(path) as Promise<T>;
  }
  return {
    ...g,
    get: path => path === '/admin/sharepoint/settings' ? once(path, () => g.get(path)) : g.get(path),
    list: (path, maxPages) => maxPages === undefined && sharedLists.has(path)
      ? once(path, () => g.list(path)) : g.list(path, maxPages),
  };
}

async function observe(check: PostureCheck, graph: Graph, now: number): Promise<PostureFinding> {
  const { id, title, permissions, refs } = check;
  const meta = { id, title, permissions, refs };
  try {
    return { ...meta, state: 'ready', ...await check.run(graph, now) };
  } catch (error) {
    // Never expose raw Graph errors, identifiers, request URLs or validation input.
    const message = error instanceof Error ? error.message : '';
    const denied = /^Graph 40[13]\b/.test(message);
    const incomplete = /pagination|continuation|Incomplete Graph|Graph 429|Graph 50[234]|Graph retry deferred/.test(message)
      || (error instanceof Error && error.name === 'ZodError');
    return {
      ...meta, state: incomplete ? 'incomplete' : 'unavailable', status: 'in', coverage: 'Not measured',
      detail: denied ? 'Graph denied access to this source.' : 'Graph did not return a usable data set.',
      action: denied ? 'Check the listed application permissions, tenant consent, scope and licensing.'
        : 'Verify source availability and retry the collection.',
    };
  }
}

export async function collectPosture(g: Graph, _tid: string, service: ServiceKey, now = Date.now()) {
  const active = checks.filter(check => check.service === service);
  const results: PostureFinding[] = [];
  for (let i = 0; i < active.length; i += 2) {
    results.push(...await Promise.all(active.slice(i, i + 2).map(check => observe(check, g, now))));
  }
  return results;
}
