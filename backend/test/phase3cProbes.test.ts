import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOURCE_PROBE_USAGE, sourceProbeFor } from '../scripts/phase3cProbes';
import { EXCHANGE_CMDLETS, exchangeFor, type ExchangeCmdlet, type QuarantineSample } from '../src/exchange/client';

const { getToken } = vi.hoisted(() => ({ getToken: vi.fn() }));
vi.mock('@azure/identity', () => ({
  ClientSecretCredential: class { getToken = getToken; },
  ClientCertificateCredential: class { getToken = getToken; },
}));

const TID = 'a1b2c3d4-1111-4222-8333-abcdefabcdef';
const ID = '11111111-2222-4333-8444-555555555555';
const AUDIO = ['--audio-quality', '--acknowledge-organization-wide-call-records'];
const NARROW = 'CallRecord-PstnCalls.Read.All';
const request = vi.fn();
const out: string[] = [];

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const list = (...value: unknown[]) => json({ value });
const grant = (...roles: string[]) => getToken.mockResolvedValue({
  token: `e30.${Buffer.from(JSON.stringify({ roles, tid: 'secret-claim' })).toString('base64url')}.secret-signature`,
});
/** Answers by URL part, in order. Unknown URLs fail the test. */
const route = (routes: Record<string, () => Response>) => request.mockImplementation(async (url: string) => {
  const match = Object.entries(routes).find(([part]) => url.includes(part));
  if (!match) throw new Error('Unexpected URL');
  return match[1]();
});
async function run(...flags: string[]) {
  out.length = 0;
  const outcome = await sourceProbeFor(flags)!(TID);
  return { outcome, text: out.join('\n') };
}

beforeEach(() => {
  request.mockReset();
  getToken.mockReset();
  vi.stubGlobal('fetch', request);
  vi.spyOn(console, 'log').mockImplementation((line: string) => { out.push(line); });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('source probe flags', () => {
  it('accepts exactly one known command', () => {
    for (const usage of SOURCE_PROBE_USAGE) expect(sourceProbeFor(usage.split(' '))).toBeTypeOf('function');
    for (const flags of [[], ['--all'], ['--Mail-Delivery'], ['--mail-delivery', '--direct-routing'], ['--mail-delivery', 'x'], [AUDIO.join(' ')]]) {
      expect(sourceProbeFor(flags)).toBeUndefined();
    }
  });

  it('needs the acknowledgement for audio quality', () => {
    expect(sourceProbeFor(['--audio-quality'])).toBeUndefined();
    expect(sourceProbeFor([AUDIO[1]])).toBeUndefined();
    expect(sourceProbeFor(AUDIO)).toBeTypeOf('function');
  });

  it.each(['contoso.com', `${TID}/x`, ''])('rejects the tenant ID "%s" before any call', async (tid) => {
    await expect(sourceProbeFor(['--mail-delivery'])!(tid)).rejects.toThrow('Invalid tenant ID');
    expect(getToken).not.toHaveBeenCalled();
  });
});

// Each case loads every collector again, which is slow on a busy machine.
describe('probe.ts', { timeout: 20_000 }, () => {
  async function cli(...args: string[]) {
    vi.resetModules();
    const argv = process.argv;
    process.argv = ['node', 'probe.ts', ...args];
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });
    try {
      return await import('../scripts/probe').then(() => 'no exit', (e: Error) => e.message);
    } finally {
      process.argv = argv;
    }
  }

  it.each([[TID, '--audio-quality'], [TID, '--exchange', '--mail-delivery'], [TID, '--unknown'], ['x', '--mail-delivery'], [TID, '']])(
    'refuses %s %s %s without any call', async (...args) => {
      expect(await cli(...args.filter((a) => a !== undefined))).toBe('exit 2');
      expect(getToken).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    });

  it('still runs only the six configuration reads with --exchange', async () => {
    grant('Exchange.ManageAsApp');
    request.mockImplementation(async () => list());
    expect(await cli(TID, '--exchange')).toBe('exit 0');
    expect(request.mock.calls.map(([, init]) => JSON.parse(init.body).CmdletInput.CmdletName)).toEqual([...EXCHANGE_CMDLETS]);
  });
});

