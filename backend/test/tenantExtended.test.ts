import { describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { defender, health, intune } from '../src/collectors/tenant';
import { onedrive } from '../src/collectors/usage';

vi.mock('../src/exchange/client', () => ({
  ExchangeError: class extends Error {},
  exchangeFor: () => ({
    hasAppRole: async () => false,
    quarantineRequested: async () => ({ rows: [], warned: false }),
  }),
}));

const TID = '11111111-1111-4111-8111-111111111111';
const DAY = 86_400_000;
const GB = 1024 ** 3;
const isoOffset = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const dateOffset = (days: number) => isoOffset(days).slice(0, 10);
const kpiOf = (out: { kpis: { label: string; value: string; status: string }[] }, label: string) =>
  out.kpis.find((k) => k.label === label)!;

/** Answers the incident and alert queues. Without incidents, access to them is denied. */
const queues = (incidents: object[] | null, alerts: object[] = []) => async (path: string) => {
  if (path.startsWith('/security/alerts_v2')) return { rows: alerts, truncated: false };
  if (!incidents) throw new Error('Graph 403');
  return { rows: incidents, truncated: false };
};

describe('health, intune, defender, and onedrive collectors', () => {
  it('maps real Microsoft Graph service names and reads all message center pages in health', async () => {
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
    expect(kpiOf(out, 'Message center changes needing action')).toMatchObject({ value: '2', statusText: '1 overdue' });
    expect(kpiOf(out, 'Workloads with open issues').status).toBe('in');
    expect(out.healthItems?.issues).toHaveLength(4);
    expect(out.healthItems?.messages).toHaveLength(2);
    expect(out.healthItems?.messages[0]?.body).toBe('Action required\nUpdate connectors.');
    expect(list).toHaveBeenCalledWith('/admin/serviceAnnouncement/messages?$top=100');
    expect(out.charts).toBeUndefined();
  });

  it('normalizes 0001-01-01 APNs sentinel, formats expired certs, and reads the shared device inventory in intune', async () => {
    const list = vi.fn(async (_path: string) => [{ deviceName: 'Laptop-1', operatingSystem: 'Windows', complianceState: 'noncompliant' }]);
    const base = {
      count: vi.fn(async () => 1),
      list,
    };

    const unconfigured = await intune({
      ...base,
      get: vi.fn(async () => ({ expirationDateTime: '0001-01-01T00:00:00Z' })),
    } as unknown as Graph, 't');
    expect(kpiOf(unconfigured, 'Apple push certificate').value).toBe('n/a');
    expect(list).toHaveBeenCalledWith(expect.stringContaining('/deviceManagement/managedDevices?$select=id,deviceName'));
    expect(kpiOf(unconfigured, 'Non-compliant devices').value).toBe('1');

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
      sample: queues(null, [{ title: 'Phish', severity: 'high' }]),
      hunt: async () => { throw new Error('Graph 403'); },
    } as unknown as Graph;
    const out = await defender(g, TID);
    expect(kpiOf(out, 'Open incidents').value).toBe('n/a');
    expect(kpiOf(out, 'Open Defender for Office 365 alerts').value).toBe('1');
    expect(kpiOf(out, 'Email threat detections').value).toBe('n/a');
  });

  it('collects Defender email threat KPIs via EmailEvents KQL hunting query', async () => {
    const hunt = vi.fn(async () => [{
      SPAM: 142,
      HSPM: 38,
      PHISH: 19,
      HPHISH: 7,
      MALWARE: '3',
      SPOOF: 11,
      QUARANTINED: 64,
    }]);
    const g = {
      sample: queues([]),
      hunt,
    } as unknown as Graph;

    const out = await defender(g, TID);
    // The second query lists the quarantined messages. These rows do not fit it, so no list opens.
    // The third query counts malicious mail in the Inbox.
    expect(hunt).toHaveBeenCalledTimes(3);
    expect(kpiOf(out, 'Emails last seen in quarantine')).not.toHaveProperty('listKey');
    const query = (hunt.mock.calls[0] as unknown as [string])[0];
    expect(query).toContain('EmailEvents');
    expect(query).toContain('parse_json(ConfidenceLevel)');
    expect(query).toContain('SPAM =');
    expect(query).toContain('HSPM =');
    expect(query).toContain('PHISH =');
    expect(query).toContain('HPHISH =');
    expect(query).toContain('MALWARE =');
    expect(query).toContain('SPOOF =');
    expect(query).toContain('QUARANTINED =');

    expect(kpiOf(out, 'Emails last seen in quarantine')).toMatchObject({ value: '64', status: 'in', statusText: '30 days' });
    expect(out.kpis.some((k) => k.label === 'SPAM emails')).toBe(false);
    expect(query).toContain('by Day = format_datetime');
  });

  it('aggregates daily Defender EmailEvents rows into 30-day timeseries charts and summed KPIs', async () => {
    const day0 = dateOffset(0);
    const day1 = dateOffset(-1);
    const hunt = vi.fn(async () => [
      { Day: day1, SPAM: 40, HSPM: 10, PHISH: 5, HPHISH: 2, MALWARE: 1, SPOOF: 3, QUARANTINED: 15 },
      { Day: day0, SPAM: 60, HSPM: 15, PHISH: 8, HPHISH: 3, MALWARE: 0, SPOOF: 4, QUARANTINED: 25 },
    ]);
    const g = {
      sample: queues([{ title: 'Inc 1', severity: 'high', createdDateTime: isoOffset(-1) }], [{ title: 'Alert 1', severity: 'medium' }]),
      hunt,
    } as unknown as Graph;

    const out = await defender(g, TID);
    expect(kpiOf(out, 'Emails last seen in quarantine').value).toBe('40');

    const threatChart = out.charts?.find((c) => c.id === 'defender-email-threats-30d');
    const quarantineChart = out.charts?.find((c) => c.id === 'defender-quarantined-30d');
    const severityChart = out.charts?.find((c) => c.id === 'defender-severity-breakdown');

    expect(threatChart?.kind).toBe('timeseries');
    if (threatChart?.kind === 'timeseries') {
      expect(threatChart.points).toHaveLength(30);
      expect(threatChart.points[29]?.values.SPAM).toBe(60);
      expect(threatChart.points[28]?.values.PHISH).toBe(5);
      expect(threatChart.points[0]?.values.SPAM).toBe(0);
    }
    expect(quarantineChart?.kind).toBe('timeseries');
    if (quarantineChart?.kind === 'timeseries') {
      expect(quarantineChart.points).toHaveLength(30);
      expect(quarantineChart.points[29]?.values.QUARANTINED).toBe(25);
    }
    expect(severityChart?.kind).toBe('grouped-bars');
  });

  it('degrades email threat KPIs when hunting returns malformed rows', async () => {
    const g = {
      sample: queues([]),
      hunt: async () => [{ SPAM: -1 }],
    } as unknown as Graph;

    const out = await defender(g, TID);
    expect(kpiOf(out, 'Email threat detections').value).toBe('n/a');
    expect(out.kpis.some((k) => k.label === 'SPAM emails')).toBe(false);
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
    expect(fresh.charts?.some((c) => c.id === 'onedrive-quota-distribution')).toBe(false);
    expect(fresh.charts?.some((c) => c.id === 'onedrive-storage-activity')).toBe(true);
  });
});
