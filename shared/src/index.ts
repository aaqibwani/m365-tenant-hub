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
  /** Set when the items behind this count can be opened. Older snapshots do not have it. */
  listKey?: DetailListKey | HealthListKey;
}

export type EntityKind =
  | 'user' | 'team' | 'teams-app' | 'device' | 'incident' | 'alert' | 'case' | 'email'
  | 'mailbox' | 'site' | 'drive' | 'credential' | 'sku';

/** What one collection stores. Several KPIs can open the same source with a different filter. */
export const DETAIL_SOURCES = {
  teams: { service: 'teams', kind: 'team', columns: ['Team', 'Last activity', 'Visibility'] },
  'teams-apps': { service: 'teams', kind: 'teams-app', columns: ['App', 'Version'] },
  devices: { service: 'intune', kind: 'device', columns: ['Device', 'Platform', 'Last check-in'] },
  incidents: { service: 'defender', kind: 'incident', columns: ['Incident', 'Severity', 'Created'] },
  'mail-alerts': { service: 'defender', kind: 'alert', columns: ['Alert', 'Severity', 'Created'] },
  quarantine: { service: 'defender', kind: 'email', columns: ['Email', 'Threat', 'Received'] },
  'dlp-alerts': { service: 'purview', kind: 'alert', columns: ['Alert', 'Severity', 'Created'] },
  cases: { service: 'purview', kind: 'case', columns: ['Case', 'Created', 'Last changed'] },
  mailboxes: { service: 'exchange', kind: 'mailbox', columns: ['Mailbox', 'Used', 'Last activity'] },
  sites: { service: 'sharepoint', kind: 'site', columns: ['Site', 'Last activity'] },
  'site-storage': { service: 'sharepoint', kind: 'site', columns: ['Site', 'Used', 'Last activity'] },
  'mailbox-capacity': { service: 'exchange', kind: 'mailbox', columns: ['Mailbox', 'Used', 'Prohibit send · ETA'] },
  'site-growth': { service: 'sharepoint', kind: 'site', columns: ['Site', 'Used', 'Reported allocation · ETA'] },
  drives: { service: 'onedrive', kind: 'drive', columns: ['Account', 'Used', 'Last activity'] },
  users: { service: 'entra', kind: 'user', columns: ['User', 'Type', 'Last sign-in'] },
  'users-without-mfa': { service: 'entra', kind: 'user', columns: ['User', 'Admin'] },
  'risky-users': { service: 'entra', kind: 'user', columns: ['User', 'Risk updated'] },
  credentials: { service: 'entra', kind: 'credential', columns: ['App', 'Type', 'Expires'] },
  skus: { service: 'licensing', kind: 'sku', columns: ['License', 'Assigned', 'Available'] },
} as const satisfies Record<string, { service: ServiceKey; kind: EntityKind; columns: readonly string[] }>;

export type DetailSource = keyof typeof DETAIL_SOURCES;

/**
 * Lists that a KPI can open, keyed by the value used in the page URL. `tag` picks the items of
 * the source that belong to the list. Keys that end in a number of days follow the activity selector.
 */