describe('permissions', () => {
  it.each(SOURCE_PROBE_USAGE)('%s makes no call without its permission', async (usage) => {
    grant('User.Read.All');
    const { outcome, text } = await run(...usage.split(' '));
    expect(outcome).toBe('fail');
    expect(text).toContain('NOT held');
    expect(text).toContain('MISSING PERMISSION');
    expect(request).not.toHaveBeenCalled();
  });

  it('reports an unusable token without its error text', async () => {
    getToken.mockRejectedValue(new Error('secret'));
    for (const usage of SOURCE_PROBE_USAGE) {
      const { outcome, text } = await run(...usage.split(' '));
      expect(outcome).toBe('fail');
      expect(text).toContain('No usable');
      expect(text).not.toContain('secret');
    }
  });
});

describe('mail delivery', () => {
  const trace = () => ({ status: 'delivered', receivedDateTime: ago(12), recipientAddress: 'a@contoso.com' });
  beforeEach(() => grant('ExchangeMessageTrace.Read.All'));

  it('reports fields, age and paging from one small page', async () => {
    route({
      servicePrincipals: () => json({ id: ID }),
      messageTraces: () => json({ value: [trace()], '@odata.nextLink': 'https://graph.microsoft.com/secret' }),
    });
    const { outcome, text } = await run('--mail-delivery');
    expect(outcome).toBe('pass');
    expect(text).toMatch(/HTTP 200, 1 row\(s\), next page: yes/);
    expect(text).toContain('newest 12 min');
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(([url, init]) => url.startsWith('https://graph.microsoft.com/v1.0/') && init.method === 'GET')).toBe(true);
    expect(request.mock.calls[1][0]).toContain('$top=50');
  });

  it('separates missing setup, license, throttling and an empty result', async () => {
    const traces = (reply: () => Response, principal = 200) =>
      route({ servicePrincipals: () => json({}, principal), messageTraces: reply });
    traces(() => json({ error: {} }, 401), 404);
    expect((await run('--mail-delivery')).text).toContain('SETUP INCOMPLETE');
    traces(() => json({ error: { message: 'App ID 8bd644d1-64a1-4d4b-ae52-2e0cbf64e373 was not found' } }, 401), 403);
    expect((await run('--mail-delivery')).text).toContain('SETUP INCOMPLETE');
    traces(() => json({ error: { message: 'Tenant has no license' } }, 403));
    expect((await run('--mail-delivery')).text).toContain('MISSING LICENSE OR SERVICE');
    traces(() => json({}, 403));
    expect((await run('--mail-delivery')).text).toContain('ACCESS DENIED');
    request.mockClear();
    traces(() => json({}, 429, { 'retry-after': '120' }));
    expect((await run('--mail-delivery')).text).toContain('Retry-After: 120 s');
    expect(request).toHaveBeenCalledTimes(2);
    traces(() => list());
    expect(await run('--mail-delivery')).toMatchObject({ outcome: 'inconclusive', text: expect.stringContaining('EMPTY') });
    traces(() => json({}));
    expect(await run('--mail-delivery')).toMatchObject({ outcome: 'fail', text: expect.stringContaining('documented shape') });
  });
});

