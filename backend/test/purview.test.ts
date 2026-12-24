import { describe, expect, it } from 'vitest';
import type { Graph } from '../src/graph';
import { purview } from '../src/collectors/purview';

const DAY = 86_400_000;
const isoAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const kpiOf = (out: { kpis: { label: string; value: string }[] }, label: string) =>
  out.kpis.find((k) => k.label === label)!;

describe('purview collector', () => {
  it('handles open/resolved DLP alerts, eDiscovery cases, missing dates, and missing titles', async () => {
    const g = {
      get: async () => ({
        value: [
          { title: 'PCI leak', status: 'new', severity: 'high', createdDateTime: isoAgo(5) },
          { title: null, status: 'inProgress', severity: 'low', createdDateTime: undefined },
          { title: 'Resolved item', status: 'resolved', severity: 'high', createdDateTime: isoAgo(10) },
        ],
      }),
      list: async () => [
        { displayName: 'Case Old', status: 'active', createdDateTime: isoAgo(400), lastModifiedDateTime: isoAgo(2) },
        { displayName: 'Case Undated', status: 'active', createdDateTime: undefined, lastModifiedDateTime: isoAgo(1) },
        { displayName: 'Case Closed', status: 'closed', createdDateTime: isoAgo(500), lastModifiedDateTime: isoAgo(10) },
      ],
    } as unknown as Graph;

    const out = await purview(g, 't');
    expect(kpiOf(out, 'Open DLP alerts').value).toBe('2');
    expect(kpiOf(out, 'DLP alerts open over 3 days').value).toBe('1');
    expect(kpiOf(out, 'Open eDiscovery cases').value).toBe('2');
    expect(kpiOf(out, 'eDiscovery cases open over a year').value).toBe('1');
    expect(out.tables[0].rows).toEqual([['PCI leak', '1'], ['Untitled alert', '1']]);
    expect(out.charts?.some((c) => c.id === 'purview-dlp-severity')).toBe(true);
    expect(out.charts?.some((c) => c.id === 'purview-dlp-backlog-age')).toBe(true);
  });

  it('reports n/a independently when either permission is denied', async () => {
    const g = {
      get: async () => { throw new Error('Graph 403'); },
      list: async () => [{ displayName: 'Active', status: 'active', createdDateTime: isoAgo(10), lastModifiedDateTime: isoAgo(1) }],
    } as unknown as Graph;

    const out = await purview(g, 't');
    expect(kpiOf(out, 'Open DLP alerts').value).toBe('n/a');
    expect(kpiOf(out, 'Open eDiscovery cases').value).toBe('1');
  });
});
