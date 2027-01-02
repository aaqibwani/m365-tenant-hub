import { createHash, createHmac } from 'node:crypto';
import {
  DETAIL_MAX_ITEMS, DETAIL_MAX_SEARCH, DETAIL_PAGE_SIZE, detailList, isDetailListKey,
  type DetailListKey, type DetailSection, type DetailSource, type EntityKind, type HealthListKey, type Kpi,
} from '@hub/shared';
import { z } from 'zod';
import { canTrace, type User } from '../auth';

/** One item as stored. `id` and `live` are never returned by the API. */
export interface StoredItem {
  /** Unique within the source. */
  id: string;
  /** Graph ID for live sections. Left out when the source conceals it, so nothing is looked up. */
  live?: string;
  title: string;
  subtitle?: string;
  cells: string[];
  /** Lists of the source that contain this item. */
  tags: string[];
  link?: string;
  sections: DetailSection[];
}

export interface StoredList {
  source: DetailSource;
  /** The KPI count of each list. A list whose KPI is n/a has no entry. */
  totals: Record<string, number>;
  notes: { tag?: string; text: string }[];
  /** Capped at DETAIL_MAX_ITEMS across all lists of the source. */
  items: StoredItem[];
}

/**
 * Counts and stores the items of a source once. `totals` replaces the counted totals where Graph
 * reported a count for more items than were read.
 */
export function buildList(
  source: DetailSource, all: StoredItem[], tags: readonly string[],
  { totals = {}, notes = [] }: { totals?: Record<string, number>; notes?: StoredList['notes'] } = {},
): StoredList {
  const items = all.filter((item) => item.tags.some((tag) => tags.includes(tag)));
  // A repeated ID would open the wrong item, so later copies get a suffix.
  const seen = new Map<string, number>();
  for (const item of items) {
    const copies = seen.get(item.id) ?? 0;
    seen.set(item.id, copies + 1);
    if (copies) item.id = `${item.id}#${copies}`;
  }
  const byTag = new Map(tags.map((tag) => [tag, [] as StoredItem[]]));
  for (const item of items) for (const tag of item.tags) byTag.get(tag)?.push(item);
  let kept = items;
  if (items.length > DETAIL_MAX_ITEMS) {
    // Shorter lists first, so that a large "all" list does not push out the items that need action.
    const chosen = new Set<StoredItem>();
    for (const group of [...byTag.values()].sort((a, b) => a.length - b.length)) {
      for (const item of group) if (chosen.size < DETAIL_MAX_ITEMS) chosen.add(item);
    }
    kept = items.filter((item) => chosen.has(item));
  }
  return {
    source, notes, items: kept,
    totals: { ...Object.fromEntries([...byTag].map(([tag, group]) => [tag, group.length])), ...totals },
  };
}

/** Lets a KPI open a list. An n/a KPI has nothing behind it. */
export const opens = (kpi: Kpi, listKey: DetailListKey | HealthListKey): Kpi =>
  kpi.value === 'n/a' ? kpi : { ...kpi, listKey };