describe('quarantine requests', () => {
  const message = (extra = {}) => ({ ReleaseStatus: 'REQUESTED', Expires: ago(-600), ReceivedTime: ago(60), ...extra });
  beforeEach(() => grant('Exchange.ManageAsApp'));

  it('sends only fixed read parameters and reports a missing request time', async () => {
    request.mockImplementation(async () => list(message()));
    const { outcome, text } = await run('--quarantine-requests');
    expect(outcome).toBe('inconclusive');
    expect(text).toContain('release request time: NOT returned');
    expect(text).toContain('earliest expiry of a waiting request: in 10.0 h');
    expect(request.mock.calls.map(([, init]) => JSON.parse(init.body).CmdletInput)).toEqual([
      { CmdletName: 'Get-QuarantineMessage', Parameters: { ReleaseStatus: 'Requested', Page: 1, PageSize: 50 } },
      { CmdletName: 'Get-QuarantineMessage', Parameters: { Page: 1, PageSize: 10 } },
    ]);
  });

  it('passes with a request time, and fails when the filter was ignored', async () => {
    request.mockImplementation(async () => list(message({ RequestedTime: ago(5) })));
    expect((await run('--quarantine-requests')).outcome).toBe('pass');
    request.mockImplementation(async () => list(message(), message({ ReleaseStatus: 'NOTRELEASED' })));
    expect((await run('--quarantine-requests')).outcome).toBe('fail');
  });

  it.each([[403, 'MISSING ROLE'], [400, 'REJECTED'], [429, 'THROTTLED'], [503, 'No usable response']])(
    'explains HTTP %i after one attempt', async (status, expected) => {
      request.mockImplementation(async () => new Response('secret', { status, headers: { 'retry-after': '0' } }));
      const { outcome, text } = await run('--quarantine-requests');
      expect(outcome).toBe('fail');
      expect(text).toContain(expected);
      expect(request).toHaveBeenCalledTimes(1);
    });

  it('stays out of the collector allowlist and takes no other sample', async () => {
    await expect(exchangeFor(TID).run('Get-QuarantineMessage' as ExchangeCmdlet)).rejects.toThrow('not allowed');
    await expect(exchangeFor(TID).quarantineSample('toString' as QuarantineSample)).rejects.toThrow('not allowed');
    expect(request).not.toHaveBeenCalled();
  });
});

describe('policy deployment', () => {
  const report = (...ids: string[]) => ({
    TotalRowCount: ids.length,
    Schema: ['PolicyId', 'NumberOfErrorDevices', 'NumberOfConflictDevices'].map((Column) => ({ Column })),
    Values: ids.map((id) => [id, 0, 1]),
  });
  const policies = (body: unknown, catalog = () => list({ id: ID, isAssigned: true }, { id: 'unassigned', isAssigned: false })) => route({
    configurationPolicies: catalog, deviceConfigurations: () => list({ id: 'profile' }), getConfigurationPolicy: () => json(body),
  });
  beforeEach(() => grant('DeviceManagementConfiguration.Read.All'));

  it('checks Settings Catalog coverage, and never creates an export job', async () => {
    policies(report(ID.toUpperCase(), 'profile'));
    const { outcome, text } = await run('--policy-deployment');
    expect(outcome).toBe('pass');
    expect(text).toContain('found in the report: 1 of 1');
    expect(text).not.toContain('warning');
    const posts = request.mock.calls.filter(([, init]) => init.method === 'POST');
    expect(posts.map(([url]) => url)).toEqual(['https://graph.microsoft.com/v1.0/deviceManagement/reports/getConfigurationPolicyNonComplianceSummaryReport']);
    expect(request.mock.calls.some(([url]) => url.includes('exportJobs'))).toBe(false);
  });

  it('reads a base64 report, and fails on incomplete coverage', async () => {
    policies({ value: Buffer.from(JSON.stringify(report('profile'))).toString('base64') });
    expect((await run('--policy-deployment')).outcome).toBe('fail');
    policies({ ...report('profile'), TotalRowCount: 500 });
    expect((await run('--policy-deployment')).outcome).toBe('inconclusive');
    policies(report('profile'), () => json({}, 403));
    expect((await run('--policy-deployment')).outcome).toBe('inconclusive');
  });

  it('warns when a write permission hides the answer', async () => {
    grant('DeviceManagementConfiguration.Read.All', 'DeviceManagementConfiguration.ReadWrite.All');
    policies(report(ID));
    expect((await run('--policy-deployment')).text).toContain('write permission');
  });
});

