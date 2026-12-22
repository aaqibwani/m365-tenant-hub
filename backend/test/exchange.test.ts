import { describe, expect, it, vi } from 'vitest';
import * as graph from '../src/graph';
import { collect } from '../src/collectors';
import { cfg } from '../src/config';
import { graphSnapshot } from '../src/store';

describe('Graph-only service collection', () => {
  it('preserves native mailbox checks on report denial without other data sources', async () => {
    const tid = '11111111-1111-4111-8111-111111111111';
    const report = vi.fn().mockRejectedValue(new Error('Graph 403'));
    const list = vi.fn().mockResolvedValue([]);
    const spy = vi.spyOn(graph, 'graphFor').mockReturnValue({ report, list } as unknown as graph.Graph);
    cfg.GRAPH_INSIGHTS[tid] = ['sharedSignIn'];
    try {
      const out = await collect(tid, 'exchange');
      expect(report.mock.calls).toEqual([
        ["/reports/getMailboxUsageDetail(period='D30')?$format=text/csv"],
        ["/reports/getMailboxUsageMailboxCounts(period='D7')"],
      ]);
      expect(list.mock.calls).toEqual([['/users?$select=id,accountEnabled,mail,userType&$top=999']]);
      expect(out.kpis).toMatchObject([
        { label: 'Total user mailboxes', value: 'n/a' }, { label: 'Mailboxes usage', value: 'n/a' },
      ]);
      expect(out.tables).toEqual([]);
      expect(out.posture?.map(f => f.id)).toEqual(['sharedSignIn']);
    } finally {
      spy.mockRestore();
      delete cfg.GRAPH_INSIGHTS[tid];
    }
  });

  it('treats legacy mixed snapshots as cache misses for dashboard and user lookup', () => {
    const old = { service: 'exchange' as const, collectedAt: new Date().toISOString(), kpis: [],
      tables: [{ title: 'External forwarding', columns: ['Mailbox'], rows: [['old@example.org']] }] };
    expect(graphSnapshot(old)).toBeUndefined();
    const current = { ...old, tables: [] };
    expect(graphSnapshot({ ...current, source: 'graph-v1' })).toEqual(current);
  });
});
