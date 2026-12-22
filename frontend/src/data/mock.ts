import { SERVICES, type OverviewPayload, type ServiceKey, type ServiceSnapshot } from '@hub/shared';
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
    return { services: demoSnapshots, insights: [], maester: undefined };
  },

  async lookupUser(upn: string) {
    return {
      upn,
      hits: demoSnapshots.flatMap((snapshot) =>
        snapshot.tables.flatMap((table) =>
          table.rows
            .filter((row) => row.join(' ').toLowerCase().includes(upn.toLowerCase()))
            .map((row) => ({
              service: snapshot.service,
              source: table.title,
              columns: table.columns,
              row,
            })),
        ),
      ),
    };
  },

  async getService(key) {
    const snapshot = byKey.get(key);
    if (!snapshot) throw new Error(`No demo data for service: ${key}`);
    return snapshot;
  },

  async refreshAll() {},

  async refreshService(_key) {},
};
