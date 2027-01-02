import type { LicenseBasis, STORAGE_PANEL, StoragePool } from './operator';

export * from './calibration';
export * from './exchange';
export * from './operator';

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
  /** What to do about the counted items. Shown in the tooltip and above the list. */
  action?: string;
  overview?: true;
  /** Counts for the service page selector. The default value is the 90-day count. */
  activityCounts?: Record<ActivityDays, number>;
  /** Set when the items behind this count can be opened. Older snapshots do not have it. */
  listKey?: DetailListKey | HealthListKey | typeof STORAGE_PANEL;
  /** What the card would show if it were not in calibration. Set only when it would warn. */
  calibrating?: { status: 'wn' | 'cr'; statusText: string };
}

export type EntityKind =
  | 'user' | 'team' | 'teams-app' | 'device' | 'incident' | 'alert' | 'case' | 'email'
  | 'mailbox' | 'site' | 'drive' | 'credential' | 'sku' | 'enrollment' | 'policy' | 'pstn' | 'stream';

/** What one collection stores. Several KPIs can open the same source with a different filter. */
export const DETAIL_SOURCES = {
  teams: { service: 'teams', kind: 'team', columns: ['Team', 'Last activity', 'Visibility'] },
  'teams-apps': { service: 'teams', kind: 'teams-app', columns: ['App', 'Version'] },
  devices: { service: 'intune', kind: 'device', columns: ['Device', 'Platform', 'Last check-in'] },
  'grace-devices': { service: 'intune', kind: 'device', columns: ['Device', 'Platform', 'Grace ends (UTC)'] },
  incidents: { service: 'defender', kind: 'incident', columns: ['Incident', 'Severity', 'Created'] },
  'mail-alerts': { service: 'defender', kind: 'alert', columns: ['Alert', 'Severity', 'Created'] },
  quarantine: { service: 'defender', kind: 'email', columns: ['Email', 'Threat', 'Received'] },
  'dlp-alerts': { service: 'purview', kind: 'alert', columns: ['Alert', 'Severity', 'Created'] },
  cases: { service: 'purview', kind: 'case', columns: ['Case', 'Created', 'Last changed'] },
  mailboxes: { service: 'exchange', kind: 'mailbox', columns: ['Mailbox', 'Used', 'Last activity'] },
  sites: { service: 'sharepoint', kind: 'site', columns: ['Site', 'Last activity'] },
  'site-storage': { service: 'sharepoint', kind: 'site', columns: ['Site', 'Used', 'Last activity'] },
  'mailbox-capacity': { service: 'exchange', kind: 'mailbox', columns: ['Mailbox', 'Used', 'Send · receive limit'] },
  'site-growth': { service: 'sharepoint', kind: 'site', columns: ['Site', 'Used', 'Reported allocation · ETA'] },
  'ownerless-sites': { service: 'sharepoint', kind: 'site', columns: ['Site', 'Connected group'] },
  drives: { service: 'onedrive', kind: 'drive', columns: ['Account', 'Used', 'Last activity'] },
  users: { service: 'entra', kind: 'user', columns: ['User', 'Type', 'Last sign-in'] },
  'users-without-mfa': { service: 'entra', kind: 'user', columns: ['User', 'Admin'] },
  'risky-users': { service: 'entra', kind: 'user', columns: ['User', 'Risk updated'] },
  credentials: { service: 'entra', kind: 'credential', columns: ['App', 'Type', 'Expires'] },
  skus: { service: 'licensing', kind: 'sku', columns: ['License', 'Assigned', 'Available'] },
  'license-errors': { service: 'licensing', kind: 'user', columns: ['User', 'License', 'Error', 'Since'] },
  'expiring-apps': { service: 'entra', kind: 'credential', columns: ['App', 'Last credential', 'Expires'] },
  'team-ownership': { service: 'teams', kind: 'team', columns: ['Team', 'Enabled internal owners', 'First seen'] },
  'site-ownership': { service: 'sharepoint', kind: 'site', columns: ['Site', 'Enabled internal owners', 'First seen'] },
  'dormant-teams': { service: 'teams', kind: 'team', columns: ['Team', 'Last activity', 'Guests'] },
  'dormant-sites': { service: 'sharepoint', kind: 'site', columns: ['Site', 'Last activity', 'Guests'] },
  'inbox-threats': { service: 'defender', kind: 'email', columns: ['Email', 'Threat', 'Received'] },
  'enrollment-failures': { service: 'intune', kind: 'enrollment', columns: ['Platform and reason', 'Users', 'Usual per day'] },
  'mail-delivery': { service: 'exchange', kind: 'email', columns: ['Status', 'Pending'] },
  'quarantine-requests': { service: 'defender', kind: 'email', columns: ['Status', 'Expires'] },
  'policy-deployment': { service: 'intune', kind: 'policy', columns: ['Errors', 'Conflicts'] },
  'direct-routing': { service: 'teams', kind: 'pstn', columns: ['SIP code', 'Invite (UTC)'] },
  'audio-quality': { service: 'teams', kind: 'stream', columns: ['Jitter', 'Media'] },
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
  'devices-grace-expiring': { source: 'grace-devices', tag: 'all', title: 'Compliance grace expiring within 48 hours' },
  'incidents-open': { source: 'incidents', tag: 'all', title: 'Open incidents' },
  'incidents-high': { source: 'incidents', tag: 'high', title: 'High-severity incidents' },
  'incidents-unassigned': { source: 'incidents', tag: 'unassigned', title: 'Unassigned high-severity incidents' },
  'mail-alerts-open': { source: 'mail-alerts', tag: 'all', title: 'Open Defender for Office 365 alerts' },
  'emails-quarantined': { source: 'quarantine', tag: 'all', title: 'Emails last seen in quarantine' },
  'dlp-alerts-open': { source: 'dlp-alerts', tag: 'all', title: 'Open DLP alerts' },
  'dlp-alerts-stale': { source: 'dlp-alerts', tag: 'stale', title: 'DLP alerts open over 3 days' },
  'dlp-alerts-unassigned': { source: 'dlp-alerts', tag: 'unassigned', title: 'Unassigned high-severity DLP alerts' },
  'cases-open': { source: 'cases', tag: 'all', title: 'Open eDiscovery cases' },
  'cases-old': { source: 'cases', tag: 'old', title: 'eDiscovery cases open over a year' },
  'mailboxes-near-quota': { source: 'mailboxes', tag: 'near', title: 'Mailboxes at 90% of quota or more' },
  'mailboxes-inactive': { source: 'mailboxes', tag: 'idle', title: 'Mailboxes inactive for 90 days' },
  'mailboxes-near-limit': { source: 'mailbox-capacity', tag: 'enforced', title: 'Mailboxes approaching enforced limits' },
  // No card opens the 30-day list any more. It stays so that saved links keep working.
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
  'sites-ownerless': { source: 'ownerless-sites', tag: 'all', title: 'Group sites without an owner' },
  'drives-near-quota': { source: 'drives', tag: 'near', title: 'Accounts at 90% of quota or more' },
  'drives-inactive': { source: 'drives', tag: 'idle', title: 'Accounts inactive for 90 days' },
  'users-all': { source: 'users', tag: 'all', title: 'All users' },
  'users-active-30': { source: 'users', tag: 'active-30', title: 'Users active in the last 30 days' },
  'users-active-90': { source: 'users', tag: 'active-90', title: 'Users active in the last 90 days' },
  'users-active-180': { source: 'users', tag: 'active-180', title: 'Users active in the last 180 days' },
  'users-disabled': { source: 'users', tag: 'disabled', title: 'Disabled users' },
  'users-guest': { source: 'users', tag: 'guest', title: 'Guest users' },
  'users-without-mfa': { source: 'users-without-mfa', tag: 'all', title: 'Users without MFA' },
  'admins-without-mfa-capability': { source: 'users-without-mfa', tag: 'admins', title: 'Administrators without MFA capability' },
  'users-high-risk': { source: 'risky-users', tag: 'all', title: 'High-risk users' },
  'credentials-expired': { source: 'credentials', tag: 'expired', title: 'Expired app credentials' },
  'credentials-expiring': { source: 'credentials', tag: 'expiring', title: 'App credentials expiring in 30 days' },
  'skus-low': { source: 'skus', tag: 'low', title: 'Licenses nearly out of seats' },
  'skus-over': { source: 'skus', tag: 'over', title: 'Over-assigned licenses' },
  'license-errors': { source: 'license-errors', tag: 'all', title: 'License assignment failures' },
  'apps-expiring': { source: 'expiring-apps', tag: 'all', title: 'Apps approaching credential expiry' },
  'teams-weak-ownership': { source: 'team-ownership', tag: 'all', title: 'Teams without resilient ownership' },
  'sites-weak-ownership': { source: 'site-ownership', tag: 'all', title: 'Group sites without resilient ownership' },
  'teams-dormant-guests': { source: 'dormant-teams', tag: 'all', title: 'Dormant teams with guests' },
  'sites-dormant-guests': { source: 'dormant-sites', tag: 'all', title: 'Dormant group sites with guests' },
  'emails-inbox-threats': { source: 'inbox-threats', tag: 'all', title: 'Potential malicious inbox exposure' },
  'enrollment-failures': { source: 'enrollment-failures', tag: 'all', title: 'Enrollment failure clusters' },
  'mail-delivery-exceptions': { source: 'mail-delivery', tag: 'all', title: 'Mail delivery exceptions' },
  'quarantine-release-requests': { source: 'quarantine-requests', tag: 'all', title: 'Pending quarantine release requests' },
  'policy-deployment-errors': { source: 'policy-deployment', tag: 'all', title: 'Persistent policy deployment errors' },
  'direct-routing-failures': { source: 'direct-routing', tag: 'all', title: 'Direct Routing failures' },
  'audio-quality-streams': { source: 'audio-quality', tag: 'all', title: 'Degraded audio quality' },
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
  'health-unassigned-changes': 'Unassigned upcoming changes',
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

export interface DetailListQuery { page: number; search: string; platform?: string }

/** Stored items per platform, most common first. Only the device list has this filter. */
export interface PlatformCount { platform: string; count: number }

/** The first cell of a device is its platform. */
export function platformCounts(items: { cells: string[] }[]): PlatformCount[] {
  const counts = new Map<string, number>();
  for (const { cells: [platform] } of items) counts.set(platform, (counts.get(platform) ?? 0) + 1);
  return [...counts].map(([platform, count]) => ({ platform, count }))
    .sort((a, b) => b.count - a.count || a.platform.localeCompare(b.platform));
}

/** A KPI count as a number. A capped queue shows a minimum such as "5000+". Anything else is null. */
export function kpiCount(value: string | undefined): number | null {
  const cleaned = (value ?? '').trim().replace(/,/g, '').replace(/\+$/, '');
  return /^\d+(?:\.\d+)?$/.test(cleaned) ? Number(cleaned) : null;
}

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
  /** Platforms that the list can be filtered by, counted before the filter. */
  platforms?: PlatformCount[];
  /** Stored items that match the search and filter. */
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

/** One bar per series in each row. The series are never added up, because they can overlap. */
export interface GroupedBarChart {
  id: string;
  kind: 'grouped-bars';
  title: string;
  subtitle?: string;
  series: ChartSeries[];
  items: { label: string; values: Record<string, number> }[];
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

export type ServiceChart = TimeSeriesChart | BarChart | GroupedBarChart | ProgressListChart | MetricGridChart;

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
  /** The check also found a problem that its owning KPI does not count, so it stays listed. */
  beyondKpi?: true;
}

/** Recommended actions of KPIs that no insight covers. They also state the limits of the source. */
export const KPI_ACTIONS = {
  adminMfa: 'Verify the registered methods of each administrator and the authentication methods policy. Review emergency access accounts separately. Capability does not prove that MFA is enforced, and the report can lag by up to 36 hours.',
  incidents: 'Assign an investigator in Defender. Age is measured from creation, because Microsoft does not report when an incident became unassigned. Collection runs every 30 minutes by default, so this does not replace Defender notifications.',
  mailboxes: 'Review usage and quota with the mailbox owners before mail stops.',
  grace: 'Fix the failing compliance rules and contact the device owners before the grace period ends.',
  dlp: 'Assign a compliance review in Purview. Age is measured from creation and does not prove that nobody has triaged the alert.',
  licenseErrors: 'Fix the cause in the Microsoft 365 admin center: free up or buy seats, set the usage location, or remove conflicting plans. Then reprocess the affected users or groups.',
  appExpiry: 'Add a new secret or certificate, deploy it to the app, and verify sign-in before you remove the old one. Confirm with the app owner first, because Microsoft does not report how critical an app is.',
  ownership: 'Assign a primary and a backup owner, both enabled internal accounts.',
  dormant: 'Ask the owner to confirm whether the workspace is still needed. Check retention policies and holds before you archive or delete it, and remove guests who no longer need access.',
  inbox: 'Confirm the current location of each message in Defender Explorer, then remediate it there. The recorded location can lag, and the message may already have been removed.',
  enrollment: 'Check the enrollment restrictions, Intune licenses and certificates for the affected platform.',
  changes: 'Open each change and enter an owner who will prepare for it. Mark it as done when nothing is left to do.',
  storage: 'Remove or archive content that is no longer needed, or buy more storage. If the capacity in the SharePoint admin center differs from the confirmed one, confirm the new value.',
  mailDelivery: 'Review transport rules, connectors and the affected recipients in the Microsoft 365 admin center message trace. This KPI uses the Graph trace API, not Defender Explorer.',
  quarantineRequests: 'Review waiting release requests in the Microsoft Defender portal. The Hub never approves or releases quarantined mail.',
  policyDeployment: 'Fix Intune assignment and targeting for policies with devices in error or conflict. Compare with the Intune admin center deployment report.',
  directRouting: 'Check SBC health, certificates and routing rules for the trunk and direction with SIP 5xx failures.',
  audioQuality: 'Investigate network paths and SBC or Teams media connectivity when jitter stays high. Call records expose organization-wide metadata and need explicit approval.',
} as const;

/**
 * KPIs that own the warning for the same problem as a posture check. The check stays on the
 * Configuration checks page as evidence. `defenderAlerts` is absent: it covers every Defender
 * product, while the alert KPI covers Office 365 only. DLP alerts have their own check.
 */
export const POSTURE_KPIS: Readonly<Record<string, { service: ServiceKey; kpis: readonly string[] }>> = {
  mfaReadiness: { service: 'entra', kpis: ['Administrators without MFA capability', 'Users without MFA'] },
  riskyUsers: { service: 'entra', kpis: ['High-risk users'] },
  appRegistrations: { service: 'entra', kpis: ['Expired app credentials', 'Apps approaching credential expiry', 'App credentials expiring in 30 days'] },
  applePushCertificate: { service: 'intune', kpis: ['Apple push certificate', 'Apple push certificate expires in'] },
  deviceHealth: { service: 'intune', kpis: ['Non-compliant devices'] },
  defenderIncidents: { service: 'defender', kpis: ['Unassigned high-severity incidents', 'High-severity incidents', 'Open incidents'] },
  dlpAlerts: { service: 'purview', kpis: ['Unassigned high-severity DLP alerts', 'Open DLP alerts'] },
};

const SEVERITY: Record<Status, number> = { cr: 2, wn: 1, ok: 0, in: 0 };

/** Whether a KPI already warns at least as strongly about what this check found. An n/a or healthy KPI hides nothing. */
export function coveredByKpi(check: PostureFinding, snapshot: Pick<ServiceSnapshot, 'service' | 'kpis'>): boolean {
  if (!Object.hasOwn(POSTURE_KPIS, check.id) || check.beyondKpi || !SEVERITY[check.status]) return false;
  const owner = POSTURE_KPIS[check.id];
  return owner.service === snapshot.service
    && snapshot.kpis.some((k) => owner.kpis.includes(k.label) && SEVERITY[k.status] >= SEVERITY[check.status]);
}

/** The status of a service page. Healthy needs every check to be current and no held-back warning. */
export function serviceStatus({ kpis, posture = [] }: Pick<ServiceSnapshot, 'kpis' | 'posture'>): Status {
  const all = [...kpis, ...posture];
  const status = (['cr', 'wn', 'ok'] as const).find((level) => all.some((row) => row.status === level)) ?? 'in';
  return status === 'ok' && (posture.some((row) => row.state !== 'ready') || kpis.some((k) => k.calibrating)) ? 'in' : status;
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

/** How long a change stays on the action list after its due date. */
export const OVERDUE_DAYS = 30;

/** Changes due later than `at`, and those that became overdue in the 30 days before it. */
export const messageNeedsAction = (message: { actionRequiredByDateTime?: unknown }, at: number): boolean =>
  typeof message.actionRequiredByDateTime === 'string'
  && Date.parse(message.actionRequiredByDateTime) >= at - OVERDUE_DAYS * 86_400_000;

export interface HealthItems {
  /** Issues left out because the snapshot keeps a limited number. */
  omittedIssues?: number;
  /** Why message center posts could not be read. Without it, an empty list means there are none. */
  messagesUnavailable?: string;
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
  /** Set when the snapshot is read: collection has stopped, so its values are withheld. */
  outOfDate?: true;
  findings?: InsightResult[];
  posture?: PostureFinding[];
  deliveryLookup?: boolean;
  healthItems?: HealthItems;
  /** IDs of every Message Center post. Missing when they could not be read. Migration 006 uses them, and the API removes them. */
  messageIds?: string[];
  /** Stored for the storage runway and removed before the API answers. */
  storagePool?: StoragePool;
  /** Stored to detect a license change and removed before the API answers. */
  licenseBasis?: LicenseBasis;
}

/**
 * What an empty list of findings means. `clear`: every service was read recently and in full.
 * `partial`: every service is current, but some measurements or checks have no result.
 * `unknown`: a service is missing, failed, out of date or not collected yet.
 */
export function findingsCoverage(services: ServiceSnapshot[]): 'clear' | 'partial' | 'unknown' {
  const active = services.filter((s) => !s.notImplemented);
  if (!active.length || active.some((s) => s.error || s.outOfDate || !s.collectedAt || !s.kpis.length)) return 'unknown';
  return active.some((s) => s.kpis.some((k) => k.value === 'n/a') || s.posture?.some((p) => p.state !== 'ready'))
    ? 'partial' : 'clear';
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
