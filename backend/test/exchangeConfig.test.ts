import {
  EXCHANGE_SOURCES, exchangePageStatus, exchangeTab, exchangeTabSearch, needsAttention,
  type ExchangeConfiguration, type ExchangeSection, type ExchangeSource, type PostureFinding, type Status,
} from '@hub/shared';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  run: vi.fn(), warned: vi.fn(), hasAppRole: vi.fn(), loadConfiguration: vi.fn(), collectConfiguration: vi.fn(), refreshWait: vi.fn(), inflight: new Map<string, unknown>(),
}));
vi.mock('../src/exchange/client', async (original) => ({
  ...(await original<typeof import('../src/exchange/client')>()),
  exchangeFor: () => ({ run: async (c: string) => ({ rows: await mocks.run(c), warned: mocks.warned(c) ?? false }), hasAppRole: mocks.hasAppRole }),
}));
vi.mock('../src/store', () => ({ loadConfiguration: mocks.loadConfiguration }));
vi.mock('../src/scheduler', () => ({
  collectConfiguration: mocks.collectConfiguration, configurationKey: (tid: string) => `${tid}:config`, inflight: mocks.inflight, refreshWait: mocks.refreshWait,
}));

import { exchangeChecks } from '../src/exchange/checks';
import { ExchangeError } from '../src/exchange/client';
import { collectExchangeConfiguration, type InboundConnector, type RemoteDomain, type Results, type TransportRule } from '../src/exchange/config';
import { exchangeRoutes } from '../src/exchange/routes';

const TID = 'a1b2c3d4-1111-4222-8333-abcdefabcdef';
const refused = (status: number) => Object.assign(new ExchangeError(`Exchange ${status}`), { status });
const ROWS: Record<string, unknown[]> = {
  'Get-AcceptedDomain': [{ DomainName: 'contoso.com', DomainType: 'Authoritative', Default: true, MatchSubDomains: false }],
  'Get-InboundConnector': [{
    Name: 'Partner', Enabled: true, ConnectorType: 'Partner', SenderDomains: ['smtp:fabrikam.com;1'], SenderIPAddresses: [], TlsSenderCertificateName: null,
    RestrictDomainsToIPAddresses: false, RestrictDomainsToCertificate: false, RequireTls: true, TreatMessagesAsInternal: false,
  }],
  'Get-OutboundConnector': [],
  'Get-TransportRule': [{ Name: 'Banner', Priority: 0, State: 'Enabled', Mode: 'Enforce', SetSCL: null, Conditions: ['x'], ActivationDate: null, ExpiryDate: null }],
  'Get-RemoteDomain': [{ Name: 'Default', DomainName: '*', AutoForwardEnabled: true, AutoReplyEnabled: true, AllowedOOFType: 'External' }],
  'Get-OrganizationConfig': [{ DisplayName: 'Contoso', AuditDisabled: false }],
};
const collect = async (limit?: number) => {
  const result = await collectExchangeConfiguration(TID, limit);
  return { ...result, of: (source: ExchangeSource) => result.sections.find((s) => s.source === source)! };
};
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  for (const mock of Object.values(mocks)) if (typeof mock === 'function') mock.mockReset();
  mocks.inflight.clear();
  mocks.hasAppRole.mockResolvedValue(true);
  mocks.run.mockImplementation(async (cmdlet: string) => ROWS[cmdlet]);
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => log.mockRestore());

