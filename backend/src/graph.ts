import { ClientCertificateCredential, ClientSecretCredential, type TokenCredential } from '@azure/identity';
import { cfg } from './config';

// Optional hook that reports every Graph call; scripts/probe.ts uses it to see calls that collectors swallow.
export interface Trace {
  path: string;
  error?: string;
  count?: number;
  keys?: string[];
}

// One app-only credential per customer tenant; the app registration is shared, the authority is not.
const MAX_CREDENTIAL_CACHE = 500;
const credentials = new Map<string, TokenCredential>();
export const credential = (rawTid: string) => {
  const tid = rawTid.toLowerCase();
  let c = credentials.get(tid);
  if (!c) {
    if (credentials.size >= MAX_CREDENTIAL_CACHE) {
      const oldest = credentials.keys().next().value;
      if (oldest !== undefined) credentials.delete(oldest);
    }
    c = cfg.CLIENT_CERT_PATH
      ? new ClientCertificateCredential(tid, cfg.CLIENT_ID, cfg.CLIENT_CERT_PATH)
      : new ClientSecretCredential(tid, cfg.CLIENT_ID, cfg.CLIENT_SECRET ?? '');
    credentials.set(tid, c);
  }
  return c;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));


const REPORT_HEADERS: Record<string, string> = {
  'Report Refresh Date': 'reportRefreshDate',
  'Report Date': 'reportDate',
  'Total': 'total',
  'Team Id': 'teamId',
  'Team ID': 'teamId',
  'Team Name': 'teamName',
  'Team type': 'teamType',
  'Team Type': 'teamType',
  'Active users': 'activeUsers',
  'Active Users': 'activeUsers',
  'Guests': 'guests',
  'Active Shared Channels': 'activeSharedChannels',
  'Site Id': 'siteId',
  'Site ID': 'siteId',
  'Created Date': 'createdDate',
  'Issue Warning Quota (Byte)': 'issueWarningQuotaInBytes',
  'Prohibit Send Quota (Byte)': 'prohibitSendQuotaInBytes',
  'User Principal Name': 'userPrincipalName',
  'Owner Principal Name': 'ownerPrincipalName',
  'Site URL': 'siteUrl',
  'Storage Used (Byte)': 'storageUsedInBytes',
  'Storage Allocated (Byte)': 'storageAllocatedInBytes',
  'Prohibit Send/Receive Quota (Byte)': 'prohibitSendReceiveQuotaInBytes',
  'Last Activity Date': 'lastActivityDate',
  'Is Deleted': 'isDeleted',
};

export function parseReportCsv(input: string): any[] {
  const text = input.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"' && field === '') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((v) => v !== '')) records.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (quoted) throw new Error('Incomplete Graph report');
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some((v) => v !== '')) records.push(row);
  }

  if (records.length < 2) return [];
  const headers = records[0].map((h) => Object.hasOwn(REPORT_HEADERS, h.trim()) ? REPORT_HEADERS[h.trim()] : h.trim());
  const forbiddenHeaders = new Set(['__proto__', 'constructor', 'prototype']);
  if (new Set(headers).size !== headers.length || headers.some((h) => forbiddenHeaders.has(h))) throw new Error('Invalid Graph report columns');

  return records.slice(1).map((values) => {
    if (values.length !== headers.length) throw new Error('Incomplete Graph report row');
    const item: Record<string, unknown> = Object.create(null);
    headers.forEach((key, i) => {
      const value = (values[i] ?? '').trim();
      if (value === '') {
        item[key] = null;
      } else if (key === 'isDeleted') {
        if (!/^(true|false)$/i.test(value)) throw new Error('Invalid Graph deletion flag');
        item[key] = value.toLowerCase() === 'true';
      } else if (key !== 'teamName' && key !== 'teamId' && /^-?\d+(?:\.\d+)?$/.test(value)) {
        item[key] = Number(value);
      } else {
        item[key] = value;
      }
    });
    return item;
  });
}

const root = 'https://graph.microsoft.com/v1.0/';

