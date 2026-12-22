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
const credentials = new Map<string, TokenCredential>();
const credential = (tid: string) => {
  let c = credentials.get(tid);
  if (!c) {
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
  if (new Set(headers).size !== headers.length || headers.includes('__proto__')) throw new Error('Invalid Graph report columns');

  return records.slice(1).map((values) => {
    if (values.length !== headers.length) throw new Error('Incomplete Graph report row');
    const item: Record<string, unknown> = {};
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

export async function graphPages<T>(path: string, load: (path: string) => Promise<unknown>): Promise<T[]> {
  const collection = new URL(graphUrl(path)).pathname;
  const seen = new Set<string>();
  const out: T[] = [];
  let next = path;
  for (;;) {
    if (seen.has(next) || seen.size >= 200) throw new Error('Incomplete Graph pagination');
    seen.add(next);
    const page = await load(next) as { value?: T[]; '@odata.nextLink'?: unknown } | null;
    if (!Array.isArray(page?.value)) throw new Error('Incomplete Graph response');
    out.push(...page.value);
    const link = page['@odata.nextLink'];
    if (link === undefined || link === null) return out;
    if (typeof link !== 'string' || !link.startsWith(root) || new URL(link).pathname !== collection) {
      throw new Error('Invalid Graph continuation');
    }
    next = link;
  }
}

export function graphFor(tid: string, trace?: (t: Trace) => void) {
  async function request(path: string, headers: Record<string, string> = {}, attempt = 0, body?: unknown): Promise<Response> {
    const url = graphUrl(path);
    const token = (await credential(tid).getToken('https://graph.microsoft.com/.default'))!.token;
    const report = headers.Accept === 'text/csv' && url.startsWith(`${root}reports/`);
    let res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      redirect: report ? 'manual' : 'error',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    // Usage reports return a short-lived Microsoft download link. Never forward the Graph token.
    if (report && res.status === 302) {
      const download = new URL(res.headers.get('location') ?? '');
      if (download.protocol !== 'https:' || download.username || download.password || download.port ||
          !/^reports[a-z0-9-]*\.office(?:365)?\.com$/i.test(download.hostname)) {
        throw new Error('Invalid report redirect');
      }
      res = await fetch(download, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    }
    if ((res.status === 429 || res.status === 503) && attempt < 3) {
      const delay = Number(res.headers.get('retry-after') ?? 2 ** attempt);
      if (!Number.isFinite(delay) || delay < 0 || delay > 60) throw new Error('Graph retry deferred');
      await sleep(delay * 1000);
      return request(path, headers, attempt + 1, body);
    }
    if (!res.ok) {
      const error = `Graph ${res.status}`;
      trace?.({ path: path.split('?')[0], error });
      throw new Error(error);
    }
    return res;
  }

  async function call(path: string, headers: Record<string, string> = {}, attempt = 0, body?: unknown): Promise<any> {
    return (await request(path, headers, attempt, body)).json();
  }

  return {
    note: (t: Trace) => trace?.(t),
    async get<T = any>(path: string) {
      const out = await call(path);
      trace?.({ path, keys: Object.keys(out ?? {}) });
      return out as T;
    },
    async report(path: string) {
      const out = parseReportCsv(await (await request(path, { Accept: 'text/csv' })).text());
      trace?.({ path, count: out.length, keys: out[0] ? Object.keys(out[0]) : [] });
      return out;
    },
    async list<T = any>(path: string) {
      const out = await graphPages<T>(path, call);
      trace?.({ path, count: out.length, keys: out[0] ? Object.keys(out[0] as object) : [] });
      return out;
    },
    async hunt<T>(query: string): Promise<T[]> {
      const result = await call('/security/runHuntingQuery', {}, 0, { Query: query });
      if (!Array.isArray(result?.results) || result['@odata.nextLink']) throw new Error('Incomplete Defender response');
      return result.results as T[];
    },
    async count(path: string) {
      const page = await call(`${path}${path.includes('?') ? '&' : '?'}$count=true&$top=1`, { ConsistencyLevel: 'eventual' });
      const n = page['@odata.count'];
      if (!Number.isSafeInteger(n) || n < 0) throw new Error('Graph count unavailable');
      trace?.({ path, count: n });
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