describe('Exchange configuration status', () => {
  it('makes no Exchange calls and omits the checks without the app role', async () => {
    mocks.hasAppRole.mockResolvedValue(false);
    const { sections, findings } = await collect();
    expect(sections).toHaveLength(6);
    expect(sections.every((s) => s.status === 'notConfigured')).toBe(true);
    expect(findings).toEqual([]);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('reports an unreadable token as failed, not as not configured', async () => {
    mocks.hasAppRole.mockRejectedValue(new ExchangeError('Unreadable Exchange access token'));
    const { sections, findings } = await collect();
    expect(sections.every((s) => s.status === 'failed')).toBe(true);
    expect(findings.map((f) => f.state)).toEqual(['unavailable', 'unavailable', 'unavailable']);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('shows available rows, including a genuine zero', async () => {
    const { of, findings } = await collect();
    expect(of('acceptedDomains')).toMatchObject({ status: 'available', total: 1, incomplete: false, rows: [['contoso.com', 'Authoritative', 'Yes', 'No']] });
    expect(of('inboundConnectors').rows[0].slice(0, 4)).toEqual(['Partner', 'Enabled', 'Partner', 'fabrikam.com']);
    expect(of('outboundConnectors')).toMatchObject({ status: 'available', total: 0, incomplete: false, rows: [] });
    expect(findings).toHaveLength(3);
    for (const source of Object.keys(EXCHANGE_SOURCES) as ExchangeSource[]) {
      for (const row of of(source).rows) expect(row).toHaveLength(EXCHANGE_SOURCES[source].columns.length);
    }
  });

  it.each([[401, 'denied'], [403, 'denied'], [500, 'failed']] as const)('keeps five sources when one returns %i', async (status, expected) => {
    mocks.run.mockImplementation(async (cmdlet: string) => {
      if (cmdlet === 'Get-TransportRule') throw refused(status);
      return ROWS[cmdlet];
    });
    const { of, sections, findings } = await collect();
    expect(of('transportRules').status).toBe(expected);
    expect(sections.filter((s) => s.status === 'available')).toHaveLength(5);
    expect(findings.find((f) => f.id === 'exoSpamBypass')).toMatchObject({ status: 'in', state: 'unavailable' });
    expect(findings.find((f) => f.id === 'exoInboundConnectors')?.state).toBe('ready');
  });

  it('fails only the source that runs into the time limit', async () => {
    mocks.run.mockImplementation((cmdlet: string) => (cmdlet === 'Get-RemoteDomain' ? new Promise(() => {}) : Promise.resolve(ROWS[cmdlet])));
    const { of, sections } = await collect(50);
    expect(of('remoteDomains').status).toBe('failed');
    expect(sections.filter((s) => s.status === 'available')).toHaveLength(5);
  });

  it('shows missing and unrecognised values as Unknown', async () => {
    mocks.run.mockImplementation(async (cmdlet: string) => (cmdlet === 'Get-OrganizationConfig' ? [{}] : [{ ConnectorType: 'New', State: 7, Mode: 'New' }]));
    const { sections, findings } = await collect();
    const cells = sections.flatMap((s) => (s.source === 'organization' ? s.rows.map((r) => r[1]) : s.rows.flat()));
    expect(new Set(cells)).toEqual(new Set(['Unknown']));
    expect(findings.every((f) => f.status === 'in' && f.state === 'incomplete')).toBe(true);
  });

  it('fails the organization section unless there is exactly one record', async () => {
    mocks.run.mockResolvedValue([]);
    expect((await collect()).of('organization').status).toBe('failed');
  });

  it('logs the source and status, never values', async () => {
    mocks.run.mockRejectedValue(new Error('secret-value'));
    await collect();
    expect(log).toHaveBeenCalledTimes(6);
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });
});

describe('Exchange configuration limits', () => {
  const rules = (n: number) => mocks.run.mockImplementation(async (cmdlet: string) =>
    (cmdlet === 'Get-TransportRule' ? Array.from({ length: n }, () => ROWS[cmdlet][0]) : ROWS[cmdlet]));

  it.each([[999, false, 'ok'], [1000, true, 'in']] as const)('stores 500 of %i rows; possibly incomplete: %s', async (n, incomplete, status) => {
    rules(n);
    const { of, findings } = await collect();
    expect(of('transportRules')).toMatchObject({ status: 'available', total: n, incomplete });
    expect(of('transportRules').rows).toHaveLength(500);
    expect(findings.find((f) => f.id === 'exoSpamBypass')?.status).toBe(status);
  });

  it('checks the rows beyond the storage limit', async () => {
    mocks.run.mockImplementation(async (cmdlet: string) => (cmdlet === 'Get-TransportRule'
      ? [...Array.from({ length: 600 }, () => ROWS[cmdlet][0]), { Name: 'Last', State: 'Enabled', Mode: 'Enforce', SetSCL: -1, Conditions: null }]
      : ROWS[cmdlet]));
    expect((await collect()).findings.find((f) => f.id === 'exoSpamBypass')).toMatchObject({ status: 'cr', table: { rows: [['Last', 'Critical', expect.any(String)]] } });
  });
});

describe('Exchange checks', () => {
  const connector: InboundConnector = {
    Name: 'c', Enabled: true, ConnectorType: 'Partner', SenderDomains: ['fabrikam.com'], SenderIPAddresses: [], TlsSenderCertificateName: null,
    RestrictDomainsToIPAddresses: false, RestrictDomainsToCertificate: false, RequireTls: true, TreatMessagesAsInternal: false,
  };
  const rule: TransportRule = { Name: 'r', Priority: 0, State: 'Enabled', Mode: 'Enforce', SetSCL: -1, Conditions: 1, ActivationDate: null, ExpiryDate: null };
  const NOW = Date.parse('2027-01-01T12:00:00Z');
  const domain: RemoteDomain = { Name: 'd', DomainName: '*', AutoForwardEnabled: false, AutoReplyEnabled: true, AllowedOOFType: 'External' };
  const check = (id: string, rows: { c?: InboundConnector[]; r?: TransportRule[]; d?: RemoteDomain[] }, incomplete = false) => exchangeChecks({
    inboundConnectors: { status: 'available', rows: rows.c ?? [], incomplete },
    transportRules: { status: 'available', rows: rows.r ?? [], incomplete },
    remoteDomains: { status: 'available', rows: rows.d ?? [], incomplete },
  } as Pick<Results, 'inboundConnectors' | 'transportRules' | 'remoteDomains'>, NOW).find((f) => f.id === id)!;

  it.each<[string, Partial<InboundConnector>, string]>([
    ['limited to one domain', {}, 'ok'],
    ['internal without a restriction', { TreatMessagesAsInternal: true }, 'cr'],
    ['internal with a restriction', { TreatMessagesAsInternal: true, TlsSenderCertificateName: 'mail.fabrikam.com', RestrictDomainsToCertificate: true }, 'wn'],
    ['internal with an unknown restriction', { TreatMessagesAsInternal: true, TlsSenderCertificateName: 'mail.fabrikam.com', RestrictDomainsToCertificate: undefined }, 'wn'],
    ['all domains without a restriction', { SenderDomains: ['*'] }, 'wn'],
    ['no domain and no restriction', { SenderDomains: [] }, 'wn'],
    ['all domains from known addresses', { SenderDomains: ['*'], RestrictDomainsToIPAddresses: true }, 'ok'],
    ['on-premises without a certificate', { ConnectorType: 'OnPremises', SenderIPAddresses: ['203.0.113.1'] }, 'wn'],
    ['on-premises with a certificate', { ConnectorType: 'OnPremises', TlsSenderCertificateName: 'mail.contoso.com' }, 'ok'],
    ['disabled', { Enabled: false, TreatMessagesAsInternal: true }, 'ok'],
    ['unknown state with a problem', { Enabled: undefined, TreatMessagesAsInternal: true }, 'in'],
    ['unknown internal setting', { TreatMessagesAsInternal: undefined }, 'in'],
    ['unknown type', { ConnectorType: undefined }, 'in'],
    ['unknown domains', { SenderDomains: undefined }, 'in'],
  ])('rates an inbound connector: %s', (_name, change, status) => {
    expect(check('exoInboundConnectors', { c: [{ ...connector, ...change }] }).status).toBe(status);
  });

  it.each<[string, Partial<TransportRule>, string]>([
    ['no bypass', { SetSCL: null }, 'ok'],
    ['another level', { SetSCL: 5 }, 'ok'],
    ['bypass with a condition', {}, 'wn'],
    ['bypass without conditions', { Conditions: 0 }, 'cr'],
    ['disabled', { State: 'Disabled', Conditions: 0 }, 'ok'],
    ['test mode', { Mode: 'Audit', Conditions: 0 }, 'ok'],
    ['unknown conditions', { Conditions: undefined }, 'in'],
    ['unknown level', { SetSCL: undefined }, 'in'],
    ['unknown state', { State: undefined }, 'in'],
    ['unknown mode', { Mode: undefined }, 'in'],
  ])('rates a transport rule: %s', (_name, change, status) => {
    expect(check('exoSpamBypass', { r: [{ ...rule, ...change }] }).status).toBe(status);
  });

  it.each<[string, Partial<InboundConnector>, string]>([
    ['only the partner IP setting', { RestrictDomainsToIPAddresses: true }, 'cr'],
    ['only the partner certificate setting', { RestrictDomainsToCertificate: true }, 'cr'],
    ['addresses', { SenderIPAddresses: ['203.0.113.1'] }, 'wn'],
    ['a certificate name with TLS', { TlsSenderCertificateName: 'mail.contoso.com' }, 'wn'],
    ['a certificate name without TLS', { TlsSenderCertificateName: 'mail.contoso.com', RequireTls: false }, 'wn'],
    ['neither a name nor addresses, without TLS', { RequireTls: false }, 'cr'],
    ['neither a name nor addresses, and unreadable TLS', { RequireTls: undefined }, 'cr'],
    ['a certificate name and unreadable TLS', { TlsSenderCertificateName: 'mail.contoso.com', RequireTls: undefined }, 'wn'],
  ])('rates an on-premises connector that treats mail as internal with %s', (_name, change, status) => {
    const c = { ...connector, ConnectorType: 'OnPremises' as const, TreatMessagesAsInternal: true, ...change };
    expect(check('exoInboundConnectors', { c: [c] }).status).toBe(status);
  });

  it('calls a certificate name without TLS unknown, for on-premises connectors only', () => {
    const internal = { ...connector, TreatMessagesAsInternal: true, TlsSenderCertificateName: 'mail.contoso.com', RequireTls: false };
    expect(check('exoInboundConnectors', { c: [{ ...internal, ConnectorType: 'OnPremises' }] }).table?.rows[0]).toEqual(['c', 'Warning',
      "Mail is treated as internal. A certificate name is set, but TLS is not required. Microsoft's documentation does not say whether the name still limits this connector. Check it in Exchange."]);
    expect(check('exoInboundConnectors', { c: [{ ...internal, RestrictDomainsToCertificate: true }] }).status).toBe('cr');
  });

  it('does not count a certificate name without TLS, and never calls unreadable TLS healthy', () => {
    const named = { ...connector, ConnectorType: 'OnPremises' as const, SenderIPAddresses: ['203.0.113.1'], TlsSenderCertificateName: 'mail.contoso.com' };
    expect(check('exoInboundConnectors', { c: [named] }).status).toBe('ok');
    const without = check('exoInboundConnectors', { c: [{ ...named, RequireTls: false }] });
    expect(without.status).toBe('wn');
    expect(without.table?.rows[0][2]).toContain('TLS is not required');
    expect(check('exoInboundConnectors', { c: [{ ...named, RequireTls: undefined }] })).toMatchObject({ status: 'in', state: 'incomplete' });
  });

  it('says that the internal setting is unreadable next to another problem', () => {
    const f = check('exoInboundConnectors', { c: [{ ...connector, SenderDomains: ['*'], TreatMessagesAsInternal: undefined }] });
    expect(f.status).toBe('wn');
    expect(f.table?.rows[0][2]).toMatch(/all sender domains.*internal could not be read/);
  });

  const at = (ms: number) => ({ earliest: ms, latest: ms });
  it.each<[string, Partial<TransportRule>, string]>([
    ['expired', { ExpiryDate: at(NOW - 1) }, 'ok'],
    ['expiring later', { ExpiryDate: at(NOW + 1) }, 'cr'],
    ['not active yet', { ActivationDate: at(NOW + 1) }, 'ok'],
    ['already active', { ActivationDate: at(NOW - 1) }, 'cr'],
    ['possibly expired', { ExpiryDate: { earliest: NOW - 1, latest: NOW + 1 } }, 'cr'],
    ['possibly active', { ActivationDate: { earliest: NOW - 1, latest: NOW + 1 } }, 'cr'],
  ])('rates a bypass rule by its dates: %s', (_name, change, status) => {
    expect(check('exoSpamBypass', { r: [{ ...rule, Conditions: 0, ...change }] }).status).toBe(status);
  });

  it('reports a bypass rule with unreadable dates', () => {
    const f = check('exoSpamBypass', { r: [{ ...rule, Conditions: 0, ActivationDate: undefined, ExpiryDate: undefined }] });
    expect(f.status).toBe('cr');
    expect(f.table?.rows[0][2]).toContain('date could not be read');
  });

  it('keeps remote forwarding informational', () => {
    expect(check('exoRemoteForwarding', { d: [domain] })).toMatchObject({ status: 'in', state: 'ready' });
    expect(check('exoRemoteForwarding', { d: [{ ...domain, AutoForwardEnabled: true }] })).toMatchObject({ status: 'in', state: 'ready', table: { rows: [['d', '*']] } });
    expect(check('exoRemoteForwarding', { d: [{ ...domain, AutoForwardEnabled: undefined }] })).toMatchObject({ status: 'in', state: 'incomplete' });
  });

  it('is never healthy with incomplete data, and still reports a problem', () => {
    for (const id of ['exoInboundConnectors', 'exoSpamBypass', 'exoRemoteForwarding']) {
      expect(check(id, {})).toMatchObject({ state: 'ready' });
      expect(check(id, {}, true)).toMatchObject({ status: 'in', state: 'incomplete' });
    }
    expect(check('exoSpamBypass', { r: [{ ...rule, Conditions: 0 }] }, true).status).toBe('cr');
  });
});

describe('Exchange values', () => {
  const only = (cmdlet: string, row: object) => mocks.run.mockImplementation(async (c: string) => (c === cmdlet ? [row] : ROWS[c]));
  const bypass = { Name: 'r', Priority: 0, State: 'Enabled', Mode: 'Enforce', SetSCL: -1, Conditions: null, ActivationDate: null, ExpiryDate: null };
  const day = 86_400_000;
  const iso = (offset: number) => new Date(Date.now() + offset).toISOString();

  it.each<[unknown, string, string]>([
    [null, 'None', 'cr'], [[], 'None', 'cr'], [['FromScope'], '1', 'wn'], [[{ Name: 'x' }], '1', 'wn'], [['x', null], '1', 'wn'],
    [[null], 'Unknown', 'in'], [[''], 'Unknown', 'in'], [[{}], 'Unknown', 'in'], [[{ Name: null }], 'Unknown', 'in'], ['x', 'Unknown', 'in'], [{}, 'Unknown', 'in'],
  ])('reads the conditions %j as %s', async (Conditions, cell, status) => {
    only('Get-TransportRule', { ...bypass, Conditions });
    const { of, findings } = await collect();
    expect(of('transportRules').rows[0][4]).toBe(cell);
    expect(findings.find((f) => f.id === 'exoSpamBypass')?.status).toBe(status);
  });

  it.each<[object, string, string]>([
    [{ ExpiryDate: iso(-day) }, 'Expired', 'ok'],
    [{ ActivationDate: iso(day) }, 'Not active yet', 'ok'],
    [{ ActivationDate: iso(-day), ExpiryDate: iso(day) }, 'Enabled', 'cr'],
    [{ ExpiryDate: iso(-day), State: 'Disabled' }, 'Disabled', 'ok'],
    // Without a time zone, a date close to now does not prove that the rule has expired.
    [{ ExpiryDate: iso(-3_600_000).slice(0, 19) }, 'Enabled', 'cr'],
    [{ ExpiryDate: iso(-2 * day).slice(0, 19) }, 'Expired', 'ok'],
    [{ ExpiryDate: '0001-01-01T00:00:00' }, 'Enabled, dates unknown', 'cr'],
    [{ ExpiryDate: '1/2/2026' }, 'Enabled, dates unknown', 'cr'],
    ...['2026-02-31T00:00:00', '2025-02-29T00:00:00Z', '2026-04-31T10:00:00+02:00'].map((ExpiryDate): [object, string, string] => [{ ExpiryDate }, 'Enabled, dates unknown', 'cr']),
    [{ ExpiryDate: '2024-02-29T00:30:00+02:00' }, 'Expired', 'ok'],
    [{ ExpiryDate: undefined }, 'Enabled, dates unknown', 'cr'],
  ])('reads the rule dates %j as %s', async (change, cell, status) => {
    only('Get-TransportRule', { ...bypass, ...change });
    const { of, findings } = await collect();
    expect(of('transportRules').rows[0][2]).toBe(cell);
    expect(findings.find((f) => f.id === 'exoSpamBypass')?.status).toBe(status);
  });

  it.each<[string[], string]>([
    [['smtp: fabrikam.com ;1', ' SMTP:*;1'], 'fabrikam.com, *'],
    [['smtp:a.com;1,smtp:b.com;1'], 'Unknown'], [['a.com b.com'], 'Unknown'], [['a.com;b.com'], 'Unknown'], [['ok.com', 'a.com,*'], 'Unknown'], [['smtp:;1'], 'Unknown'],
  ])('reads the sender domains %j as %s', async (SenderDomains, cell) => {
    only('Get-InboundConnector', { ...(ROWS['Get-InboundConnector'][0] as object), SenderDomains });
    expect((await collect()).of('inboundConnectors').rows[0][3]).toBe(cell);
  });

  it('marks only a source with warnings as possibly incomplete', async () => {
    mocks.warned.mockImplementation((cmdlet: string) => cmdlet === 'Get-TransportRule');
    const { sections, findings } = await collect();
    expect(sections.filter((s) => s.incomplete).map((s) => s.source)).toEqual(['transportRules']);
    expect(findings.find((f) => f.id === 'exoSpamBypass')).toMatchObject({ status: 'in', state: 'incomplete' });
  });
});

describe('Exchange page status', () => {
  const section = (change: Partial<ExchangeSection> = {}): ExchangeSection => ({ source: 'transportRules', status: 'available', total: 0, incomplete: false, rows: [], ...change });
  const finding = (status: PostureFinding['status'], state: PostureFinding['state'] = 'ready'): PostureFinding =>
    ({ id: 'x', title: 'x', status, state, detail: '', coverage: '', action: '', refs: [], permissions: [] });
  const config = (change: Partial<ExchangeConfiguration> = {}): ExchangeConfiguration =>
    ({ pending: false, stale: false, sections: [section()], findings: [finding('ok'), finding('in')], ...change });

  it.each<[string, Status, ExchangeConfiguration | undefined, boolean, Status]>([
    ['healthy', 'ok', config(), false, 'ok'],
    ['refreshing', 'ok', config({ pending: true }), false, 'ok'],
    ['critical finding', 'ok', config({ findings: [finding('wn'), finding('cr')] }), false, 'cr'],
    ['warning finding', 'ok', config({ findings: [finding('wn')] }), false, 'wn'],
    ['worse service', 'cr', config({ findings: [finding('wn')] }), false, 'cr'],
    ['not configured', 'ok', config({ sections: [section({ status: 'notConfigured' })], findings: [] }), false, 'ok'],
    ['loading', 'ok', undefined, false, 'in'],
    ['first collection', 'ok', config({ pending: true, sections: [], findings: [] }), false, 'in'],
    ['request failed', 'ok', undefined, true, 'in'],
    ['request failed after data', 'ok', config(), true, 'in'],
    ['stale', 'ok', config({ stale: true }), false, 'in'],
    ['denied section', 'ok', config({ sections: [section(), section({ status: 'denied' })] }), false, 'in'],
    ['failed section', 'ok', config({ sections: [section({ status: 'failed' })] }), false, 'in'],
    ['incomplete section', 'ok', config({ sections: [section({ incomplete: true })] }), false, 'in'],
    ['incomplete finding', 'ok', config({ findings: [finding('in', 'incomplete')] }), false, 'in'],
    ['problem while loading', 'wn', undefined, false, 'wn'],
  ])('%s', (_name, service, data, failed, expected) => expect(exchangePageStatus(service, data, failed)).toBe(expected));

  it('counts critical and warning findings only', () => {
    expect(needsAttention([finding('cr'), finding('wn'), finding('in'), finding('ok')])).toBe(2);
  });
});

describe('GET /api/services/exchange/configuration', () => {
  const get = async (hasRole = true) => {
    const app = Fastify();
    app.addHook('preHandler', async (req) => { req.user = { tid: TID, hasRole } as typeof req.user; });
    await app.register(exchangeRoutes);
    const res = await app.inject('/api/services/exchange/configuration');
    await app.close();
    return { status: res.statusCode, body: res.json() };
  };
  const finding = { id: 'x', title: 'x', status: 'ok', state: 'ready', detail: '', coverage: '', action: '', refs: [], permissions: [] };
  const stored = (age: number) => ({ collectedAt: new Date(Date.now() - age).toISOString(), sections: [], findings: [finding] });

  it('refuses a user without the reader role and reads nothing', async () => {
    expect((await get(false)).status).toBe(403);
    expect(mocks.loadConfiguration).not.toHaveBeenCalled();
  });

  it('collects on the first visit, and not again while it has to wait', async () => {
    mocks.refreshWait.mockReturnValueOnce(0).mockReturnValue(30);
    mocks.collectConfiguration.mockImplementation(async () => { mocks.inflight.set(`${TID}:config`, true); });
    expect(await get()).toEqual({ status: 200, body: { pending: true, stale: false, sections: [], findings: [] } });
    mocks.inflight.clear();
    expect((await get()).body.pending).toBe(false);
    expect(mocks.collectConfiguration).toHaveBeenCalledTimes(1);
    expect(mocks.collectConfiguration).toHaveBeenCalledWith(TID);
  });

  it('returns stored data, and no healthy check from old data', async () => {
    mocks.loadConfiguration.mockResolvedValueOnce(stored(0)).mockResolvedValueOnce(stored(7 * 86_400_000));
    expect((await get()).body).toMatchObject({ stale: false, findings: [{ status: 'ok', state: 'ready' }] });
    expect((await get()).body).toMatchObject({ stale: true, findings: [{ status: 'in', state: 'delayed' }] });
    expect(mocks.collectConfiguration).not.toHaveBeenCalled();
  });
});

describe('Exchange tab parameter', () => {
  it.each([
    ['', '', 'overview'], ['?tab=configuration', '', 'configuration'], ['?tab=security', '', 'security'], ['?demo=true&tab=security', '', 'security'],
    ['?tab=bad', '', 'overview'], ['?tab=toString', '', 'overview'], ['?tab=Security', '', 'overview'], ['?tab=', '', 'overview'],
    ['?tab=security', '#kpi-mailboxes', 'overview'], ['?tab=security', '#other', 'security'], ['?tab=configuration&panel=finding-I1', '', 'overview'],
  ])('reads "%s%s" as %s', (search, hash, tab) => expect(exchangeTab(search, hash)).toBe(tab));

  it('keeps other parameters and closes an open list', () => {
    expect(exchangeTabSearch('?demo=true&panel=a&item=b', 'security')).toBe('demo=true&tab=security');
    expect(exchangeTabSearch('?demo=true&tab=security', 'overview')).toBe('demo=true');
  });
});