function graphUrl(path: string) {
  const url = new URL(path.startsWith('/') ? root + path.slice(1) : path);
  if (!url.href.startsWith(root)) throw new Error('Invalid Graph endpoint');
  return url.href;
}

export function parseRetryAfterSeconds(header: string | null, attempt: number): number {
  const raw = header?.trim();
  if (!raw) return 2 ** attempt;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  const when = Date.parse(raw);
  if (Number.isFinite(when)) return Math.max(0, Math.ceil((when - Date.now()) / 1000));
  return Number.NaN;
}

export async function graphPages<T>(path: string, load: (path: string) => Promise<unknown>, maxPages = 200): Promise<T[]> {
  const collection = new URL(graphUrl(path)).pathname;
  const seen = new Set<string>();
  const out: T[] = [];
  let next = path;
  for (;;) {
    if (seen.has(next) || seen.size >= maxPages) throw new Error('Incomplete Graph pagination');
    seen.add(next);
    const page = await load(next) as { value?: T[]; '@odata.nextLink'?: unknown } | null;
    if (!Array.isArray(page?.value)) throw new Error('Incomplete Graph response');
    out.push(...page.value);
    const link = page['@odata.nextLink'];
    if (link === undefined || link === null) return out;
    const nextPathname = typeof link === 'string' && link.startsWith(root) ? new URL(link).pathname : '';
    const allowedContinuation =
      nextPathname === collection ||
      (collection === '/v1.0/sites/getAllSites' && nextPathname === '/v1.0/sites/oneDrive.getAllSites');
    if (!allowedContinuation) {
      throw new Error('Invalid Graph continuation');
    }
    next = link as string;
  }
}

/**
 * Reads pages until `max` rows and says whether more remained. Only for samples and lists that
 * label themselves as partial; counts and checks that need every row must use graphPages.
 */
export async function graphSample<T>(
  path: string, load: (path: string) => Promise<unknown>, max: number,
): Promise<{ rows: T[]; truncated: boolean }> {
  let read = 0;
  let more = false;
  // Hiding the next link once enough rows are read ends the paging without an error.
  const rows = await graphPages<T>(path, async (next) => {
    const page = await load(next) as { value?: T[]; '@odata.nextLink'?: unknown } | null;
    if (!Array.isArray(page?.value)) return page;
    read += page.value.length;
    const { '@odata.nextLink': link, ...last } = page;
    if (read < max || link === undefined || link === null) return page;
    more = true;
    return last;
  });
  return { rows: rows.slice(0, max), truncated: more || rows.length > max };
}

