import type {
  AuditHours,
  AuditLogEntry,
  AuditLogsPayload,
  AuditService,
  AuditSourceStatus,
} from '@hub/shared';
import { z } from 'zod';
import type { Graph } from '../graph';

const ENTRA_TTL_MS = 2 * 60_000;
const PURVIEW_TTL_MS = 10 * 60_000;
const PURVIEW_QUERY_MAX_AGE_MS = 30 * 60_000;
const MAX_CACHE_KEYS = 200;

const directoryAuditSchema = z.object({
  id: z.string().min(1),
  activityDateTime: z.string().min(1),
  activityDisplayName: z.string().nullish(),
  category: z.string().nullish(),
  loggedByService: z.string().nullish(),
  result: z.string().nullish(),
  initiatedBy: z.object({
    user: z.object({
      userPrincipalName: z.string().nullish(),
      displayName: z.string().nullish(),
      ipAddress: z.string().nullish(),
    }).nullish(),
    app: z.object({
      displayName: z.string().nullish(),
    }).nullish(),
  }).nullish(),
  targetResources: z.array(z.object({
    displayName: z.string().nullish(),
    userPrincipalName: z.string().nullish(),
    type: z.string().nullish(),
  })).nullish(),
});

const auditQuerySchema = z.object({
  id: z.string().min(1),
  status: z.string().nullish(),
});

const auditRecordSchema = z.object({
  id: z.string().min(1),
  createdDateTime: z.string().min(1),
  service: z.string().nullish(),
  auditLogRecordType: z.string().nullish(),
  operation: z.string().nullish(),
  userPrincipalName: z.string().nullish(),
  userId: z.string().nullish(),
  objectId: z.string().nullish(),
  clientIp: z.string().nullish(),
  userType: z.string().nullish(),
});

function matchService(text: string): AuditService | undefined {
  if (!text) return undefined;
  if (/purview|compliance|dlp|sensitivitylabel|miplabel|ediscovery|informationprotection|retention/.test(text)) return 'purview';
  if (/\bexchange\b|exchangeadmin|exchangeitem|mailbox|transportrule/.test(text)) return 'exchange';
  if (/onedrive/.test(text)) return 'onedrive';
  if (/sharepoint/.test(text)) return 'sharepoint';
  if (/teams/.test(text)) return 'teams';
  if (/defender|threatintelligence|quarantine|airinvestigation|windowdefenderatp|mdo|mde|\bsecurity\b/.test(text)) return 'defender';
  if (/intune|endpointmanager|devicemanagement|\bmdm\b/.test(text)) return 'intune';
  if (/entra|azureactivedirectory|activedirectory|\baad\b|identity/.test(text)) return 'entra';
  if (/\baudit\b/.test(text)) return 'purview';
  return undefined;
}

export function classifyAuditService(service?: string | null, recordType?: string | null): AuditService {
  return matchService((service ?? '').toLowerCase())
    ?? matchService((recordType ?? '').toLowerCase())
    ?? 'other';
}

function isDenied(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : '';
  return /^Graph 40[13]\b/.test(msg);
}

interface EntraCache {
  fetchedAt: number;
  entries: AuditLogEntry[];
  status: AuditSourceStatus;
}

interface PurviewCache {
  queryId?: string;
  startedAt: number;
  completedAt?: number;
  entries: AuditLogEntry[];
  status: AuditSourceStatus;
}

const entraCache = new Map<string, EntraCache>();
const purviewCache = new Map<string, PurviewCache>();
const inflightPurview = new Map<string, Promise<{ entries: AuditLogEntry[]; status: AuditSourceStatus }>>();

function pruneMap<V>(map: Map<string, V>) {
  if (map.size <= MAX_CACHE_KEYS) return;
  const first = map.keys().next().value;
  if (first !== undefined) map.delete(first);
}

export function clearAuditCache() {
  entraCache.clear();
  purviewCache.clear();
  inflightPurview.clear();
}

