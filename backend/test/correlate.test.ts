import { describe, expect, it } from 'vitest';
import { correlateInsights } from '../src/insights/correlate';
import { measure, present, unavailable } from '../src/insights/evidence';
import { deviceKey } from '../src/insights/history';
import type { ServiceSnapshot } from '@hub/shared';

const snap = (partial: Partial<ServiceSnapshot> & Pick<ServiceSnapshot, 'service'>): ServiceSnapshot => ({
  collectedAt: new Date().toISOString(),
  kpis: [],
  tables: [],
  ...partial,
});

describe('present finding tables', () => {
  const tid = '11111111-1111-1111-1111-111111111111';
  const own = { title: 'Collector table', columns: ['A'], rows: [['1']] };
  const ready = (id: Parameters<typeof unavailable>[0]) => {
    const f = unavailable(id, 'Review');
    Object.assign(f.evidence, { state: 'ready', status: 'wn', asOf: new Date().toISOString() });
    f.tables = [{ title: `${id} table`, columns: ['B'], rows: [['2']] }];
    return f;
  };

  it.each([['entra', 'I02'], ['intune', 'I07'], ['exchange', 'I14']] as const)(
    'keeps %s %s rows on the finding without merging them into the page tables', (service, id) => {
      const out = present(snap({ service, tables: [own], findings: [ready(id)] }), tid);
      expect(out.tables).toEqual([own]);
      expect(out.findings?.[0].tables.map((t) => t.title)).toEqual([`${id} table`]);
    });

  it('does not merge SharePoint finding tables, which open from their counts', () => {
    const out = present(snap({ service: 'sharepoint', tables: [own], findings: [ready('I06'), ready('I26')] }), tid);
    expect(out.tables.map((t) => t.title)).toEqual(['Collector table']);
    expect(out.findings?.flatMap((f) => f.tables.map((t) => t.title))).toEqual(['I06 table', 'I26 table']);
  });

  it('leaves the OneDrive collector table unchanged', () => {
    expect(present(snap({ service: 'onedrive', tables: [own] }), tid).tables).toEqual([own]);
  });
});

describe('insight cards without a result', () => {
  const tid = '11111111-1111-1111-1111-111111111111';
  it.each([
    ['warming', 'Building history'], ['incomplete', 'Incomplete'], ['unavailable', 'Unavailable'],
  ] as const)('keeps every card and shows %s as "%s"', (state, statusText) => {
    const f = unavailable('I06', 'Review');
    f.evidence.state = state;
    expect(present(snap({ service: 'sharepoint', findings: [f] }), tid).kpis).toMatchObject([
      { label: 'Sites reaching allocation within 30 days', value: 'n/a', status: 'in', statusText },
      { label: 'Storage added, 14 days', value: 'n/a', status: 'in', statusText },
    ]);
  });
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
    expect(present(stored, tid).findings).toHaveLength(1);
    expect(correlateInsights([present(stored, tid)])).toHaveLength(1);
    for (const override of [{ pending: true }, { error: 'failed' }, { collectedAt: '2020-01-01' }]) {
      expect(correlateInsights([{ ...stored, ...override }])).toEqual([]);
    }
    f.evidence.state = 'incomplete';
    expect(correlateInsights([stored])).toEqual([]);
    f.evidence.asOf = '2020-01-01';
    expect(present(stored, tid).findings?.[0]).toMatchObject({
      evidence: { state: 'delayed' }, tables: [],
      kpis: [
        { label: 'Sign-in failure clusters, last hour', value: 'n/a', status: 'in', statusText: 'Delayed' },
        { label: 'Apps with enough sign-ins to detect clusters', value: 'n/a', status: 'in', statusText: 'Delayed' },
      ],
    });
    expect((await measure(tid, 'I02', async () => { throw new Error('Graph 403'); }))[0].evidence.state).toBe('unavailable');
  });

  it('does not derive new alerts from retired Exchange signals', () => {
    const insights = correlateInsights([
      snap({
        service: 'exchange',
        kpis: [
          { label: 'External auto-forwarding', value: '2', status: 'cr', statusText: '', hint: '' },
          { label: 'Domains without DMARC enforcement', value: '1', status: 'wn', statusText: '', hint: '' },
        ],
      }),
    ]);
    expect(insights).toEqual([]);
  });
});