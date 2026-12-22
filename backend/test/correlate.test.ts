import { describe, expect, it } from 'vitest';
import { correlateInsights } from '../src/insights/correlate';
import { measure, present, unavailable } from '../src/insights/evidence';
import { deviceKey } from '../src/insights/history';
import { cfg } from '../src/config';
import type { ServiceSnapshot } from '@hub/shared';

const snap = (partial: Partial<ServiceSnapshot> & Pick<ServiceSnapshot, 'service'>): ServiceSnapshot => ({
  collectedAt: new Date().toISOString(),
  kpis: [],
  tables: [],
  ...partial,
});

describe('correlateInsights', () => {
  it('isolates keys and suppresses disabled, incomplete and stale findings even on old snapshots', async () => {
    const tid = '11111111-1111-1111-1111-111111111111';
    expect(deviceKey(tid, ' ABC ')).toBe(deviceKey(tid, 'abc'));
    expect(deviceKey(tid, 'ABC')).not.toBe(deviceKey('other', 'ABC'));
    const f = unavailable('I02', 'Retry');
    const collectedAt = new Date().toISOString();
    Object.assign(f.evidence, { state: 'ready', status: 'wn', asOf: collectedAt });
    const kpi = { label: 'High-risk users', value: '2', status: 'cr' as const, statusText: '', hint: '' };
    f.kpis = [{ ...kpi, label: 'Clusters' }];
    const stored = snap({ service: 'entra', collectedAt, findings: [f], kpis: [kpi, { ...kpi, label: 'Sign-in failures, 24h', value: '400' }] });
    expect(present(stored, tid).findings).toEqual([]);
    expect(correlateInsights([present(stored, tid)])).toEqual([]);
    expect(await measure(tid, 'I02', async () => { throw new Error('disabled'); })).toEqual([]);
    cfg.GRAPH_INSIGHTS[tid] = ['I02'];
    try {
      expect(correlateInsights([present(stored, tid)])).toHaveLength(1);
      for (const override of [{ pending: true }, { error: 'failed' }, { collectedAt: '2020-01-01' }]) {
        expect(correlateInsights([{ ...stored, ...override }])).toEqual([]);
      }
      f.evidence.state = 'incomplete';
      expect(correlateInsights([stored])).toEqual([]);
      f.evidence.asOf = '2020-01-01';
      expect(present(stored, tid).findings?.[0]).toMatchObject({ evidence: { state: 'delayed' }, kpis: [], tables: [] });
      expect((await measure(tid, 'I02', async () => { throw new Error('Graph 403'); }))[0].evidence.state).toBe('unavailable');
    } finally {
      delete cfg.GRAPH_INSIGHTS[tid];
    }
  });

  it('flags external forward with weak DMARC', () => {
    const insights = correlateInsights([
      snap({
        service: 'exchange',
        kpis: [
          { label: 'External auto-forwarding', value: '2', status: 'cr', statusText: '', hint: '' },
          { label: 'Domains without DMARC enforcement', value: '1', status: 'wn', statusText: '', hint: '' },
        ],
      }),
    ]);
    expect(insights.some((i) => i.id === 'bec-dmarc-forward')).toBe(true);
  });
});