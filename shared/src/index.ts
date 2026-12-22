export type Status = 'ok' | 'wn' | 'cr' | 'in';

export type ServiceKey =
  | 'exchange' | 'sharepoint' | 'onedrive' | 'teams' | 'entra'
  | 'defender' | 'intune' | 'purview' | 'licensing' | 'health';

export interface Kpi {
  label: string;
  value: string;
  status: Status;
  statusText: string;
  hint: string;
  /** Compared to an older snapshot when history exists (e.g. 7d). */
  trend?: 'up' | 'down' | 'flat';
  trendDetail?: string;
}

export interface DataTable {
  title: string;
  columns: string[];
  rows: string[][];
}

export interface InsightEvidence {
  id: 'I14' | 'I06' | 'I02' | 'I07' | 'I26';
  title: string;
  state: 'ready' | 'warming' | 'incomplete' | 'delayed' | 'unavailable';
  asOf?: string;
  coverage: string;
  confidence: 'high' | 'medium' | 'unknown';
  action: string;
  detail: string;
  deviceContext?: string;
  auditContext?: string;
  status: Status;
}

export interface InsightResult {
  evidence: InsightEvidence;
  kpis: Kpi[];
  tables: DataTable[];
}

/** Read-only observations, not Maester execution results or a compliance score. */
export interface PostureFinding {
  id: string;
  title: string;
  /** Absent for the original, directly collected Graph checks. */
  source?: 'worker' | 'snapshot';
  observedAt?: string;
  refs: string[];
  permissions: string[];
  status: Status;
  state: 'ready' | 'unavailable' | 'incomplete' | 'delayed';
  detail: string;
  coverage: string;
  action: string;
  table?: DataTable;
}

export interface DeliveryInput {
  messageId: string;
  recipient: string;
  start: string;
  end: string;
}

export interface DeliveryResult {
  state: 'matched' | 'notFound' | 'ambiguous' | 'unavailable';
  status?: string;
  receivedAt?: string;
  events?: { at: string; event: string }[];
  defenderAction?: string;
  defenderUnavailable?: boolean;
}

export interface CorrelatedInsight {
  id: string;
  severity: Status;
  title: string;
  detail: string;
  services: ServiceKey[];
}

export interface MaesterSummary {
  collectedAt: string;
  passCount: number;
  failCount: number;
  skippedCount: number;
  posturePct: number;
  topFailures: { id: string; title: string; severity?: string }[];
}

export interface ServiceSnapshot {
  service: ServiceKey;
  collectedAt: string;
  kpis: Kpi[];
  tables: DataTable[];
  error?: string;
  notImplemented?: boolean;
  pending?: boolean;
  findings?: InsightResult[];
  posture?: PostureFinding[];
  deliveryLookup?: boolean;
}

export interface OverviewPayload {
  services: ServiceSnapshot[];
  insights: CorrelatedInsight[];
  maester?: MaesterSummary;
}

export interface UserLookupHit {
  service: ServiceKey;
  source: string;
  columns: string[];
  row: string[];
}

export const SERVICES: { key: ServiceKey; label: string; group: string }[] = [
  { key: 'exchange', label: 'Exchange Online', group: 'Workloads' },
  { key: 'sharepoint', label: 'SharePoint Online', group: 'Workloads' },
  { key: 'onedrive', label: 'OneDrive', group: 'Workloads' },
  { key: 'teams', label: 'Microsoft Teams', group: 'Workloads' },
  { key: 'entra', label: 'Entra ID', group: 'Security and identity' },
  { key: 'defender', label: 'Defender for Office 365', group: 'Security and identity' },
  { key: 'intune', label: 'Intune', group: 'Security and identity' },
  { key: 'purview', label: 'Purview', group: 'Security and identity' },
  { key: 'licensing', label: 'Licensing', group: 'Operations' },
  { key: 'health', label: 'Service health', group: 'Operations' },
];