async function loadEntraAudits(
  g: Graph,
  key: string,
  sinceIso: string,
  forceRefresh: boolean,
  now: number,
): Promise<{ entries: AuditLogEntry[]; status: AuditSourceStatus }> {
  const cached = entraCache.get(key);
  if (!forceRefresh && cached && now - cached.fetchedAt < ENTRA_TTL_MS) {
    return { entries: cached.entries, status: cached.status };
  }

  try {
    const filter = encodeURIComponent(`activityDateTime ge ${sinceIso}`);
    const raw = await g.list<unknown>(
      `/auditLogs/directoryAudits?$filter=${filter}&$orderby=activityDateTime desc&$top=100`,
      2,
    );
    const entries: AuditLogEntry[] = [];
    for (const item of raw) {
      const parsed = directoryAuditSchema.safeParse(item);
      if (!parsed.success) continue;
      const r = parsed.data;
      const actor =
        r.initiatedBy?.user?.userPrincipalName ||
        r.initiatedBy?.user?.displayName ||
        r.initiatedBy?.app?.displayName ||
        'System';
      const firstTarget = r.targetResources?.[0];
      const target =
        firstTarget?.userPrincipalName ||
        firstTarget?.displayName ||
        firstTarget?.type ||
        '—';
      entries.push({
        id: `entra:${r.id}`,
        timestamp: r.activityDateTime,
        source: 'entra',
        service: 'entra',
        rawService: r.loggedByService || 'Microsoft Entra ID',
        category: r.category || 'Directory',
        activity: r.activityDisplayName || 'Directory activity',
        actor,
        target,
        result: r.result || 'unknown',
        ipAddress: r.initiatedBy?.user?.ipAddress || undefined,
      });
    }
    const status: AuditSourceStatus = { state: 'ready', count: entries.length };
    entraCache.set(key, { fetchedAt: now, entries, status });
    pruneMap(entraCache);
    return { entries, status };
  } catch (err) {
    const denied = isDenied(err);
    const status: AuditSourceStatus = {
      state: denied ? 'unavailable' : 'failed',
      count: 0,
      detail: denied
        ? 'Needs AuditLog.Read.All application permission with admin consent.'
        : 'Could not retrieve Entra directory audit logs.',
    };
    return { entries: [], status };
  }
}

async function loadPurviewAudits(
  g: Graph,
  key: string,
  sinceIso: string,
  untilIso: string,
  forceRefresh: boolean,
  now: number,
): Promise<{ entries: AuditLogEntry[]; status: AuditSourceStatus }> {
  const existing = inflightPurview.get(key);
  if (existing && !forceRefresh) return existing;

  const task = runPurviewAuditQuery(g, key, sinceIso, untilIso, forceRefresh, now)
    .finally(() => {
      if (inflightPurview.get(key) === task) inflightPurview.delete(key);
    });
  inflightPurview.set(key, task);
  return task;
}

