export type Status = 'ok' | 'wn' | 'cr' | 'in';

export const ACTIVITY_WINDOWS = [30, 90, 180] as const;
export type ActivityDays = typeof ACTIVITY_WINDOWS[number];

export type ServiceKey =
  | 'exchange' | 'sharepoint' | 'onedrive' | 'teams' | 'entra'
  | 'defender' | 'intune' | 'purview' | 'licensing' | 'health';

export interface Kpi {
  label: string;
  value: string;
  status: Status;
  statusText: string;
  hint: string;
  overview?: true;
  /** Counts for the service page selector. The default value is the 90-day count. */
  activityCounts?: Record<ActivityDays, number>;
}

export interface DataTable {
  title: string;
  columns: string[];
  rows: string[][];
  rowStatuses?: (Status | undefined)[];
}

export type ChartTone = 'primary' | 'danger' | 'warning' | 'success' | 'info' | 'muted' | 'purple' | 'teal';

export interface ChartSeries {
  key: string;
  label: string;
  tone: ChartTone;
}

export interface TimeSeriesChart {
  id: string;
  kind: 'timeseries';
  variant: 'stacked-bar' | 'area' | 'line';
  title: string;
  subtitle?: string;
  unit?: string;
  compact?: boolean;
  series: ChartSeries[];
  points: {
    label: string;
    values: Record<string, number>;
  }[];
  referenceLine?: { label: string; value: number };
}

export interface BarChart {
  id: string;
  kind: 'bars';
  orientation?: 'vertical' | 'horizontal';
  title: string;
  subtitle?: string;
  unit?: string;
  compact?: boolean;
  items: {
    label: string;
    value: number;
    secondaryValue?: number;
    secondaryLabel?: string;
    tone?: ChartTone;
    detail?: string;
  }[];
}

export interface ProgressListChart {
  id: string;
  kind: 'progress';
  title: string;
  subtitle?: string;
  items: {
    label: string;
    value: number;
    max: number;
    valueText: string;
    tone: ChartTone;
    detail?: string;
  }[];
}

export interface MetricGridChart {
  id: string;
  kind: 'metrics';
  title: string;
  subtitle?: string;
  items: {
    label: string;
    value: string;
    share?: string;
    tone?: ChartTone;
    detail?: string;
  }[];
}

export type ServiceChart = TimeSeriesChart | BarChart | ProgressListChart | MetricGridChart;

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
  charts?: ServiceChart[];
}

/** Read-only observations, not Maester execution results or a compliance score. */
export interface PostureFinding {
  id: string;
  title: string;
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

export type DeliveryResult =
  | { state: 'matched'; observedAt: string; defenderAction: 'Delivered' | 'Junked' | 'Blocked' | 'Replaced' }
  | { state: 'notFound' | 'ambiguous' | 'unavailable' };

export interface CorrelatedInsight {
  id: string;
  severity: Status;
  title: string;
  detail: string;
  services: ServiceKey[];
}

export interface HealthIssueItem {
  id: string;
  title: string;
  service: string;
  classification: string;
  status: string;
  impactDescription?: string;
  feature?: string;
  startDateTime?: string;
  lastModifiedDateTime?: string;
  posts?: { createdDateTime?: string; description: string }[];
}

export interface MessageCenterItem {
  id: string;
  title: string;
  services: string[];
  category: string;
  severity?: string;
  isMajorChange?: boolean;
  actionRequiredByDateTime?: string;
  lastModifiedDateTime?: string;
  startDateTime?: string;
  body?: string;
}

export interface HealthItems {
  issues: HealthIssueItem[];
  messages: MessageCenterItem[];
}

export interface ServiceSnapshot {
  service: ServiceKey;
  collectedAt: string;
  kpis: Kpi[];
  tables: DataTable[];
  charts?: ServiceChart[];
  error?: string;
  notImplemented?: boolean;
  pending?: boolean;
  findings?: InsightResult[];
  posture?: PostureFinding[];
  deliveryLookup?: boolean;
  healthItems?: HealthItems;
}

export interface OverviewPayload {
  services: ServiceSnapshot[];
  insights: CorrelatedInsight[];
}

export type AuditService =
  | 'entra'
  | 'exchange'
  | 'sharepoint'
  | 'onedrive'
  | 'teams'
  | 'defender'
  | 'intune'
  | 'purview'
  | 'other';

export type AuditSource = 'entra' | 'purview';

export const AUDIT_HOURS = [24, 72, 168] as const;
export type AuditHours = typeof AUDIT_HOURS[number];

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  source: AuditSource;
  service: AuditService;
  rawService: string;
  category: string;
  activity: string;
  actor: string;
  target: string;
  result: string;
  ipAddress?: string;
}

export interface AuditSourceStatus {
  state: 'ready' | 'running' | 'unavailable' | 'failed';
  count: number;
  detail?: string;
}

export interface AuditLogsPayload {
  hours: AuditHours;
  collectedAt: string;
  entries: AuditLogEntry[];
  sources: {
    entra: AuditSourceStatus;
    purview: AuditSourceStatus;
  };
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
  { key: 'health', label: 'Health', group: 'Operations' },
];
