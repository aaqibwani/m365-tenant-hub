import type { AuditHours, AuditLogsPayload, OverviewPayload, ServiceKey, ServiceSnapshot } from '@hub/shared';
import { api } from '../api';

export interface DashboardClient {
  readonly isDemo: boolean;
  getOverview(): Promise<OverviewPayload>;
  getService(key: ServiceKey): Promise<ServiceSnapshot>;
  refreshAll(): Promise<void>;
  refreshService(key: ServiceKey): Promise<void>;
  getAuditLogs(hours: AuditHours, refresh?: boolean): Promise<AuditLogsPayload>;
}

const liveClient: DashboardClient = {
  isDemo: false,

  getOverview: () => api<OverviewPayload>('/overview'),

  getService: (key) => api<ServiceSnapshot>(`/services/${key}`),

  refreshAll: async () => {
    await api<unknown>('/refresh', 'POST');
  },

  refreshService: async (key) => {
    await api<unknown>(`/services/${key}/refresh`, 'POST');
  },

  getAuditLogs: (hours, refresh = false) =>
    api<AuditLogsPayload>(`/audit-logs?hours=${hours}${refresh ? '&refresh=true' : ''}`),
};

const useDemo =
  import.meta.env.DEV && import.meta.env.VITE_USE_MOCK_DATA === 'true';

let demoClientPromise:
  | Promise<DashboardClient>
  | undefined;

const getClient = async (): Promise<DashboardClient> => {
  if (!useDemo) return liveClient;

  demoClientPromise ??= import('./mock').then(({ mockClient }) => mockClient);
  return demoClientPromise;
};

export const dashboardClient: DashboardClient = {
  isDemo: useDemo,

  getOverview: async () => (await getClient()).getOverview(),

  getService: async (key) => (await getClient()).getService(key),

  refreshAll: async () => (await getClient()).refreshAll(),

  refreshService: async (key) => (await getClient()).refreshService(key),

  getAuditLogs: async (hours, refresh) => (await getClient()).getAuditLogs(hours, refresh),
};

// This endpoint always uses the authenticated backend.
export const getConsentInfo = () =>
  api<{ consentUrl: string }>('/me');
