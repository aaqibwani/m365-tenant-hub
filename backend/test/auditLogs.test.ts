import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { classifyAuditService, clearAuditCache, fetchAuditLogs } from '../src/insights/auditLogs';

describe('audit logs', () => {
  beforeEach(() => {
    clearAuditCache();
  });

  it('classifies Purview unified audit services into hub workloads', () => {
    expect(classifyAuditService('Exchange', 'ExchangeAdmin')).toBe('exchange');
    expect(classifyAuditService('SharePoint', 'SharePointFileOperation')).toBe('sharepoint');
    expect(classifyAuditService('OneDrive', 'SharePointFileOperation')).toBe('onedrive');
    expect(classifyAuditService('MicrosoftTeams', 'MicrosoftTeams')).toBe('teams');
    expect(classifyAuditService('ThreatIntelligence', 'Quarantine')).toBe('defender');
    expect(classifyAuditService('SecurityComplianceCenter', 'ComplianceDLPSharePoint')).toBe('purview');
    expect(classifyAuditService('AzureActiveDirectory', 'AzureActiveDirectory')).toBe('entra');
    expect(classifyAuditService('Intune', 'DeviceManagement')).toBe('intune');
    expect(classifyAuditService('CustomApp', 'UnknownType')).toBe('other');
  });

  it('combines Entra directory audits with async Purview unified audit queries', async () => {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const list = vi.fn(async (path: string) => {
      if (path.startsWith('/auditLogs/directoryAudits')) {
        return [
          {
            id: 'e1',
            activityDateTime: '2026-12-23T11:30:00Z',
            activityDisplayName: 'Add member to role',
            category: 'RoleManagement',
            loggedByService: 'Core Directory',
            result: 'success',
            initiatedBy: { user: { userPrincipalName: 'admin@contoso.com', ipAddress: '198.51.100.1' } },
            targetResources: [{ displayName: 'Global Reader', type: 'Role' }],
          },
        ];
      }
      if (path.includes('/security/auditLog/queries/q-1/records')) {
        return [
          {
            id: 'p1',
            createdDateTime: '2026-12-23T11:45:00Z',
            service: 'Exchange',
            auditLogRecordType: 'ExchangeAdmin',
            operation: 'Set-TransportRule',
            userPrincipalName: 'secops@contoso.com',
            objectId: 'External Banner',
            clientIp: '198.51.100.2',
          },
          {
            id: 'p2',
            createdDateTime: '2026-12-23T11:15:00Z',
            service: 'SharePoint',
            auditLogRecordType: 'SharePointSharingOperation',
            operation: 'AnonymousLinkCreated',
            userPrincipalName: 'alex@contoso.com',
            objectId: 'https://contoso.sharepoint.com/sites/Finance',
          },
        ];
      }
      return [];
    });
    const post = vi.fn(async () => ({ id: 'q-1', status: 'running' }));
    const get = vi.fn(async () => ({ id: 'q-1', status: 'succeeded' }));
    const g = { list, post, get } as unknown as Graph;

    // First call starts Purview query and returns Entra logs immediately.
    const first = await fetchAuditLogs(g, 'tenant-a', 24, false, now);
    expect(first.sources.entra).toEqual({ state: 'ready', count: 1 });
    expect(first.sources.purview.state).toBe('running');
    expect(first.entries).toHaveLength(1);
    expect(first.entries[0]).toMatchObject({
      source: 'entra',
      service: 'entra',
      activity: 'Add member to role',
      actor: 'admin@contoso.com',
      target: 'Global Reader',
    });
    expect(post).toHaveBeenCalledTimes(1);

    // Second call polls the existing Purview query and returns merged newest-first logs.
    const second = await fetchAuditLogs(g, 'tenant-a', 24, false, now + 5_000);
    expect(second.sources.purview).toEqual({ state: 'ready', count: 2 });
    expect(second.entries.map((e) => `${e.source}:${e.service}`)).toEqual([
      'purview:exchange',
      'entra:entra',
      'purview:sharepoint',
    ]);
    expect(get).toHaveBeenCalledWith('/security/auditLog/queries/q-1');
  });

  it('reports permission denial cleanly for Purview while keeping Entra logs available', async () => {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const g = {
      list: vi.fn(async () => [
        {
          id: 'e2',
          activityDateTime: '2026-12-23T11:00:00Z',
          activityDisplayName: 'Update user',
          category: 'UserManagement',
          result: 'success',
        },
      ]),
      post: vi.fn(async () => {
        throw new Error('Graph 403');
      }),
      get: vi.fn(),
    } as unknown as Graph;

    const out = await fetchAuditLogs(g, 'tenant-b', 24, false, now);
    expect(out.sources.entra).toEqual({ state: 'ready', count: 1 });
    expect(out.sources.purview.state).toBe('unavailable');
    expect(out.sources.purview.detail).toContain('AuditLogsQuery.Read.All');
    expect(out.entries).toHaveLength(1);
  });
});
