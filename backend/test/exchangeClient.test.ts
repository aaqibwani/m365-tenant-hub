import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXCHANGE_CMDLETS, exchangeFor, hasExchangeAppRole, type ExchangeCmdlet, type ExchangeTrace } from '../src/exchange/client';

const { getToken } = vi.hoisted(() => ({ getToken: vi.fn() }));
vi.mock('@azure/identity', () => ({
  ClientSecretCredential: class { getToken = getToken; },
  ClientCertificateCredential: class { getToken = getToken; },
}));

const TID = 'a1b2c3d4-1111-4222-8333-abcdefabcdef';
const ENDPOINT = `https://outlook.office365.com/adminapi/beta/${TID}/InvokeCommand`;
const MB = 1024 * 1024;
const request = vi.fn();
const json = (body: unknown) => new Response(JSON.stringify(body));
const fail = (status: number, retryAfter?: string) =>
  new Response('secret-body', { status, headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter } });
const jwt = (claims: unknown) => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
const run = (cmdlet: ExchangeCmdlet = 'Get-AcceptedDomain') => exchangeFor(TID).run(cmdlet).then((r) => r.rows);

beforeEach(() => {
  request.mockReset();
  getToken.mockReset().mockResolvedValue({ token: 'secret-token' });
  vi.stubGlobal('fetch', request);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Exchange request boundary', () => {
  it('allows exactly six commands and sends them without parameters', async () => {
    expect([...EXCHANGE_CMDLETS].sort()).toEqual([
      'Get-AcceptedDomain', 'Get-InboundConnector', 'Get-OrganizationConfig',
      'Get-OutboundConnector', 'Get-RemoteDomain', 'Get-TransportRule',
    ]);
    request.mockImplementation(async () => json({ value: [] }));
    for (const cmdlet of EXCHANGE_CMDLETS) {
      expect(await run(cmdlet)).toEqual([]);
      const [url, init] = request.mock.lastCall!;
      expect(url).toBe(ENDPOINT);
      expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { Authorization: 'Bearer secret-token' } });
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(JSON.parse(init.body)).toEqual({ CmdletInput: { CmdletName: cmdlet, Parameters: {} } });
    }
    expect(getToken.mock.calls.every(([scope]) => scope === 'https://outlook.office365.com/.default')).toBe(true);
  });

  it.each(['Get-Mailbox', 'get-accepteddomain', 'Set-TransportRule', 'Get-AcceptedDomain; Get-Mailbox', ''])(
    'rejects the command "%s" before authentication', async (cmdlet) => {
      await expect(run(cmdlet as ExchangeCmdlet)).rejects.toThrow('not allowed');
      expect(getToken).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    });

  it.each(['', 'contoso.onmicrosoft.com', `${TID}/../other`, `${TID}?x=1`])('rejects the tenant ID "%s"', (tid) => {
    expect(() => exchangeFor(tid)).toThrow('Invalid tenant ID');
  });

  it('does not follow redirects', async () => {
    request.mockResolvedValue(Response.redirect('https://outlook.office365.com/elsewhere', 307));
    await expect(run()).rejects.toMatchObject({ message: 'Exchange 307', status: 307 });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('Exchange response completeness', () => {
  it.each([{}, { value: null }, { value: {} }, { value: ['text'] }, [], null])(
    'fails instead of returning an empty list for %j', async (body) => {
      request.mockResolvedValue(json(body));
      await expect(run()).rejects.toThrow('Incomplete Exchange response');
    });

  it('reads every page with the same command', async () => {
    const next = `${ENDPOINT.replace(TID, TID.toUpperCase())}?$skiptoken=abc`;
    request
      .mockResolvedValueOnce(json({ value: [{ Name: 'a' }], '@odata.nextLink': next }))
      .mockResolvedValueOnce(json({ value: [{ Name: 'b' }] }));
    expect(await run()).toEqual([{ Name: 'a' }, { Name: 'b' }]);
    expect(request.mock.calls[1][0]).toBe(next);
    expect(request.mock.calls[1][1].body).toBe(request.mock.calls[0][1].body);
  });

  it.each([
    '',
    42,
    '/adminapi/beta/relative',
    ENDPOINT.replace('https:', 'http:'),
    ENDPOINT.replace('.com', '.com.example.org'),
    ENDPOINT.replace('.com', '.com:8443'),
    ENDPOINT.replace('https://', 'https://user:pass@'),
    ENDPOINT.replace(TID, '00000000-0000-4000-8000-000000000000'),
    `${ENDPOINT}/extra`,
  ])('rejects the continuation %j', async (link) => {
    request.mockResolvedValue(json({ value: [], '@odata.nextLink': link }));
    await expect(run()).rejects.toThrow('Invalid Exchange continuation');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each<[unknown, boolean]>([
    [undefined, false], [null, false], ['', false], [[], false], [['secret-warning'], true], ['secret-warning', true], [{ text: 'secret-warning' }, true],
  ])('reports that page warnings %j exist, without their text: %s', async (warnings, warned) => {
    const log = vi.spyOn(console, 'error');
    const trace: ExchangeTrace[] = [];
    request
      .mockResolvedValueOnce(json({ value: [{ Name: 'a' }], '@adminapi.warnings': warnings, '@odata.nextLink': `${ENDPOINT}?p=2` }))
      .mockResolvedValueOnce(json({ value: [{ Name: 'b' }], '@adminapi.warnings': [] }));
    const result = await exchangeFor(TID, (t) => trace.push(t)).run('Get-AcceptedDomain');
    expect(result).toEqual({ rows: [{ Name: 'a' }, { Name: 'b' }], warned });
    expect(JSON.stringify([result, trace])).not.toContain('secret');
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('accepts 20 pages, and fails on a 21st page or a loop', async () => {
    let n = 0;
    let last = 20;
    request.mockImplementation(async () => {
      n++;
      return json({ value: [{ n }], ...(n < last ? { '@odata.nextLink': `${ENDPOINT}?p=${n}` } : {}) });
    });
    expect(await run()).toHaveLength(20);
    n = 0;
    last = 21;
    await expect(run()).rejects.toThrow('pagination');
    expect(n).toBe(20);

    request.mockReset().mockImplementation(async () => json({ value: [], '@odata.nextLink': ENDPOINT }));
    await expect(run()).rejects.toThrow('pagination');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('limits the response size, whether or not the length is declared', async () => {
    request.mockResolvedValueOnce(new Response('{}', { headers: { 'content-length': String(5 * MB + 1) } }));
    await expect(run()).rejects.toThrow('too large');

    let sent = 0;
    request.mockResolvedValueOnce(new Response(new ReadableStream({
      pull(c) { sent++; c.enqueue(new Uint8Array(MB)); },
    })));
    await expect(run()).rejects.toThrow('too large');
    expect(sent).toBeLessThan(10);
  });
});

describe('Exchange failures', () => {
  it.each([429, 502, 503, 504])('retries %i and honours Retry-After', async (status) => {
    vi.useFakeTimers();
    request.mockResolvedValueOnce(fail(status, '7')).mockResolvedValueOnce(json({ value: [] }));
    const result = run();
    await vi.advanceTimersByTimeAsync(6_999);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual([]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('stops after three retries', async () => {
    request.mockImplementation(async () => fail(503, '0'));
    await expect(run()).rejects.toThrow(/^Exchange 503$/);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it.each([[429, '61'], [429, 'soon'], [400, '0'], [401, '0'], [403, '0'], [500, '0']])(
    'does not retry %i with Retry-After %s', async (status, retryAfter) => {
      request.mockImplementation(async () => fail(status, retryAfter));
      await expect(run()).rejects.toMatchObject({ message: `Exchange ${status}`, status });
      expect(request).toHaveBeenCalledTimes(1);
    });

  it('never exposes tokens, response text or values in errors and traces', async () => {
    const trace: ExchangeTrace[] = [];
    const exchange = exchangeFor(TID, (t) => trace.push(t));
    const failures = [
      () => request.mockResolvedValueOnce(fail(403)),
      () => request.mockResolvedValueOnce(new Response('secret-body')),
      () => request.mockRejectedValueOnce(new Error('secret-token')),
      () => getToken.mockRejectedValueOnce(new Error('secret-token')),
    ];
    for (const arrange of failures) {
      arrange();
      const error = await exchange.run('Get-TransportRule').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(`${(error as Error).stack}${JSON.stringify(error)}`).not.toContain('secret');
    }
    request.mockResolvedValueOnce(json({ value: [{ Name: 'secret-rule' }, { Name: 'secret-rule', State: 'secret' }] }));
    await exchange.run('Get-TransportRule');
    expect(trace).toHaveLength(5);
    expect(trace[4]).toEqual({ cmdlet: 'Get-TransportRule', status: 200, count: 2, keys: ['Name', 'State'] });
    expect(JSON.stringify(trace)).not.toContain('secret');
  });
});

describe('Exchange stop signal', () => {
  it('ends a running request and a retry wait, and starts nothing afterwards', async () => {
    const stop = new AbortController();
    request.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const exchange = exchangeFor(TID, undefined, stop.signal);
    const running = expect(exchange.run('Get-AcceptedDomain')).rejects.toThrow();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    stop.abort();
    await running;
    await expect(exchange.run('Get-AcceptedDomain')).rejects.toThrow('stopped');
    expect(request).toHaveBeenCalledTimes(1);

    const second = new AbortController();
    request.mockResolvedValue(fail(503, '60'));
    const waiting = expect(exchangeFor(TID, undefined, second.signal).run('Get-AcceptedDomain')).rejects.toThrow();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    second.abort();
    await waiting;
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('Exchange app role', () => {
  it('reads the role from the acquired token without calling Exchange', async () => {
    getToken.mockResolvedValueOnce({ token: jwt({ roles: ['Exchange.ManageAsApp'] }) });
    expect(await exchangeFor(TID).hasAppRole()).toBe(true);
    getToken.mockResolvedValueOnce({ token: jwt({}) });
    expect(await exchangeFor(TID).hasAppRole()).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('requires an exact role in a list', () => {
    expect(hasExchangeAppRole(jwt({ roles: ['Exchange.ManageAsAppV2', 'Mail.Read'] }))).toBe(false);
    expect(hasExchangeAppRole(jwt({ roles: 'Exchange.ManageAsApp' }))).toBe(false);
  });

  it.each(['', 'opaque', 'a.b.c', jwt(null)])('does not report an unreadable token as a missing role: "%s"', (token) => {
    expect(() => hasExchangeAppRole(token)).toThrow(/^Unreadable Exchange access token$/);
  });
});
