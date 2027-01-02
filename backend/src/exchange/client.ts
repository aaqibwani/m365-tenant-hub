import { z } from 'zod';
import { credential, parseRetryAfterSeconds } from '../graph';

// The only Exchange commands the Hub can run. All are reads, and none accepts parameters.
export const EXCHANGE_CMDLETS = [
  'Get-AcceptedDomain',
  'Get-InboundConnector',
  'Get-OutboundConnector',
  'Get-TransportRule',
  'Get-RemoteDomain',
  'Get-OrganizationConfig',
] as const;
export type ExchangeCmdlet = (typeof EXCHANGE_CMDLETS)[number];
export type ExchangeRow = Record<string, unknown>;

// Used only by scripts/phase3cProbes.ts. It is not in EXCHANGE_CMDLETS, so run() and the scheduled
// collector cannot call it. Parameters are constants; callers choose a name, never a value.
const QUARANTINE_CMDLET = 'Get-QuarantineMessage';
const QUARANTINE_SAMPLES = {
  requested: { ReleaseStatus: 'Requested', Page: 1, PageSize: 50 },
  any: { Page: 1, PageSize: 10 },
} as const;
export type QuarantineSample = keyof typeof QUARANTINE_SAMPLES;

// Reports each cmdlet without values; scripts/probe.ts prints it.
export interface ExchangeTrace {
  cmdlet: ExchangeCmdlet;
  status?: number;
  count?: number;
  keys?: string[];
  error?: string;
}

/** Messages never contain response text or tokens, so they are safe to log. */
export class ExchangeError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'ExchangeError';
  }
}

const ORIGIN = 'https://outlook.office365.com';
const SCOPE = `${ORIGIN}/.default`;
const APP_ROLE = 'Exchange.ManageAsApp';
const TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;
const MAX_RETRY_SECONDS = 60;
const MAX_PAGES = 20;
const MAX_BYTES = 5 * 1024 * 1024;
const RETRYABLE = new Set([429, 502, 503, 504]);

/** Ends early when `stop` fires. The caller then checks the signal. */
const sleep = (ms: number, stop?: AbortSignal) => new Promise<void>((resolve) => {
  const done = () => {
    clearTimeout(timer);
    stop?.removeEventListener('abort', done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  stop?.addEventListener('abort', done, { once: true });
});
/** The time limit of one call, cut short when the whole collection stops. */
const limit = (stop?: AbortSignal) => (stop ? AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), stop]) : AbortSignal.timeout(TIMEOUT_MS));
/** Exchange can answer 200 with a partial result and a warning. The text can hold names, so only its presence is used. */
const hasWarnings = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function accessToken(tid: string, stop?: AbortSignal): Promise<string> {
  let token: string | undefined;
  try {
    token = (await credential(tid).getToken(SCOPE, { abortSignal: limit(stop) }))?.token;
  } catch {
    // Identity errors can carry tenant and request details, so the original is not passed on.
  }
  if (!token) throw new ExchangeError('Failed to acquire Exchange access token');
  return token;
}

/**
 * Whether a token carries the Exchange app role. The signature is not checked: use this only to
 * display "Not configured", never to authorize a Hub user. An unreadable token throws, because it
 * does not prove that the role is missing.
 */
export function hasExchangeAppRole(token: string): boolean {
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    // Handled below: a parser message could quote the token.
  }
  if (!isObject(claims)) throw new ExchangeError('Unreadable Exchange access token');
  return Array.isArray(claims.roles) && claims.roles.includes(APP_ROLE);
}

function continuation(link: unknown, endpoint: URL): string {
  let url: URL | undefined;
  try {
    if (typeof link === 'string') url = new URL(link);
  } catch {
    // Handled below.
  }
  // The tenant ID in the path may come back in different letter case.
  if (!url || url.origin !== endpoint.origin || url.username !== '' || url.password !== '' ||
      url.pathname.toLowerCase() !== endpoint.pathname.toLowerCase()) {
    throw new ExchangeError('Invalid Exchange continuation');
  }
  return url.href;
}

async function readJson(res: Response): Promise<unknown> {
  const tooLarge = () => new ExchangeError('Exchange response too large', res.status);
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) throw tooLarge();
      chunks.push(chunk);
    }
  } catch (e) {
    throw e instanceof ExchangeError ? e : new ExchangeError('Exchange request failed', res.status);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    // A parser message would quote the response body.
    throw new ExchangeError('Invalid Exchange response', res.status);
  }
}

