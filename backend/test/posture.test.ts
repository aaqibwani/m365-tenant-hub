import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceSnapshot } from '@hub/shared';
import { cfg } from '../src/config';
import type { Graph } from '../src/graph';
import { present } from '../src/insights/evidence';
import { checks } from '../src/posture/catalog';
import { collectionGraph, collectPosture } from '../src/posture/run';

const tid = '10000000-0000-4000-8000-100000000000';
const now = Date.parse('2026-12-22T04:24:00Z');
const settings = {
  sharingCapability: 'externalUserAndGuestSharing', sharingDomainRestrictionMode: 'none',
  isLegacyAuthProtocolsEnabled: false, isResharingByExternalUsersEnabled: false,
};
afterEach(() => { delete cfg.GRAPH_INSIGHTS[tid]; });

describe('native configuration insights', () => {
  it('has a unique opt-in and documented read-only permissions for each source', async () => {
    const guide = await readFile(new URL('../../docs/native-graph.md', import.meta.url), 'utf8');
    const rows = guide.split(/\r?\n/).filter(line => line.startsWith('| `'));
    expect(rows).toHaveLength(checks.length);
    expect(new Set(checks.map(check => check.id)).size).toBe(checks.length);
    for (const check of checks) {
      expect(check.id).toMatch(/^[a-z][a-zA-Z0-9]+$/);
      expect(check.permissions.length).toBeGreaterThan(0);
      const documented = rows.find(line => line.startsWith(`| \`${check.id}\` |`))?.split('|')[2];
      expect(documented?.trim()).toBe(check.permissions.map(permission => `\`${permission}\``).join(', '));
      for (const permission of check.permissions) {
        expect(permission).toMatch(/\.Read(\.|$)/);
        expect(permission).not.toContain('Write');
      }
    }
  });

  it('executes only enabled checks on the correct workload and never shares data across collections', async () => {
    const get = vi.fn(async () => settings);
    const g = { get } as unknown as Graph;
    cfg.GRAPH_INSIGHTS[tid] = ['sharingControls'];
    expect(await collectPosture(g, tid, 'exchange')).toEqual([]);
    expect(await collectPosture(g, 'unconfigured', 'sharepoint')).toEqual([]);
    expect(get).not.toHaveBeenCalled();
    const first = collectionGraph(g);
    await first.get('/admin/sharepoint/settings');
    expect(await collectPosture(first, tid, 'sharepoint')).toMatchObject([{ id: 'sharingControls', state: 'ready', status: 'wn' }]);
    expect(get).toHaveBeenCalledTimes(1);
    await collectPosture(collectionGraph(g), tid, 'sharepoint');
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('isolates failed sources, hides raw errors and never treats missing observations as healthy', async () => {
    cfg.GRAPH_INSIGHTS[tid] = ['sharedSignIn', 'mailOverrides'];
    const g = { list: async (path: string) => {
      if (path.startsWith('/users')) throw new Error('Graph 403 private@example.org');
      return [{ loggedDateTime: 'invalid' }];
    } } as unknown as Graph;
    const findings = await collectPosture(g, tid, 'exchange', now);
    expect(findings).toMatchObject([
      { id: 'sharedSignIn', status: 'in', state: 'unavailable' },
      { id: 'mailOverrides', status: 'in', state: 'incomplete' },
    ]);
    expect(JSON.stringify(findings)).not.toContain('private@');
  });

  it('filters disabled checks and removes stale detail even on snapshots with no operational findings', async () => {
    cfg.GRAPH_INSIGHTS[tid] = ['sharingControls'];
    const g = { get: async () => settings } as unknown as Graph;
    const posture = await collectPosture(g, tid, 'sharepoint', now);
    posture[0].table = { title: 'Details', columns: ['Data'], rows: [['example']] };
    const snapshot: ServiceSnapshot = { service: 'sharepoint', collectedAt: new Date(now).toISOString(), kpis: [], tables: [], posture };
    expect(present(snapshot, tid, now).posture?.[0].status).toBe('wn');
    expect(present(snapshot, 'unconfigured', now).posture).toEqual([]);
    const expired = present(snapshot, tid, now + cfg.COLLECT_MINUTES * 120_000 + 1);
    expect(expired.posture?.[0]).toMatchObject({ state: 'delayed', status: 'in' });
    expect(expired.posture?.[0].table).toBeUndefined();
    expect(expired.posture?.[0].detail).not.toContain('Anyone');
    expect(snapshot.posture?.[0].table).toBeDefined();
  });
});