describe('Direct Routing', () => {
  const call = () => ({
    finalSipCode: 0, trunkFullyQualifiedDomainName: 'sbc.contoso.com', callType: 'ByotIn', successfulCall: false,
    inviteDateTime: ago(90), failureDateTime: '0001-01-01T00:00:00Z',
  });

  it('says which permission was proven', async () => {
    request.mockImplementation(async () => list(call()));
    grant(NARROW);
    const narrow = await run('--direct-routing');
    expect(narrow).toMatchObject({ outcome: 'pass', text: expect.stringContaining(`${NARROW} alone`) });
    expect(narrow.text).toContain('permission CallRecords.Read.All: NOT held');
    grant(NARROW, 'CallRecords.Read.All');
    expect((await run('--direct-routing')).text).toContain('cannot show');
    grant(NARROW);
    request.mockImplementation(async () => json({}, 403));
    expect((await run('--direct-routing')).text).toContain(`ACCESS DENIED with ${NARROW} only`);
  });

  it('widens an empty day to a week once', async () => {
    grant(NARROW);
    request.mockImplementation(async () => list());
    expect(await run('--direct-routing')).toMatchObject({ outcome: 'inconclusive', text: expect.stringContaining('EMPTY') });
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('audio quality', () => {
  const record = (id: string) => ({ id, modalities: ['audio'], startDateTime: ago(300), endDateTime: ago(290), lastModifiedDateTime: ago(260) });
  const sessions = (label = 'main-audio') => list({
    segments: [{ media: [{ label, streams: [{ averageJitter: 'PT0.016S', averageAudioNetworkJitter: 'PT0.04S', averagePacketLossRate: 0 }] }] }],
  });
  beforeEach(() => grant('CallRecords.Read.All'));

  it('reads at most three sample calls', async () => {
    route({ '/sessions': sessions, 'callRecords?': () => list(...Array.from({ length: 10 }, () => record(ID))) });
    const { outcome, text } = await run(...AUDIO);
    expect(outcome).toBe('pass');
    expect(text).toContain('last update after call end: 30 min to 30 min');
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('ignores other media and IDs that are not GUIDs', async () => {
    route({ '/sessions': () => sessions('main-video'), 'callRecords?': () => list(record(ID), record('../users')) });
    expect((await run(...AUDIO)).outcome).toBe('inconclusive');
    expect(request).toHaveBeenCalledTimes(2);
  });
});

/** Answers the two fixed quarantine reads differently. */
const quarantine = (requested: unknown[], any: unknown[] = []) => request.mockImplementation(async (_url: string, init: { body: string }) =>
  list(...(JSON.parse(init.body).CmdletInput.Parameters.ReleaseStatus ? requested : any)));
const times = <T>(n: number, row: T) => Array.from({ length: n }, () => row);

describe('a pass needs usable values in the same row', () => {
  const expectInconclusive = async (flags: string[], reason: string) => {
    const { outcome, text } = await run(...flags);
    expect(text).toContain(reason);
    expect(outcome).toBe('inconclusive');
    return text;
  };

  describe('quarantine', () => {
    const waiting = { ReleaseStatus: 'REQUESTED', Expires: ago(-600), ReceivedTime: ago(60) };
    beforeEach(() => grant('Exchange.ManageAsApp'));

    it.each([
      ['a flag', { ReleaseRequestUpdated: false }],
      ['text', { RequestDateSupported: 'No' }],
      ['the year 0001', { RequestedTime: '0001-01-01T00:00:00Z' }],
      ['a number as text', { RequestedTime: '1' }],
    ])('does not take %s for a request time', async (_name, extra) => {
      quarantine([{ ...waiting, ...extra }]);
      await expectInconclusive(['--quarantine-requests'], 'no request time is returned');
    });

    it('says only that an unlisted time field exists', async () => {
      quarantine([{ ...waiting, CANARYRequestTime: ago(5) }]);
      const text = await expectInconclusive(['--quarantine-requests'], 'An unlisted time field exists');
      expect(text).not.toContain('CANARY');
    });

    it('needs a readable expiry on the waiting requests themselves', async () => {
      const reason = 'too few waiting requests have a readable status and expiry';
      quarantine([{ ...waiting, Expires: 'soon', RequestedTime: ago(5) }]);
      await expectInconclusive(['--quarantine-requests'], reason);
      quarantine([{ ReleaseStatus: 'REQUESTED', RequestedTime: ago(5) }], times(10, waiting));
      await expectInconclusive(['--quarantine-requests'], reason);
    });

    it('needs a request time on enough waiting requests', async () => {
      quarantine([{ ...waiting, RequestedTime: ago(5) }, ...times(9, waiting)]);
      await expectInconclusive(['--quarantine-requests'], 'too few waiting requests have a readable request time');
      quarantine([...times(9, { ...waiting, RequestedTime: ago(5) }), waiting]);
      expect((await run('--quarantine-requests')).outcome).toBe('pass');
    });
  });

  describe('mail', () => {
    const good = { status: 'delivered', receivedDateTime: ago(12), recipientAddress: 'a@contoso.com' };
    beforeEach(() => grant('ExchangeMessageTrace.Read.All'));

    it.each([
      ['an unreadable date', [{ ...good, receivedDateTime: 'yesterday' }]],
      ['a date outside the window', [{ ...good, receivedDateTime: '2001-01-01T00:00:00Z' }]],
      ['1 usable row in 50', [good, ...times(49, { status: 'delivered' })]],
      ['44 usable rows in 50', [...times(44, good), ...times(6, { status: 'delivered' })]],
      ['values spread over rows', [{ status: good.status }, { receivedDateTime: good.receivedDateTime }, { recipientAddress: good.recipientAddress }]],
    ])('is inconclusive with %s', async (_name, rows) => {
      route({ servicePrincipals: () => json({}), messageTraces: () => list(...rows) });
      await expectInconclusive(['--mail-delivery'], 'too few rows');
    });

    it('passes at the stated share', async () => {
      route({ servicePrincipals: () => json({}), messageTraces: () => list(...times(45, good), ...times(5, {})) });
      expect(await run('--mail-delivery')).toMatchObject({ outcome: 'pass', text: expect.stringContaining('45/50 (a pass needs 90%)') });
    });
  });

  describe('Direct Routing', () => {
    const good = { finalSipCode: 503, trunkFullyQualifiedDomainName: 'sbc.contoso.com', callType: 'ByotIn', successfulCall: false, inviteDateTime: ago(90) };
    it.each([
      ['an unreadable invite time', [{ ...good, inviteDateTime: 'n/a' }]],
      ['a SIP code as text', [{ ...good, finalSipCode: 'n/a' }]],
      ['1 usable row in 100', [good, ...times(99, { callType: 'ByotIn' })]],
    ])('is inconclusive with %s', async (_name, rows) => {
      grant(NARROW);
      request.mockImplementation(async () => list(...rows));
      await expectInconclusive(['--direct-routing'], 'too few rows');
    });
  });

  describe('audio', () => {
    const calls = (...streams: unknown[]) => route({
      '/sessions': () => list({ segments: [{ media: [{ label: 'main-audio', streams }] }] }),
      'callRecords?': () => list({ id: ID, modalities: ['audio'] }),
    });
    beforeEach(() => grant('CallRecords.Read.All'));

    it.each([
      ['unreadable jitter', [{ averageJitter: 'n/a' }]],
      ['an empty duration', [{ averageJitter: 'PT' }]],
      ['1 stream in 50 with jitter', [{ averageJitter: 'PT0.01S' }, ...times(49, {})]],
    ])('is inconclusive with %s', async (_name, streams) => {
      calls(...streams);
      await expectInconclusive(AUDIO, 'too few report a usable averageJitter');
    });

    it('passes at the stated share', async () => {
      calls({ averageJitter: 'PT0.01S' }, {});
      expect(await run(...AUDIO)).toMatchObject({ outcome: 'pass', text: expect.stringContaining('1/2 (a pass needs 50%)') });
    });
  });

  describe('policy', () => {
    const READ = 'DeviceManagementConfiguration.Read.All';
    const reply = (values: unknown[][], total: unknown = values.length) => ({
      TotalRowCount: total, Schema: ['PolicyId', 'NumberOfErrorDevices', 'NumberOfConflictDevices'].map((Column) => ({ Column })), Values: values,
    });
    const answer = (body: unknown, profiles: () => Response = () => list({ id: 'profile' })) => route({
      configurationPolicies: () => list({ id: ID, isAssigned: true }), deviceConfigurations: profiles, getConfigurationPolicy: () => json(body),
    });
    beforeEach(() => grant(READ));

    it('needs counts on the matched policies', async () => {
      answer(reply([[ID, null, null], ['profile', 1, 1], ['other', 1, 1]]));
      await expectInconclusive(['--policy-deployment'], 'not each has readable error and conflict counts');
      answer(reply([[ID, 1, 1], ['profile', 'n/a', 1]]));
      await expectInconclusive(['--policy-deployment'], 'not each matched device configuration profile');
    });

    it('needs device configuration profiles to be covered', async () => {
      answer(reply([[ID, 0, 0]]), () => json({}, 403));
      await expectInconclusive(['--policy-deployment'], 'profiles could not be read');
      answer(reply([[ID, 0, 0]]));
      await expectInconclusive(['--policy-deployment'], 'no device configuration profile was found');
    });

    it('does not pass while a write permission is held', async () => {
      grant(READ, 'DeviceManagementConfiguration.ReadWrite.All');
      answer(reply([[ID, 0, 0], ['profile', 0, 0]]));
      await expectInconclusive(['--policy-deployment'], 'an Intune write permission is held');
    });

    it('does not fail coverage when the report total is unknown', async () => {
      const full = Array.from({ length: 200 }, (_, i) => [`other-${i}`, 0, 0]);
      for (const total of [null, 'many', 3]) {
        answer(reply(full, total));
        expect(await expectInconclusive(['--policy-deployment'], 'the report sample is incomplete')).toContain('more rows: unknown');
      }
    });

    it('says when another held permission could have opened the report', async () => {
      grant(READ, 'DeviceManagementManagedDevices.Read.All');
      answer(reply([[ID, 0, 0], ['profile', 0, 0]]));
      expect(await run('--policy-deployment')).toMatchObject({ outcome: 'pass', text: expect.stringContaining('cannot show which permission opened it') });
    });
  });
});

describe('causes', () => {
  beforeEach(() => grant('ExchangeMessageTrace.Read.All', 'Exchange.ManageAsApp', 'DeviceManagementConfiguration.Read.All', 'CallRecords.Read.All'));

  it.each([[400, true], [401, true], [403, true], [404, true], [500, false], [503, false]])(
    'license wording on HTTP %i decides the cause: %s', async (status, licensed) => {
      request.mockImplementation(async () => json({ error: { message: 'license' } }, status));
      const { text } = await run('--direct-routing');
      expect(text.includes('MISSING LICENSE')).toBe(licensed);
      expect(text.includes('SERVICE ERROR')).toBe(!licensed);
    });

  it.each([{}, { error: { message: 'license' } }])('mentions unfinished mail setup on any 401', async (body) => {
    route({ servicePrincipals: () => json({ id: ID }), messageTraces: () => json(body, 401) });
    expect((await run('--mail-delivery')).text).toContain('setup may also still be in progress');
  });

  it('does not call an empty first page "no data"', async () => {
    const empty = () => json({ value: [], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next' });
    request.mockImplementation(async () => empty());
    for (const flags of [['--mail-delivery'], ['--quarantine-requests'], ['--direct-routing'], AUDIO]) {
      const { outcome, text } = await run(...flags);
      expect(outcome).toBe('inconclusive');
      expect(text).toContain('INCONCLUSIVE  FIRST PAGE EMPTY');
    }
    route({ '/sessions': empty, 'callRecords?': () => list({ id: ID, modalities: ['audio'] }) });
    expect((await run(...AUDIO)).text).toContain('FIRST PAGE EMPTY');
    route({ configurationPolicies: () => list(), deviceConfigurations: () => list(), getConfigurationPolicy: () => json({ TotalRowCount: 5, Schema: [], Values: [] }) });
    expect((await run('--policy-deployment')).text).toContain('FIRST PAGE EMPTY');
  });

  it.each([['rows', [{ ReleaseStatus: 'Requested', Expires: ago(-600), RequestedTime: ago(5) }]], ['no rows', []]])(
    'does not trust quarantine %s that came with a warning', async (_name, value) => {
      const answer = (warnings: unknown) => request.mockImplementation(async () => json({ value, '@adminapi.warnings': warnings }));
      answer(['secret warning']);
      const { outcome, text } = await run('--quarantine-requests');
      expect(outcome).toBe('inconclusive');
      expect(text).toContain('Exchange added a warning (text withheld)');
      expect(text).toContain('INCONCLUSIVE  Exchange added a warning');
      expect(text).not.toMatch(/secret|PASS|The role works/);
      answer([]);
      expect((await run('--quarantine-requests')).text).not.toContain('warning');
    });

  it('reports a redirect as a redirect', async () => {
    request.mockImplementation(async () => new Response(null, { status: 302, headers: { location: 'https://secret.example' } }));
    for (const usage of SOURCE_PROBE_USAGE) {
      const { outcome, text } = await run(...usage.split(' '));
      expect(outcome).toBe('fail');
      expect(text).toContain('REDIRECTED');
      expect(text).not.toContain('secret');
    }
  });

  it('names the permission held whenever the Direct Routing log was read', async () => {
    const pages = [{ value: [{ callType: 'ByotIn' }] }, { value: [] }, { value: [], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next' }];
    for (const [roles, expected] of [[[NARROW], `${NARROW} alone`], [['CallRecords.Read.All'], 'CallRecords.Read.All alone'], [[NARROW, 'CallRecords.Read.All'], 'both permissions held']] as const) {
      grant(...roles);
      for (const page of pages) {
        request.mockImplementation(async () => json(page));
        const { outcome, text } = await run('--direct-routing');
        expect(outcome).toBe('inconclusive');
        expect(text.split('\n').at(-1)).toContain(`Read with ${expected}.`);
      }
    }
  });

  it('needs most device configuration profiles in the report, and says what it cannot tell', async () => {
    const profiles = Array.from({ length: 50 }, (_, i) => ({ id: `profile-${i}` }));
    const covered = (n: number) => route({
      configurationPolicies: () => list({ id: ID, isAssigned: true }), deviceConfigurations: () => list(...profiles),
      getConfigurationPolicy: () => json({
        TotalRowCount: n + 1, Schema: ['PolicyId', 'NumberOfErrorDevices', 'NumberOfConflictDevices'].map((Column) => ({ Column })),
        Values: [ID, ...profiles.slice(0, n).map((p) => p.id)].map((id) => [id, 0, 0]),
      }),
    });
    for (const n of [1, 44]) {
      covered(n);
      expect(await run('--policy-deployment')).toMatchObject({ outcome: 'inconclusive', text: expect.stringContaining('the probe cannot tell which') });
    }
    covered(45);
    expect(await run('--policy-deployment')).toMatchObject({ outcome: 'pass', text: expect.stringContaining('45 of 50') });
  });

  it('separates a response that stopped from one that never came', async () => {
    const cut = () => new Response(new ReadableStream({ pull(c) { c.error(new Error('secret')); } }));
    request.mockImplementation(async () => cut());
    for (const usage of SOURCE_PROBE_USAGE) {
      const { outcome, text } = await run(...usage.split(' '));
      expect(outcome).toBe('fail');
      expect(text).toContain('response stopped before it was complete');
      expect(text).not.toContain('secret');
    }
    request.mockRejectedValue(new Error('secret'));
    expect((await run('--direct-routing')).text).toContain('No response');
  });

  it('keeps the other calls when one call has no sessions', async () => {
    const other = '11111111-2222-4333-8444-666666666666';
    route({
      [`${ID}/sessions`]: () => json({}, 404),
      '/sessions': () => list({ segments: [{ media: [{ label: 'main-audio', streams: [{ averageJitter: 'PT0.01S' }] }] }] }),
      'callRecords?': () => list({ id: ID, modalities: ['audio'] }, { id: other, modalities: ['audio'] }),
    });
    const { outcome, text } = await run(...AUDIO);
    expect(outcome).toBe('pass');
    expect(text).toContain('NOT FOUND for this one call');
    expect(text).not.toContain('may not be set up');
    route({ '/sessions': () => json({}, 404), 'callRecords?': () => list({ id: ID, modalities: ['audio'] }) });
    expect(await run(...AUDIO)).toMatchObject({ outcome: 'inconclusive', text: expect.stringContaining('were not found') });
  });

  it('ends in a verdict when values are objects with their own toString', async () => {
    const bad = { toString: 'x', valueOf: 'x' };
    const names = ['id', 'status', 'receivedDateTime', 'recipientAddress', 'ReleaseStatus', 'Expires', 'RequestedTime', 'inviteDateTime', 'finalSipCode',
      'callType', 'successfulCall', 'trunkFullyQualifiedDomainName', 'PolicyId', 'NumberOfErrorDevices', 'endDateTime', 'modalities'];
    const row = { ...Object.fromEntries(names.map((n) => [n, bad])), isAssigned: true };
    request.mockImplementation(async (url: string) => json(url.includes('/reports/')
      ? { TotalRowCount: bad, Schema: names.map((Column) => ({ Column })), Values: [names.map(() => bad)] }
      : { value: [row], '@odata.nextLink': bad }));
    for (const usage of SOURCE_PROBE_USAGE) {
      const { outcome, text } = await run(...usage.split(' '));
      expect(outcome).toBe('inconclusive');
      expect(text).toContain('INCONCLUSIVE  ');
    }
  });

  it('turns an unexpected error into a fixed verdict', async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => { throw new Error('secret'); });
    const { outcome, text } = await run('--direct-routing');
    expect(outcome).toBe('fail');
    expect(text).toContain('FAIL  UNEXPECTED ERROR');
    expect(text).not.toContain('secret');
  });
});

it('never prints sensitive values, names that look like values, tokens or error bodies', async () => {
  const sensitive = {
    id: ID, Identity: 'secret-identity', userPrincipalName: 'person@contoso.com', subject: 'secret-subject', callerNumber: '+15551234567',
    fromIP: '203.0.113.9', displayName: 'secret-person', trunkFullyQualifiedDomainName: 'secret-sbc.contoso.com',
    // Values used as property names.
    'person@contoso.com': 1, '203.0.113.9': 1, '+15551234567': 1, [ID]: 1,
    // Values that look like ordinary field names.
    AliceCANARY: 1, deadbeefCANARY0123: 1, john_smith_contoso_comCANARY: 1, CANARYRequestTime: ago(5),
    status: 'secret-status', ReleaseStatus: 'Requested', finalSipCode: 486, callType: 'secret-type', successfulCall: false,
    recipientAddress: 'person@contoso.com', receivedDateTime: ago(5), inviteDateTime: ago(5), ReceivedTime: ago(5), Expires: ago(-5),
    isAssigned: true, modalities: ['audio'], startDateTime: ago(300), endDateTime: ago(290), lastModifiedDateTime: ago(280),
    segments: [{ media: [{ label: 'secret-audio', callerNetwork: { ipAddress: '203.0.113.9' }, streams: [{ streamId: 'secret-stream', averageJitter: 'PT0.5S' }] }] }],
    PolicyId: ID, NumberOfErrorDevices: 4321, NumberOfConflictDevices: 4321,
  };
  const page = { value: [sensitive], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/secret-link' };
  const report = { TotalRowCount: 1, Schema: Object.keys(sensitive).map((Column) => ({ Column })), Values: [Object.values(sensitive)] };
  grant('ExchangeMessageTrace.Read.All', 'Exchange.ManageAsApp', 'DeviceManagementConfiguration.Read.All', NARROW, 'CallRecords.Read.All', 'secret-role');

  const replies = [
    async (url: string) => json(url.includes('/reports/') ? report : page),
    async () => json({ error: { message: 'secret person@contoso.com', innerError: sensitive } }, 403),
    async () => new Response('secret person@contoso.com'),
    async () => { throw new Error('secret person@contoso.com'); },
  ];
  for (const [i, reply] of replies.entries()) {
    request.mockImplementation(reply);
    for (const usage of SOURCE_PROBE_USAGE) {
      const { outcome, text } = await run(...usage.split(' '));
      expect(outcome === 'fail').toBe(i > 0);
      if (i === 0) expect(text).toContain('unlisted name(s) withheld');
      expect(text).not.toMatch(/secret|contoso|canary|203\.0\.113|5551234567|11111111-2222|a1b2c3d4|PT0\.5S|4321|486|e30\./i);
    }
  }
});
