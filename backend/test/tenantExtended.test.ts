import { describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { defender, health, intune } from '../src/collectors/tenant';
import { onedrive } from '../src/collectors/usage';

const DAY = 86_400_000;
const GB = 1024 ** 3;
const isoOffset = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const dateOffset = (days: number) => isoOffset(days).slice(0, 10);
const kpiOf = (out: { kpis: { label: string; value: string; status: string }[] }, label: string) =>
  out.kpis.find((k) => k.label === label)!;

describe('health, intune, defender, and onedrive collectors', () => {
  it('maps real Microsoft Graph service names and caps message center paging in health', async () => {
    const list = vi.fn(async (path: string, _maxPages?: number) => {
      if (path.includes('/issues')) {
        return [
          { service: 'Exchange Online', title: 'Delay', classification: 'incident', startDateTime: isoOffset(-1) },
          { service: 'Exchange', title: 'Dup', classification: 'advisory', startDateTime: isoOffset(-2) },
          { service: 'SharePoint Online', title: 'Slow', classification: 'advisory', startDateTime: isoOffset(-1) },
          { service: 'Microsoft Entra', title: 'Login', classification: 'incident', startDateTime: isoOffset(-1) },
        ];
      }
      return [
        {
          id: 'MC1001',
          title: 'Upcoming Exchange change',
          category: 'planForChange',
          services: ['Exchange Online'],
          actionRequiredByDateTime: isoOffset(10),
          lastModifiedDateTime: isoOffset(-1),
          body: { content: '<p>Action required<br/>Update connectors.</p>' },
        },
        { id: 'MC1002', title: 'Past change', category: 'stayInformed', actionRequiredByDateTime: isoOffset(-10) },
      ];
    });
    const out = await health({ list } as unknown as Graph, 't');
    expect(kpiOf(out, 'Active incidents').value).toBe('2');
    expect(kpiOf(out, 'Workloads with open issues').value).toBe('3');
    expect(kpiOf(out, 'Active advisories').value).toBe('2');
    expect(kpiOf(out, 'Message center changes needing action').value).toBe('1');
    expect(out.healthItems?.issues).toHaveLength(4);
    expect(out.healthItems?.messages).toHaveLength(2);
    expect(out.healthItems?.messages[0]?.body).toBe('Action required\nUpdate connectors.');
    expect(list).toHaveBeenCalledWith('/admin/serviceAnnouncement/messages?$top=100', 1);
  });

  it('normalizes 0001-01-01 APNs sentinel, formats expired certs, and caps device sample paging in intune', async () => {
    const list = vi.fn(async () => [{ deviceName: 'Laptop-1', operatingSystem: 'Windows' }]);
    const base = {
      count: vi.fn(async () => 1),
      list,
    };

    const unconfigured = await intune({
      ...base,
      get: vi.fn(async () => ({ expirationDateTime: '0001-01-01T00:00:00Z' })),
    } as unknown as Graph, 't');
    expect(kpiOf(unconfigured, 'Apple push certificate').value).toBe('n/a');
    expect(list).toHaveBeenCalledWith(expect.stringContaining('$top=200'), 1);

    const expired = await intune({
      ...base,
      get: vi.fn(async () => ({ expirationDateTime: isoOffset(-5) })),
    } as unknown as Graph, 't');
    const apnsKpi = kpiOf(expired, 'Apple push certificate');
    expect(apnsKpi.status).toBe('cr');
    expect(apnsKpi.value).toMatch(/^Expired \d+d ago$/);
  });

  it('keeps Defender alerts visible when SecurityIncident.Read.All is denied', async () => {
    const g = {
      list: async () => { throw new Error('Graph 403'); },
      get: async () => ({
        value: [{ title: 'Phish', severity: 'high', serviceSource: 'microsoftDefenderForOffice365' }],
      }),
    } as unknown as Graph;
    const out = await defender(g, 't');
    expect(kpiOf(out, 'Open incidents').value).toBe('n/a');
    expect(kpiOf(out, 'Open Defender for Office 365 alerts').value).toBe('1');
  });

  it('rejects stale reports, excludes null isDeleted rows, and guards NaN usage in onedrive', async () => {
    const stale = await onedrive({
      report: async () => [
        { reportRefreshDate: dateOffset(-10), ownerPrincipalName: 'u@c.com', storageUsedInBytes: GB, storageAllocatedInBytes: 10 * GB, lastActivityDate: dateOffset(-11), isDeleted: false },
      ],
    } as unknown as Graph, 't');
    expect(kpiOf(stale, 'Accounts usage').value).toBe('n/a');

    const fresh = await onedrive({
      report: async () => [
        { reportRefreshDate: dateOffset(0), ownerPrincipalName: 'ok@c.com', storageUsedInBytes: 9 * GB, storageAllocatedInBytes: 10 * GB, lastActivityDate: dateOffset(-1), isDeleted: false },
        { reportRefreshDate: dateOffset(0), ownerPrincipalName: 'bad@c.com', storageUsedInBytes: Number.NaN, storageAllocatedInBytes: 10 * GB, lastActivityDate: dateOffset(-1), isDeleted: false },
        { reportRefreshDate: dateOffset(0), ownerPrincipalName: 'unknown@c.com', storageUsedInBytes: 5 * GB, storageAllocatedInBytes: 10 * GB, lastActivityDate: dateOffset(-1), isDeleted: null },
      ],
    } as unknown as Graph, 't');
    expect(kpiOf(fresh, 'Accounts at 90% of quota or more').value).toBe('1');
    expect(kpiOf(fresh, 'Total storage used').value).toBe('9.0 GB');
  });
});