export function graphFor(tid: string, trace?: (t: Trace) => void) {
  const safePath = (path: string) => path.split('?')[0];

  async function request(path: string, headers: Record<string, string> = {}, attempt = 0, body?: unknown): Promise<Response> {
    const url = graphUrl(path);
    const tokenResult = await credential(tid).getToken('https://graph.microsoft.com/.default');
    if (!tokenResult?.token) throw new Error('Failed to acquire Graph access token');
    const report = headers.Accept === 'text/csv' && url.startsWith(`${root}reports/`);
    const hasBody = body !== undefined;
    let res = await fetch(url, {
      method: hasBody ? 'POST' : 'GET',
      redirect: report ? 'manual' : 'error',
      headers: {
        Authorization: `Bearer ${tokenResult.token}`,
        // Without this, Graph returns the awaitingAction incident state as unknownFutureValue.
        ...(url.startsWith(`${root}security/incidents`) ? { Prefer: 'include-unknown-enum-members' } : {}),
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}), ...headers,
      },
      body: hasBody ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    // Usage reports return a short-lived Microsoft download link. Never forward the Graph token.
    if (report && [301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!location) throw new Error('Invalid report redirect');
      let download: URL;
      try {
        download = new URL(location);
      } catch {
        throw new Error('Invalid report redirect');
      }
      if (download.protocol !== 'https:' || download.username || download.password || download.port ||
          !/^reports[a-z0-9-]*\.office(?:365)?\.com$/i.test(download.hostname)) {
        throw new Error('Invalid report redirect');
      }
      res = await fetch(download, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    }
    const retryableMethod = !hasBody || path === '/$batch' || path === '/security/runHuntingQuery';
    const retryableStatus = res.status === 429 || (retryableMethod && (res.status === 502 || res.status === 503 || res.status === 504));
    if (retryableStatus && attempt < 3) {
      const delay = parseRetryAfterSeconds(res.headers.get('retry-after'), attempt);
      await res.body?.cancel().catch(() => {});
      if (!Number.isFinite(delay) || delay < 0 || delay > 60) throw new Error('Graph retry deferred');
      await sleep(delay * 1000);
      return request(path, headers, attempt + 1, body);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      const error = `Graph ${res.status}`;
      trace?.({ path: safePath(path), error });
      throw new Error(error);
    }
    return res;
  }

  async function call(path: string, headers: Record<string, string> = {}, attempt = 0, body?: unknown): Promise<any> {
    const res = await request(path, headers, attempt, body);
    if (res.status === 204) return {};
    return res.json();
  }

  return {
    note: (t: Trace) => trace?.(t),
    async get<T = any>(path: string) {
      const out = await call(path);
      trace?.({ path: safePath(path), keys: Object.keys(out ?? {}) });
      return out as T;
    },
    async post<T = any>(path: string, body: unknown) {
      const out = await call(path, {}, 0, body);
      trace?.({ path: safePath(path), keys: Object.keys(out ?? {}) });
      return out as T;
    },
    async report(path: string) {
      const out = parseReportCsv(await (await request(path, { Accept: 'text/csv' })).text());
      trace?.({ path: safePath(path), count: out.length, keys: out[0] ? Object.keys(out[0]) : [] });
      return out;
    },
    async list<T = any>(path: string, maxPages = 200) {
      const out = await graphPages<T>(path, call, maxPages);
      trace?.({ path: safePath(path), count: out.length, keys: out[0] ? Object.keys(out[0] as object) : [] });
      return out;
    },
    async sample<T = any>(path: string, max: number) {
      const out = await graphSample<T>(path, call, max);
      trace?.({ path: safePath(path), count: out.rows.length, keys: out.rows[0] ? Object.keys(out.rows[0] as object) : [] });
      return out;
    },
    async hunt<T>(query: string): Promise<T[]> {
      const result = await call('/security/runHuntingQuery', {}, 0, { Query: query });
      if (!Array.isArray(result?.results) || result['@odata.nextLink']) throw new Error('Incomplete Defender response');
      trace?.({ path: '/security/runHuntingQuery', count: result.results.length });
      return result.results as T[];
    },
    async count(path: string) {
      const page = await call(`${path}${path.includes('?') ? '&' : '?'}$count=true&$top=1`, { ConsistencyLevel: 'eventual' });
      const n = page['@odata.count'];
      if (!Number.isSafeInteger(n) || n < 0) throw new Error('Graph count unavailable');
      trace?.({ path: safePath(path), count: n });
      return n;
    },
    // Up to 20 GETs per request. Results keep the order of `paths`.
    async batch<T = any>(paths: string[]) {
      const out: { status: number; body: T }[] = [];
      for (let i = 0; i < paths.length; i += 20) {
        const requests = paths.slice(i, i + 20).map((url, n) => {
          if (!url.startsWith('/') || url.startsWith('//')) throw new Error('Invalid Graph batch path');
          graphUrl(url);
          return { id: String(n), method: 'GET', url };
        });
        const { responses } = await call('/$batch', {}, 0, { requests });
        if (!Array.isArray(responses) || responses.length !== requests.length) throw new Error('Incomplete Graph batch');
        for (const r of responses) {
          const n = Number(r?.id);
          if (!Number.isInteger(n) || requests[n]?.id !== r?.id || out[i + n] || !Number.isInteger(r?.status)) {
            throw new Error('Incomplete Graph batch');
          }
          out[i + n] = { status: r.status, body: r.body };
        }
      }
      return out;
    },
  };
}

export type Graph = ReturnType<typeof graphFor>;