export const DETAIL_LISTS = {
  'teams-all': { source: 'teams', tag: 'all', title: 'All teams' },
  'teams-active-30': { source: 'teams', tag: 'active-30', title: 'Teams active in the last 30 days' },
  'teams-active-90': { source: 'teams', tag: 'active-90', title: 'Teams active in the last 90 days' },
  'teams-active-180': { source: 'teams', tag: 'active-180', title: 'Teams active in the last 180 days' },
  'teams-inactive-30': { source: 'teams', tag: 'inactive-30', title: 'Teams inactive for 30 days or more' },
  'teams-inactive-90': { source: 'teams', tag: 'inactive-90', title: 'Teams inactive for 90 days or more' },
  'teams-inactive-180': { source: 'teams', tag: 'inactive-180', title: 'Teams inactive for 180 days or more' },
  'teams-ownerless': { source: 'teams', tag: 'ownerless', title: 'Teams without an owner' },
  'teams-public': { source: 'teams', tag: 'public', title: 'Public teams' },
  'teams-guests': { source: 'teams', tag: 'guests', title: 'Teams with guests' },
  'teams-shared': { source: 'teams', tag: 'shared', title: 'Teams with shared channels' },
  'teams-apps-pending': { source: 'teams-apps', tag: 'all', title: 'Custom apps awaiting approval' },
  'devices-noncompliant': { source: 'devices', tag: 'all', title: 'Non-compliant devices' },
  'devices-by-platform': { source: 'devices', tag: 'platform', title: 'Non-compliant devices by platform' },
  'incidents-open': { source: 'incidents', tag: 'all', title: 'Open incidents' },
  'incidents-high': { source: 'incidents', tag: 'high', title: 'High-severity incidents' },
  'mail-alerts-open': { source: 'mail-alerts', tag: 'all', title: 'Open Defender for Office 365 alerts' },
  'emails-quarantined': { source: 'quarantine', tag: 'all', title: 'Quarantined emails' },
  'dlp-alerts-open': { source: 'dlp-alerts', tag: 'all', title: 'Open DLP alerts' },
  'dlp-alerts-stale': { source: 'dlp-alerts', tag: 'stale', title: 'DLP alerts open over 3 days' },
  'cases-open': { source: 'cases', tag: 'all', title: 'Open eDiscovery cases' },
  'cases-old': { source: 'cases', tag: 'old', title: 'eDiscovery cases open over a year' },
  'mailboxes-near-quota': { source: 'mailboxes', tag: 'near', title: 'Mailboxes at 90% of quota or more' },
  'mailboxes-inactive': { source: 'mailboxes', tag: 'idle', title: 'Mailboxes inactive for 90 days' },
  'mailboxes-to-review': { source: 'mailbox-capacity', tag: 'review', title: 'Mailboxes reaching a limit within 30 days' },
  'sites-to-review': { source: 'site-growth', tag: 'review', title: 'Sites reaching allocation within 30 days' },
  'sites-all': { source: 'sites', tag: 'all', title: 'All sites' },
  'sites-active-30': { source: 'sites', tag: 'active-30', title: 'Sites active in the last 30 days' },
  'sites-active-90': { source: 'sites', tag: 'active-90', title: 'Sites active in the last 90 days' },
  'sites-active-180': { source: 'sites', tag: 'active-180', title: 'Sites active in the last 180 days' },
  'sites-inactive-30': { source: 'sites', tag: 'inactive-30', title: 'Sites inactive for 30 days or more' },
  'sites-inactive-90': { source: 'sites', tag: 'inactive-90', title: 'Sites inactive for 90 days or more' },
  'sites-inactive-180': { source: 'sites', tag: 'inactive-180', title: 'Sites inactive for 180 days or more' },
  'sites-near-allocation': { source: 'site-storage', tag: 'near', title: 'Sites at 90% of reported allocation or more' },
  'drives-near-quota': { source: 'drives', tag: 'near', title: 'Accounts at 90% of quota or more' },
  'drives-inactive': { source: 'drives', tag: 'idle', title: 'Accounts inactive for 90 days' },
  'users-all': { source: 'users', tag: 'all', title: 'All users' },
  'users-active-30': { source: 'users', tag: 'active-30', title: 'Users active in the last 30 days' },
  'users-active-90': { source: 'users', tag: 'active-90', title: 'Users active in the last 90 days' },
  'users-active-180': { source: 'users', tag: 'active-180', title: 'Users active in the last 180 days' },
  'users-disabled': { source: 'users', tag: 'disabled', title: 'Disabled users' },
  'users-guest': { source: 'users', tag: 'guest', title: 'Guest users' },
  'users-without-mfa': { source: 'users-without-mfa', tag: 'all', title: 'Users without MFA' },
  'users-high-risk': { source: 'risky-users', tag: 'all', title: 'High-risk users' },
  'credentials-expiring': { source: 'credentials', tag: 'all', title: 'App credentials expiring in 30 days' },
  'skus-low': { source: 'skus', tag: 'low', title: 'Licenses nearly out of seats' },
  'skus-over': { source: 'skus', tag: 'over', title: 'Over-assigned licenses' },
} as const satisfies Record<string, { source: DetailSource; tag: string; title: string }>;

