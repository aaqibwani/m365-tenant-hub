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

export function graphFor(tid: string, trace?: (t: Trace) => void) {
  async function call(path: string, headers: Record<string, string> = {}, attempt = 0, body?: unknown): Promise<any> {
    const token = (await credential(tid).getToken('https://graph.microsoft.com/.default'))!.token;
    const url = path.startsWith('http') ? path : `https://graph.microsoft.com/v1.0${path}`;
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if ((res.status === 429 || res.status === 503) && attempt < 3) {
      await sleep(Number(res.headers.get('retry-after') ?? 2 ** attempt) * 1000);
      return call(path, headers, attempt + 1, body);
    }
    if (!res.ok) {
      const error = `Graph ${res.status} for ${path.split('?')[0]}: ${(await res.text()).slice(0, 160)}`;
      trace?.({ path, error });
      throw new Error(error);
    }
    return res.json();
  }

  return {
    note: (t: Trace) => trace?.(t),
    async get<T = any>(path: string) {
      const out = await call(path);
      trace?.({ path, keys: Object.keys(out ?? {}) });
      return out as T;
    },
    async list<T = any>(path: string) {
      const out: T[] = [];
      let next: string | undefined = path;
      for (let pages = 0; next && pages < 200; pages++) {
        const page = await call(next);
        out.push(...page.value);
        next = page['@odata.nextLink'];
      }
      trace?.({ path, count: out.length, keys: out[0] ? Object.keys(out[0] as object) : [] });
      return out;
    },
    async count(path: string) {
      const page = await call(`${path}${path.includes('?') ? '&' : '?'}$count=true&$top=1`, { ConsistencyLevel: 'eventual' });
      const n = Number(page['@odata.count'] ?? 0);
      trace?.({ path, count: n });
      return n;
    },
    // Up to 20 GETs per request. Results keep the order of `paths`.
    async batch<T = any>(paths: string[]) {
      const out: { status: number; body: T }[] = [];
      for (let i = 0; i < paths.length; i += 20) {
        const requests = paths.slice(i, i + 20).map((url, n) => ({ id: String(n), method: 'GET', url }));
        const { responses } = await call('/$batch', {}, 0, { requests });
        for (const r of responses) out[i + Number(r.id)] = { status: r.status, body: r.body };
      }
      return out;
    },
  };
}

export type Graph = ReturnType<typeof graphFor>;
