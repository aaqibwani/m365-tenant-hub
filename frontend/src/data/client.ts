import {
  detailList,
  type AuditHours,
  type AuditLogsPayload,
  type DeliveryInput,
  type DeliveryResult,
  type DetailListKey,
  type DetailListPage,
  type EntityDetail,
  type OverviewPayload,
  type ServiceKey,
  type ServiceSnapshot,
} from '@hub/shared';
import { api } from '../api';

export interface DashboardClient {
  readonly isDemo: boolean;
  getOverview(): Promise<OverviewPayload>;
  getService(key: ServiceKey): Promise<ServiceSnapshot>;
  refreshAll(): Promise<void>;
  refreshService(key: ServiceKey): Promise<void>;
  getAuditLogs(hours: AuditHours, refresh?: boolean): Promise<AuditLogsPayload>;
  lookupDelivery(input: DeliveryInput): Promise<DeliveryResult>;
  getDetailList(key: DetailListKey, query: { page: number; search: string }): Promise<DetailListPage>;
  getDetailItem(key: DetailListKey, ref: string): Promise<EntityDetail>;
}

const DEMO_STORAGE_KEY = 'm365-hub-demo-mode';
const envDemo = import.meta.env.DEV && import.meta.env.VITE_USE_MOCK_DATA === 'true';

function readInitialDemoState(): boolean {
  if (envDemo) return true;
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === 'true') {
      window.sessionStorage.setItem(DEMO_STORAGE_KEY, 'true');
      return true;
    }
    return window.sessionStorage.getItem(DEMO_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

let demoActive = readInitialDemoState();
const listeners = new Set<() => void>();

export function isDemoMode(): boolean {
  return demoActive;
}

export function setDemoMode(enabled: boolean): void {
  const next = envDemo ? true : enabled;
  if (demoActive === next) return;
  demoActive = next;
  try {
    if (next) window.sessionStorage.setItem(DEMO_STORAGE_KEY, 'true');
    else window.sessionStorage.removeItem(DEMO_STORAGE_KEY);
  } catch {
    // Ignore storage access errors in restricted browser contexts.
  }
  for (const listener of listeners) listener();
}

export function subscribeDemoMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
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

  lookupDelivery: (input) => api<DeliveryResult>('/delivery', 'POST', input),

  getDetailList: (key, query) =>
    api<DetailListPage>(`/services/${detailList(key).service}/lists/${key}`, 'POST', query),

  getDetailItem: (key, ref) =>
    api<EntityDetail>(`/services/${detailList(key).service}/lists/${key}/item`, 'POST', { ref }),
};

let demoClientPromise: Promise<DashboardClient> | undefined;

const getClient = async (): Promise<DashboardClient> => {
  if (!isDemoMode()) return liveClient;

  demoClientPromise ??= import('./mock').then(({ mockClient }) => mockClient);
  return demoClientPromise;
};

export const dashboardClient: DashboardClient = {
  get isDemo() {
    return isDemoMode();
  },

  getOverview: async () => (await getClient()).getOverview(),

  getService: async (key) => (await getClient()).getService(key),

  refreshAll: async () => (await getClient()).refreshAll(),

  refreshService: async (key) => (await getClient()).refreshService(key),

  getAuditLogs: async (hours, refresh) => (await getClient()).getAuditLogs(hours, refresh),

  lookupDelivery: async (input) => (await getClient()).lookupDelivery(input),

  getDetailList: async (key, query) => (await getClient()).getDetailList(key, query),

  getDetailItem: async (key, ref) => (await getClient()).getDetailItem(key, ref),
};

// This endpoint always uses the authenticated backend.
export const getConsentInfo = () =>
  api<{ consentUrl: string }>('/me');
