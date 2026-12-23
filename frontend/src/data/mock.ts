import { SERVICES, type AuditHours, type AuditLogsPayload, type OverviewPayload, type ServiceKey, type ServiceSnapshot } from '@hub/shared';
import type { DashboardClient } from './client';

const collectedAt = new Date().toISOString();

const demoSnapshots: ServiceSnapshot[] = SERVICES.map(({ key }) => ({
  service: key,
  collectedAt,
  kpis: [
    {
      label: 'Configuration checks',
      value: key === 'entra' ? '24' : '18',
      status: 'ok',
      statusText: 'Healthy',
      hint: 'Illustrative demo data. Connect a tenant to view live results.',
    },
    {
      label: 'Items to review',
      value: key === 'defender' ? '3' : '1',
      status: 'wn',
      statusText: 'Review',
      hint: 'This is sample information and does not represent your tenant.',
    },
    {
      label: 'Critical findings',
      value: key === 'entra' ? '1' : '0',
      status: key === 'entra' ? 'cr' : 'ok',
      statusText: key === 'entra' ? 'Action needed' : 'Healthy',
      hint: 'Example finding for demonstrating the dashboard layout.',
    },
  ],
  tables: [
    {
      title: 'Sample findings',
      columns: ['Finding', 'Status', 'Recommendation'],
      rows: [
        ['Review privileged access', 'Review', 'Check role assignments'],
        ['Verify security settings', 'Healthy', 'Continue periodic review'],
      ],
    },
  ],
}));

const byKey = new Map<ServiceKey, ServiceSnapshot>(
  demoSnapshots.map((snapshot) => [snapshot.service, snapshot]),
);

export const mockClient: DashboardClient = {
  isDemo: true,

  async getOverview(): Promise<OverviewPayload> {
    return { services: demoSnapshots, insights: [] };
  },

  async getService(key) {
    const snapshot = byKey.get(key);
    if (!snapshot) throw new Error(`No demo data for service: ${key}`);
    return snapshot;
  },

  async refreshAll() {},

  async refreshService(_key) {},

  async getAuditLogs(hours: AuditHours): Promise<AuditLogsPayload> {
    const now = Date.now();
    return {
      hours,
      collectedAt: new Date(now).toISOString(),
      sources: {
        entra: { state: 'ready', count: 2 },
        purview: { state: 'ready', count: 3 },
      },
      entries: [
        {
          id: 'entra:demo-1',
          timestamp: new Date(now - 10 * 60_000).toISOString(),
          source: 'entra',
          service: 'entra',
          rawService: 'Core Directory',
          category: 'RoleManagement',
          activity: 'Add member to role',
          actor: 'admin@contoso.com',
          target: 'Global Reader',
          result: 'success',
          ipAddress: '198.51.100.12',
        },
        {
          id: 'purview:demo-2',
          timestamp: new Date(now - 25 * 60_000).toISOString(),
          source: 'purview',
          service: 'exchange',
          rawService: 'Exchange',
          category: 'ExchangeAdmin',
          activity: 'Set-TransportRule',
          actor: 'secops@contoso.com',
          target: 'External Warning Banner',
          result: 'logged',
          ipAddress: '198.51.100.44',
        },
        {
          id: 'purview:demo-3',
          timestamp: new Date(now - 55 * 60_000).toISOString(),
          source: 'purview',
          service: 'sharepoint',
          rawService: 'SharePoint',
          category: 'SharePointSharingOperation',
          activity: 'AnonymousLinkCreated',
          actor: 'alex@contoso.com',
          target: 'https://contoso.sharepoint.com/sites/Finance/Q4.xlsx',
          result: 'logged',
          ipAddress: '203.0.113.8',
        },
        {
          id: 'purview:demo-4',
          timestamp: new Date(now - 90 * 60_000).toISOString(),
          source: 'purview',
          service: 'defender',
          rawService: 'ThreatIntelligence',
          category: 'Quarantine',
          activity: 'QuarantineReleaseMessage',
          actor: 'secops@contoso.com',
          target: 'invoice@vendor.example',
          result: 'logged',
        },
        {
          id: 'entra:demo-5',
          timestamp: new Date(now - 120 * 60_000).toISOString(),
          source: 'entra',
          service: 'entra',
          rawService: 'Conditional Access',
          category: 'Policy',
          activity: 'Update conditional access policy',
          actor: 'admin@contoso.com',
          target: 'Require MFA for admins',
          result: 'success',
        },
      ],
    };
  },
};