async function runPurviewAuditQuery(
  g: Graph,
  key: string,
  sinceIso: string,
  untilIso: string,
  forceRefresh: boolean,
  now: number,
): Promise<{ entries: AuditLogEntry[]; status: AuditSourceStatus }> {
  const cached = purviewCache.get(key);

  if (!forceRefresh && cached?.completedAt && now - cached.completedAt < PURVIEW_TTL_MS) {
    return { entries: cached.entries, status: cached.status };
  }

  try {
    let queryId = !forceRefresh && cached?.queryId && now - cached.startedAt < PURVIEW_QUERY_MAX_AGE_MS
      ? cached.queryId
      : undefined;
    let queryStatus: string | undefined;

    if (!queryId) {
      const created = auditQuerySchema.parse(
        await g.post('/security/auditLog/queries', {
          displayName: `M365 Tenant Hub (${sinceIso.slice(0, 10)})`,
          filterStartDateTime: sinceIso,
          filterEndDateTime: untilIso,
        }),
      );
      queryId = created.id;
      queryStatus = created.status ?? 'notStarted';
      const status: AuditSourceStatus = {
        state: 'running',
        count: 0,
        detail: 'Purview unified audit query is running. Results appear automatically when ready.',
      };
      purviewCache.set(key, { queryId, startedAt: now, entries: [], status });
      pruneMap(purviewCache);
      if (queryStatus !== 'succeeded') {
        return { entries: [], status };
      }
    } else {
      const polled = auditQuerySchema.parse(
        await g.get(`/security/auditLog/queries/${encodeURIComponent(queryId)}`),
      );
      queryStatus = polled.status ?? 'running';
    }

    if (queryStatus === 'notStarted' || queryStatus === 'running') {
      const status: AuditSourceStatus = {
        state: 'running',
        count: 0,
        detail: 'Purview unified audit query is still running in Microsoft 365…',
      };
      purviewCache.set(key, { queryId, startedAt: cached?.startedAt ?? now, entries: [], status });
      return { entries: [], status };
    }

    if (queryStatus !== 'succeeded') {
      const status: AuditSourceStatus = {
        state: 'failed',
        count: 0,
        detail: `Purview audit query ended with status: ${queryStatus}.`,
      };
      purviewCache.delete(key);
      return { entries: [], status };
    }

    const rawRecords = await g.list<unknown>(
      `/security/auditLog/queries/${encodeURIComponent(queryId)}/records?$top=200`,
      2,
    );
    const entries: AuditLogEntry[] = [];
    for (const item of rawRecords) {
      const parsed = auditRecordSchema.safeParse(item);
      if (!parsed.success) continue;
      const r = parsed.data;
      const rawService = r.service || r.auditLogRecordType || 'Microsoft 365';
      entries.push({
        id: `purview:${r.id}`,
        timestamp: r.createdDateTime,
        source: 'purview',
        service: classifyAuditService(r.service, r.auditLogRecordType),
        rawService,
        category: r.auditLogRecordType || rawService,
        activity: r.operation || 'Audit event',
        actor: r.userPrincipalName || r.userId || 'System',
        target: r.objectId || '—',
        result: 'logged',
        ipAddress: r.clientIp || undefined,
      });
    }

    const status: AuditSourceStatus = { state: 'ready', count: entries.length };
    purviewCache.set(key, {
      queryId,
      startedAt: cached?.startedAt ?? now,
      completedAt: now,
      entries,
      status,
    });
    pruneMap(purviewCache);
    return { entries, status };
  } catch (err) {
    const denied = isDenied(err);
    const status: AuditSourceStatus = {
      state: denied ? 'unavailable' : 'failed',
      count: 0,
      detail: denied
        ? 'Needs AuditLogsQuery.Read.All (or workload-scoped AuditLogsQuery-*.Read.All) application permission with admin consent.'
        : 'Could not query Purview unified audit logs.',
    };
    if (denied) {
      purviewCache.set(key, { startedAt: now, completedAt: now, entries: [], status });
      pruneMap(purviewCache);
    } else {
      purviewCache.delete(key);
    }
    return { entries: [], status };
  }
}

export async function fetchAuditLogs(
  g: Graph,
  tid: string,
  hours: AuditHours,
  forceRefresh = false,
  now = Date.now(),
): Promise<AuditLogsPayload> {
  const key = `${tid.toLowerCase()}:${hours}`;
  const sinceIso = new Date(now - hours * 3_600_000).toISOString();
  const untilIso = new Date(now).toISOString();

  const [entra, purview] = await Promise.all([
    loadEntraAudits(g, key, sinceIso, forceRefresh, now),
    loadPurviewAudits(g, key, sinceIso, untilIso, forceRefresh, now),
  ]);

  const entries = [...entra.entries, ...purview.entries].sort((a, b) =>
    b.timestamp.localeCompare(a.timestamp),
  );

  return {
    hours,
    collectedAt: untilIso,
    entries,
    sources: {
      entra: entra.status,
      purview: purview.status,
    },
  };
}
