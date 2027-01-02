import { describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { siteOwners } from '../src/insights/siteOwners';

const group = (n: number) => ({
  id: `11111111-1111-1111-1111-${String(n).padStart(12, '0')}`, groupTypes: ['Unified'], onPremisesSyncEnabled: null,
});
const root = (n: number) => ({ status: 200, body: { id: `site${n}`, webUrl: `https://example.sharepoint.com/sites/${n}` } });
const nobody = { status: 200, body: { value: [] } };
const user = { id: 'a', '@odata.type': '#microsoft.graph.user' };

describe('I26 mapped group owners', () => {
  it('limits the scope to supported group roots, including users beyond page one', async () => {
    const list = vi.fn().mockResolvedValueOnce([group(1), group(2), group(3),
      { ...group(4), onPremisesSyncEnabled: true }, { ...group(5), groupTypes: [] }]).mockResolvedValueOnce([user]);
    const batch = vi.fn().mockResolvedValueOnce([root(1), root(2), { status: 404 }])
      .mockResolvedValueOnce([nobody, { status: 200, body: { value: [], '@odata.nextLink': 'next' } }]);
    const onList = vi.fn();
    const result = await siteOwners({ list, batch } as unknown as Graph, onList);
    expect(batch.mock.calls[0][0]).toHaveLength(3);
    expect(batch.mock.calls[1][0]).toHaveLength(2);
    expect(list).toHaveBeenLastCalledWith(`/groups/${group(2).id}/owners?$select=id,accountEnabled,userType`);
    expect(result.evidence.coverage).toContain('2 of 3');
    expect(result.tables).toEqual([]);
    expect(onList).toHaveBeenCalledWith([{ id: 'site1', url: root(1).body.webUrl, group: undefined }]);
  });

  it.each([
    [{ status: 403 }, nobody, 'unavailable'],
    [{ status: 404 }, nobody, 'incomplete'],
    [root(1), { status: 429 }, 'incomplete'],
    [root(1), { status: 200, body: { value: [{ id: 'missing-type' }] } }, 'incomplete'],
  ])('does not infer ownership from incomplete responses', async (site, owners, state) => {
    const batch = vi.fn().mockResolvedValueOnce([site]).mockResolvedValueOnce([owners]);
    const result = await siteOwners({ list: async () => [group(1)], batch } as unknown as Graph);
    expect(result).toMatchObject({ evidence: { state, status: 'in' }, kpis: [], tables: [] });
  });

  it('reports a measured zero when a user is visible', async () => {
    const batch = vi.fn().mockResolvedValueOnce([root(1)]).mockResolvedValueOnce([{ status: 200, body: { value: [user] } }]);
    const result = await siteOwners({ list: async () => [group(1)], batch } as unknown as Graph);
    expect(result.kpis[0]).toMatchObject({ status: 'ok', value: '0' });
  });
});
