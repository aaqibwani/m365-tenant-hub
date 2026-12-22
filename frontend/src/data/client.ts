import type { OverviewPayload, ServiceKey, ServiceSnapshot, UserLookupHit } from '@hub/shared';
import { api } from '../api';

export interface DashboardClient {
  readonly isDemo: boolean;
  getOverview(): Promise<OverviewPayload>;
  getService(key: ServiceKey): Promise<ServiceSnapshot>;
  refreshAll(): Promise<void>;
  refreshService(key: ServiceKey): Promise<void>;
  lookupUser(upn: string): Promise<{ upn: string; hits: UserLookupHit[] }>;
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

  lookupUser: (upn) => api<{ upn: string; hits: UserLookupHit[] }>(`/users/${encodeURIComponent(upn)}`),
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

  lookupUser: async (upn) => (await getClient()).lookupUser(upn),
};

// This endpoint always uses the authenticated backend.
export const getConsentInfo = () =>
  api<{ consentUrl: string }>('/me');