export type DetailListKey = keyof typeof DETAIL_LISTS;

export const isDetailListKey = (value: unknown): value is DetailListKey =>
  typeof value === 'string' && Object.hasOwn(DETAIL_LISTS, value);

/** The list together with what its source defines. */
export function detailList(key: DetailListKey): {
  source: DetailSource; tag: string; title: string; service: ServiceKey; kind: EntityKind; columns: readonly string[];
} {
  const list = DETAIL_LISTS[key];
  return { ...DETAIL_SOURCES[list.source], ...list };
}

/** Health lists are built in the browser from the items that the snapshot already contains. */
export const HEALTH_LISTS = {
  'health-incidents': 'Active incidents',
  'health-advisories': 'Active advisories',
  'health-workloads': 'Workloads with open issues',
  'health-changes': 'Message center changes needing action',
} as const;

export type HealthListKey = keyof typeof HEALTH_LISTS;

export const isHealthListKey = (value: unknown): value is HealthListKey =>
  typeof value === 'string' && Object.hasOwn(HEALTH_LISTS, value);

/** Same list for another activity window, for example teams-active-90 to teams-active-30. */
export const listKeyForDays = (key: string, days: ActivityDays) => key.replace(/-(?:30|90|180)$/, `-${days}`);

/** The activity window a list key stands for, if any. */
export const listKeyDays = (key: string | null | undefined): ActivityDays | undefined =>
  ACTIVITY_WINDOWS.find((days) => key?.endsWith(`-${days}`));
export const DETAIL_PAGE_SIZE = 50;
export const DETAIL_MAX_ITEMS = 5000;
export const DETAIL_MAX_SEARCH = 100;

export interface DetailListItem {
  /** Opaque reference. Never a name, address or directory ID. */
  ref: string;
  title: string;
  subtitle?: string;
  /** Values for the columns after the first. */
  cells: string[];
}

export interface DetailListPage {
  key: DetailListKey;
  state: 'ready' | 'stale' | 'unavailable';
  /** Why the list is stale or unavailable, and what to do about it. */
  reason?: string;
  collectedAt?: string;
  items: DetailListItem[];
  /** The KPI count, which can be higher than the number of stored items. */
  total: number;
  truncated: boolean;
  /** Limits of the data behind the list, such as a capped source or concealed names. */
  notes?: string[];
  /** Stored items that match the search. */
  matches: number;
  page: number;
  pages: number;
}

export interface DetailSection {
  title: string;
  state: 'ready' | 'permission' | 'unavailable';
  fields?: { label: string; value: string }[];
  values?: string[];
  note?: string;
}

export interface EntityDetail {
  ref: string;
  kind: EntityKind;
  title: string;
  subtitle?: string;
  collectedAt: string;
  sections: DetailSection[];
  /** Page for this item in a Microsoft portal. Checked by the server. */
  link?: { label: string; url: string };
}

/** Searches titles and subtitles, then returns one page. Out-of-range pages return the last one. */
export function pageDetailItems<T extends { title: string; subtitle?: string }>(
  items: T[], { page = 1, search = '' }: { page?: number; search?: string } = {},
): { items: T[]; matches: number; page: number; pages: number } {
  const term = search.trim().toLowerCase();
  const found = term
    ? items.filter((item) => `${item.title}\n${item.subtitle ?? ''}`.toLowerCase().includes(term))
    : items;
  const pages = Math.max(1, Math.ceil(found.length / DETAIL_PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * DETAIL_PAGE_SIZE;
  return { items: found.slice(start, start + DETAIL_PAGE_SIZE), matches: found.length, page: current, pages };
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
  /** Optional route to the underlying incident, message, service, or insight view. */
  path?: string;
}

export interface HealthIssueItem {
  id: string;
  title: string;
  service: string;
  /** The name that "Workloads with open issues" counts. Several services can share one. */
  workload?: string;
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
  /** Issues left out because the snapshot keeps a limited number. */
  omittedIssues?: number;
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