/** Server-side rules per source. `role: 'trace'` also requires Hub.TraceReader. */
export const LIST_RULES: Record<DetailSource, { role: 'reader' | 'trace'; permission: string }> = {
  teams: { role: 'reader', permission: 'Team.ReadBasic.All and Reports.Read.All' },
  'teams-apps': { role: 'reader', permission: 'AppCatalog.Read.All' },
  devices: { role: 'reader', permission: 'DeviceManagementManagedDevices.Read.All' },
  'grace-devices': { role: 'reader', permission: 'DeviceManagementManagedDevices.Read.All' },
  incidents: { role: 'reader', permission: 'SecurityIncident.Read.All' },
  'mail-alerts': { role: 'reader', permission: 'SecurityAlert.Read.All' },
  quarantine: { role: 'trace', permission: 'ThreatHunting.Read.All' },
  'dlp-alerts': { role: 'reader', permission: 'SecurityAlert.Read.All' },
  cases: { role: 'reader', permission: 'eDiscovery.Read.All' },
  mailboxes: { role: 'reader', permission: 'Reports.Read.All' },
  sites: { role: 'reader', permission: 'Sites.Read.All or Reports.Read.All' },
  'site-storage': { role: 'reader', permission: 'Reports.Read.All' },
  'mailbox-capacity': { role: 'reader', permission: 'Reports.Read.All' },
  'site-growth': { role: 'reader', permission: 'Reports.Read.All' },
  'ownerless-sites': { role: 'reader', permission: 'Group.Read.All and Sites.Read.All' },
  drives: { role: 'reader', permission: 'Reports.Read.All' },
  users: { role: 'reader', permission: 'User.Read.All' },
  'users-without-mfa': { role: 'reader', permission: 'AuditLog.Read.All' },
  'risky-users': { role: 'reader', permission: 'IdentityRiskyUser.Read.All' },
  credentials: { role: 'reader', permission: 'Application.Read.All' },
  skus: { role: 'reader', permission: 'LicenseAssignment.Read.All' },
  'license-errors': { role: 'reader', permission: 'User.Read.All' },
  'expiring-apps': { role: 'reader', permission: 'Application.Read.All' },
  'team-ownership': { role: 'reader', permission: 'Group.Read.All and User.Read.All' },
  'site-ownership': { role: 'reader', permission: 'Group.Read.All, User.Read.All and Sites.Read.All' },
  'dormant-teams': { role: 'reader', permission: 'Reports.Read.All, Group.Read.All, User.Read.All and Sites.Read.All' },
  'dormant-sites': { role: 'reader', permission: 'Reports.Read.All, Group.Read.All, User.Read.All and Sites.Read.All' },
  'inbox-threats': { role: 'trace', permission: 'ThreatHunting.Read.All' },
  'enrollment-failures': { role: 'reader', permission: 'DeviceManagementManagedDevices.Read.All' },
  'mail-delivery': { role: 'reader', permission: 'ExchangeMessageTrace.Read.All' },
  'quarantine-requests': { role: 'reader', permission: 'Exchange.ManageAsApp and a quarantine read role' },
  'policy-deployment': { role: 'reader', permission: 'DeviceManagementConfiguration.Read.All' },
  'direct-routing': { role: 'reader', permission: 'CallRecord-PstnCalls.Read.All or CallRecords.Read.All' },
  'audio-quality': { role: 'reader', permission: 'CallRecords.Read.All' },
};

export const canReadList = (user: User, rule: { role: 'reader' | 'trace' }) =>
  rule.role === 'trace' ? canTrace(user) : user.hasRole;

/** The list for a route, or undefined when the key is unknown or belongs to another service. */
export function listForRoute(service: string, key: string) {
  if (!isDetailListKey(key)) return undefined;
  const list = detailList(key);
  return list.service === service ? { key, ...list } : undefined;
}

export const listInput = z.object({
  page: z.number().int().min(1).max(Math.ceil(DETAIL_MAX_ITEMS / DETAIL_PAGE_SIZE)).default(1),
  search: z.string().max(DETAIL_MAX_SEARCH).default(''),
  platform: z.string().min(1).max(256).optional(),
}).strict();

export const itemInput = z.object({ ref: z.string().regex(/^[A-Za-z0-9_-]{22}$/) }).strict();

// Keyed so that a reference in a URL cannot be matched to a known directory ID.
export const itemRef = (secret: string, tid: string, kind: EntityKind, id: string) =>
  createHmac('sha256', secret).update(JSON.stringify([tid, kind, id])).digest().subarray(0, 16).toString('base64url');

/**
 * ID for a row without a usable name, made from its own values. A row position would open another
 * item after the next collection; with this, a changed row is reported as no longer on the list.
 */
export const rowId = (...values: unknown[]) =>
  `row-${createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32)}`;

// Postgres rejects NUL and unpaired surrogates in jsonb, which would fail the whole snapshot.
export const text = (value: unknown, max = 256) =>
  typeof value === 'string' ? Array.from(value.replace(/[\p{Cc}\p{Cs}]/gu, ' ').trim()).slice(0, max).join('') : '';
export const yesNo = (value: unknown) => (typeof value === 'boolean' ? (value ? 'Yes' : 'No') : 'Unknown');
export const day = (value: unknown, missing = 'Unknown') =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : missing;
export const words = (value: unknown) => {
  const spaced = text(value).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : 'Unknown';
};

/** Usage reports replace names, addresses and URLs with an MD5 hash when the tenant conceals them. */
export const isConcealed = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value.trim());
export const CONCEALED_NOTE =
  'This tenant conceals names in Microsoft 365 usage reports, so some items cannot be identified or looked up. '
  + 'An administrator can change this in the Microsoft 365 admin center under Settings > Org settings > Reports.';

const PORTAL_HOSTS = new Set(['security.microsoft.com', 'purview.microsoft.com', 'compliance.microsoft.com']);

/** Returns the URL only when it is an HTTPS page on a Microsoft portal or a SharePoint site. */
export function portalLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined;
  const allowed = PORTAL_HOSTS.has(url.hostname) || /^[a-z0-9][a-z0-9-]*\.sharepoint\.com$/.test(url.hostname);
  return allowed ? url.href : undefined;
}

export const linkLabel = (url: string) => (new URL(url).hostname.endsWith('.sharepoint.com') ? 'Open site' : 'Open in Microsoft portal');