import {
  detailList,
  type AuditHours,
  type AuditLogsPayload,
  type CapacityInput,
  type ChangeInput,
  type ChangeRecord,
  type ChangesView,
  type DeliveryInput,
  type DeliveryResult,
  type DetailListKey,
  type DetailListPage,
  type DetailListQuery,
  type EntityDetail,
  type ExchangeConfiguration,
  type OverviewPayload,
  type ServiceKey,
  type ServiceSnapshot,
  type StorageView,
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
  getDetailList(key: DetailListKey, query: DetailListQuery): Promise<DetailListPage>;
  getDetailItem(key: DetailListKey, ref: string): Promise<EntityDetail>;
  getChanges(): Promise<ChangesView>;
  saveChange(messageId: string, input: ChangeInput): Promise<ChangeRecord>;
  getStorage(): Promise<StorageView>;
  getExchangeConfiguration(): Promise<ExchangeConfiguration>;
  saveCapacity(input: CapacityInput): Promise<NonNullable<StorageView['capacity']>>;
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

  getChanges: () => api('/services/health/changes'),

  saveChange: (messageId, input) => api(`/services/health/changes/${encodeURIComponent(messageId)}`, 'POST', input),

  getStorage: () => api('/services/sharepoint/storage-capacity'),

  getExchangeConfiguration: () => api('/services/exchange/configuration'),

  saveCapacity: (input) => api('/services/sharepoint/storage-capacity', 'POST', input),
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

  getChanges: async () => (await getClient()).getChanges(),

  saveChange: async (messageId, input) => (await getClient()).saveChange(messageId, input),

  getStorage: async () => (await getClient()).getStorage(),

  getExchangeConfiguration: async () => (await getClient()).getExchangeConfiguration(),

  saveCapacity: async (input) => (await getClient()).saveCapacity(input),
};

// This endpoint always uses the authenticated backend.
export const getConsentInfo = () =>
  api<{ consentUrl: string }>('/me');