/** `stop` ends every call and wait, so nothing keeps running after the collection gave up. */
export function exchangeFor(rawTid: string, trace?: (t: ExchangeTrace) => void, stop?: AbortSignal) {
  if (!z.string().uuid().safeParse(rawTid).success) throw new ExchangeError('Invalid tenant ID');
  const tid = rawTid.toLowerCase();
  const endpoint = new URL(`/adminapi/beta/${tid}/InvokeCommand`, ORIGIN);

  async function request(
    url: string, cmdlet: ExchangeCmdlet | typeof QUARANTINE_CMDLET, parameters: object = {}, maxRetries = MAX_RETRIES,
  ): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      if (stop?.aborted) throw new ExchangeError('Exchange request stopped');
      const token = await accessToken(tid, stop);
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          // Redirects are not followed; the 3xx status then fails the ok check below.
          redirect: 'manual',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ CmdletInput: { CmdletName: cmdlet, Parameters: parameters } }),
          signal: limit(stop),
        });
      } catch {
        throw new ExchangeError('Exchange request failed');
      }
      if (res.ok) return res;
      await res.body?.cancel().catch(() => {});
      const delay = parseRetryAfterSeconds(res.headers.get('retry-after'), attempt);
      // A longer wait than the cap is left to the next collection.
      const retry = RETRYABLE.has(res.status) && attempt < maxRetries && delay >= 0 && delay <= MAX_RETRY_SECONDS;
      if (!retry) throw new ExchangeError(`Exchange ${res.status}`, res.status);
      await sleep(delay * 1000, stop);
    }
  }

  async function pages(cmdlet: ExchangeCmdlet): Promise<{ rows: ExchangeRow[]; warned: boolean; status: number }> {
    const seen = new Set<string>();
    const rows: ExchangeRow[] = [];
    let warned = false;
    let next = endpoint.href;
    for (;;) {
      if (seen.has(next) || seen.size >= MAX_PAGES) throw new ExchangeError('Incomplete Exchange pagination');
      seen.add(next);
      const res = await request(next, cmdlet);
      const page = await readJson(res);
      // A missing list is a failure. Treating it as empty would report "none configured".
      if (!isObject(page) || !Array.isArray(page.value) || !page.value.every(isObject)) {
        throw new ExchangeError('Incomplete Exchange response', res.status);
      }
      for (const row of page.value) rows.push(row);
      warned ||= hasWarnings(page['@adminapi.warnings']);
      const link = page['@odata.nextLink'];
      if (link === undefined || link === null) return { rows, warned, status: res.status };
      next = continuation(link, endpoint);
    }
  }

  return {
    /** For display only; see hasExchangeAppRole. */
    async hasAppRole(): Promise<boolean> {
      return hasExchangeAppRole(await accessToken(tid, stop));
    },
    /** `warned`: Exchange added a warning, so rows can be missing. */
    async run(cmdlet: ExchangeCmdlet): Promise<{ rows: ExchangeRow[]; warned: boolean }> {
      if (!EXCHANGE_CMDLETS.includes(cmdlet)) throw new ExchangeError('Exchange command not allowed');
      try {
        const { rows, warned, status } = await pages(cmdlet);
        trace?.({ cmdlet, status, count: rows.length, keys: [...new Set(rows.flatMap((r) => Object.keys(r)))] });
        return { rows, warned };
      } catch (e) {
        const error = e instanceof ExchangeError ? e : new ExchangeError('Exchange request failed');
        trace?.({ cmdlet, status: error.status, error: error.message });
        throw error;
      }
    },
    /** Waiting release requests. Paginates like configuration cmdlets. Never releases or previews messages. */
    async quarantineRequested(): Promise<{ rows: ExchangeRow[]; warned: boolean }> {
      const parameters = QUARANTINE_SAMPLES.requested;
      const seen = new Set<string>();
      const rows: ExchangeRow[] = [];
      let warned = false;
      let next = endpoint.href;
      let first = true;
      for (;;) {
        if (stop?.aborted) throw new ExchangeError('Exchange request stopped');
        if (seen.has(next) || seen.size >= MAX_PAGES) throw new ExchangeError('Incomplete Exchange pagination');
        seen.add(next);
        const res = await request(next, QUARANTINE_CMDLET, first ? parameters : {});
        first = false;
        const page = await readJson(res);
        if (!isObject(page) || !Array.isArray(page.value) || !page.value.every(isObject)) {
          throw new ExchangeError('Incomplete Exchange response', res.status);
        }
        for (const row of page.value) rows.push(row);
        warned ||= hasWarnings(page['@adminapi.warnings']);
        const link = page['@odata.nextLink'];
        if (link === undefined || link === null) return { rows, warned };
        next = continuation(link, endpoint);
      }
    },
    /** Probe only: one read of one page, without retries. Rows hold addresses and subjects, so never log them. */
    async quarantineSample(sample: QuarantineSample): Promise<{ rows: ExchangeRow[]; warned: boolean; status: number; more: boolean }> {
      if (!Object.hasOwn(QUARANTINE_SAMPLES, sample)) throw new ExchangeError('Exchange command not allowed');
      const parameters = QUARANTINE_SAMPLES[sample];
      const res = await request(endpoint.href, QUARANTINE_CMDLET, parameters, 0);
      const page = await readJson(res);
      if (!isObject(page) || !Array.isArray(page.value) || !page.value.every(isObject)) {
        throw new ExchangeError('Incomplete Exchange response', res.status);
      }
      const link = page['@odata.nextLink'];
      const more = (link !== undefined && link !== null) || page.value.length >= parameters.PageSize;
      return { rows: page.value, warned: hasWarnings(page['@adminapi.warnings']), status: res.status, more };
    },
  };
}

export type Exchange = ReturnType<typeof exchangeFor>;
