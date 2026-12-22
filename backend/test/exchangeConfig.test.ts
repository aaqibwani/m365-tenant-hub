import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceSnapshot } from '@hub/shared';
import { cfg } from '../src/config';
import type { Graph } from '../src/graph';
import * as graphClient from '../src/graph';
import * as riskClient from '../src/collectors/exchangeRisk';
import { present } from '../src/insights/evidence';
import { exchangeFindings, snapshotLifetime, type ExchangeSections } from '../src/posture/exchangeConfig';
import { exchangeSnapshot } from '../src/posture/exchangeSnapshot';
import { collect } from '../src/collectors';
import { parseRisk } from '../src/collectors/exchangeRisk';

const tenant = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const id = '33333333-3333-4333-8333-333333333333';
const now = Date.parse('2026-12-22T12:00:00Z');
const at = (n: number) => new Date(now + n).toISOString();
const root = '/admin/configurationManagement';
const url = `https://graph.microsoft.com/v1.0${root}/configurationSnapshots`;
const connection = 'microsoft.exchange.hostedconnectionfilterpolicy';
const job = {
  displayName: 'M365 Tenant Hub - Exchange', tenantId: tenant, resources: [connection],
  createdDateTime: at(-60000), completedDateTime: at(-1000), status: 'succeeded', resourceLocation: `${url}('${id}')`,
};
const baseline = { id, resources: [
  { resourceType: connection, properties: { Identity: 'Default', IPAllowList: ['192.0.2.1'], EnableSafeList: false } },
  { resourceType: 'microsoft.exchange.organizationconfig', properties: { AuditDisabled: true } },
] };
function graph(jobs: unknown[] = [job], snapshot: unknown = baseline) {
  const list = vi.fn(async (path: string) => path.includes('configurationSnapshotJobs') ? jobs : []);
  const get = vi.fn(async () => snapshot);
  return { list, get, g: { list, get, report: async () => [] } as unknown as Graph };
}
const active = { Name: 'Live', Enabled: true, Mode: 'Enforce', SetSCL: -1, SenderDomainIs: ['example.org'], RedirectDomains: [] };
const off = { Name: 'Default', IsDefault: true, AutoForwardingMode: 'Off' };
const mailFlow = {
  accepteddomain: [{ Identity: 'EXAMPLE.org.' }], transportrule: [active], hostedoutboundspamfilterpolicy: [off],
};
function worker(data: ExchangeSections) {
  return Object.fromEntries(exchangeFindings(data, 'worker', at(0)).map(f => [f.id, f]));
}

describe('Exchange policy observations', () => {
  it('distinguishes broad, sender-domain and unenforced SCL bypasses', () => {
    const { spamBypass } = worker({ transportrule: [
      active, { ...active, Enabled: false, SenderDomainIs: [' '] },
      { ...active, Mode: 'AuditAndNotify', SenderDomainIs: [] }, { ...active, SetSCL: null },
    ] });
    expect(spamBypass).toMatchObject({ status: 'cr', state: 'ready', refs: ['MT.1043', 'CIS.M365.6.2.2'] });
    expect(spamBypass.detail).toContain('3 rules set SCL −1, 1 specify sender domains and 1 are enforced');
    expect(spamBypass.table?.rows.map(r => r[1])).toEqual(['Enforced', 'Disabled', 'Audit']);
    expect(worker({ transportrule: [{ ...active, Enabled: false }] }).spamBypass.status).toBe('wn');
  });

  it('compares exact accepted domains for enforced redirects, ignoring copies and audit-only rules', () => {
    const transportrule = [
      { ...active, RedirectDomains: ['example.ORG', 'outside.example', 'sub.example.org.'] },
      { ...active, Enabled: false, RedirectDomains: ['ignored.example'] },
      { ...active, Mode: 'Audit', RedirectDomains: ['ignored.example'] },
      { ...active, CopyTo: ['ignored.example'] },
    ];
    const result = worker({ ...mailFlow, transportrule }).forwardingPolicy;
    expect(result).toMatchObject({ status: 'cr', state: 'ready' });
    expect(result.table?.rows).toEqual([['Live', 'Redirect to outside.example'], ['Live', 'Redirect to sub.example.org']]);
    expect(worker(mailFlow).forwardingPolicy.status).toBe('ok');
    expect(worker({ ...mailFlow, transportrule: [{ ...active, RedirectDomains: ['?'] }] }).forwardingPolicy)
      .toMatchObject({ status: 'wn', state: 'incomplete' });
  });

  it('requires the default and reviews every outbound policy', () => {
    expect(worker({ ...mailFlow, hostedoutboundspamfilterpolicy: [{ ...off, IsDefault: undefined }] }).forwardingPolicy)
      .toMatchObject({ state: 'incomplete', status: 'in' });
    expect(worker({ ...mailFlow, hostedoutboundspamfilterpolicy: [off, { Name: 'Partner', AutoForwardingMode: 'Automatic' }] })
      .forwardingPolicy.status).toBe('wn');
  });

  it('never treats skipped inventory as measured zero, but accepts an empty successful rule read', () => {
    const risk = parseRisk({ configuration: mailFlow, skipped: ['rules', 'domains'], rules: [], acceptedDomains: [],
      forwarding: [], dkim: [], connectors: [], trace: null, shared: [] });
    expect(risk).toMatchObject({ forwardingUnavailable: true, rulesUnavailable: true });
    expect(worker(risk.configuration!).spamBypass.status).toBe('in');
    expect(worker({ transportrule: [] }).spamBypass.status).toBe('ok');
    expect(Object.values(worker({}))).toHaveLength(19);
    expect(Object.values(worker({})).every(f => f.status === 'in')).toBe(true);
  });

  it('preserves known issues with partial evidence and bounds samples', () => {
    const checks = worker({
      hostedconnectionfilterpolicy: [{ Name: 'Default', IPAllowCount: 0 }, { Name: 'Custom', IPAllowCount: 2 }],
      organizationconfig: [{ AuditDisabled: false, MailTipsAllTipsEnabled: 'false' }],
      safelinkspolicy: Array.from({ length: 10 }, (_, i) => ({ Name: `Policy ${i}`, AllowClickThrough: true })),
      hostedoutboundspamfilterpolicy: [{ Name: 'Strict', RecipientLimitExternalPerHour: 501, NotificationCount: 0 }],
    });
    expect(checks.connectionIPs.status).toBe('wn');
    expect(checks.connectionSafeList.status).toBe('in');
    expect(checks.mailboxAudit.status).toBe('ok');
    expect(checks.mailTips.status).toBe('in');
    expect(checks.safeLinks).toMatchObject({ status: 'wn', state: 'incomplete' });
    expect(checks.safeLinks.table?.rows).toHaveLength(8);
    expect(checks.outboundLimits.table?.rows[0][1]).toContain('exceeds 500');
  });
});

describe('read-only snapshot adapter', () => {
  it('reads only the selected tenant, snapshot ID and requested resources; never persists raw lists', async () => {
    const { g, get, list } = graph([{ ...job, tenantId: other, status: 'failed', createdDateTime: at(0) }, job]);
    const result = await exchangeSnapshot(g, tenant, now);
    expect(list).toHaveBeenCalledWith(expect.stringContaining(`${root}/configurationSnapshotJobs?`));
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(`${root}/configurationSnapshots/${id}`);
    expect(result.map(f => f.id)).toEqual(['connectionIPs', 'connectionSafeList']);
    expect(result[0]).toMatchObject({ status: 'wn', source: 'snapshot', permissions: ['ConfigurationMonitoring.Read.All'],
      observedAt: job.createdDateTime });
    expect(result[1].status).toBe('ok');
    expect(JSON.stringify(result)).not.toContain('192.0.2.1');
  });

  it('uses snapshot-specific rule representations and cannot infer IsDefault from a name', async () => {
    const resources = ['transportrule', 'accepteddomain', 'hostedoutboundspamfilterpolicy'].map(k => `microsoft.exchange.${k}`);
    const { g } = graph([{ ...job, resources, resourceLocation: `${url}/${id}` }], { id, resources: [
      { resourceType: resources[0], properties: { ...active, SetSCL: '-1', RedirectMessageTo: ['smtp:admin@example.org', 'contact'] } },
      { resourceType: resources[1], properties: { Identity: 'example.org' } },
      { resourceType: resources[2], properties: { Identity: 'Default', AutoForwardingMode: 'Off' } },
    ] });
    const result = await exchangeSnapshot(g, tenant, now);
    expect(result[0].status).toBe('cr');
    expect(result[1]).toMatchObject({ status: 'wn', state: 'incomplete' });
    expect(result[1].detail).toContain('Default policy not confirmed');
    expect(JSON.stringify(result)).not.toContain('admin@');
  });

  it.each([
    { tenantId: other }, { displayName: 'Other' }, { status: 'partiallySuccessful' }, { completedDateTime: at(5000) },
    { createdDateTime: at(-snapshotLifetime - 1) }, { resourceLocation: `${url}/${id}?key=123` },
    { resourceLocation: `${url.replace('v1.0', 'beta')}/${id}` }, { resourceLocation: `https://invalid.example/${id}` },
  ])('rejects unsupported job metadata before content access: %j', async overrides => {
    const { g, get } = graph([{ ...job, ...overrides }]);
    const result = await exchangeSnapshot(g, tenant, now);
    expect(result[0].status).toBe('in');
    expect(get).not.toHaveBeenCalled();
  });

  it('does not fall back to prior success, follow nested pagination or leak errors', async () => {
    const { g, get } = graph([job, { ...job, createdDateTime: at(-30000), status: 'failed' }]);
    expect((await exchangeSnapshot(g, tenant, now))[0].state).toBe('unavailable');
    expect(get).not.toHaveBeenCalled();
    for (const data of [{ ...baseline, id: other }, { ...baseline, 'resources@odata.nextLink': 'untrusted' }]) {
      expect((await exchangeSnapshot(graph([job], data).g, tenant, now))[0].state).toBe('unavailable');
    }
    const denied = graph();
    denied.get.mockRejectedValue(new Error('Graph 403 sensitive diagnostic'));
    expect(JSON.stringify(await exchangeSnapshot(denied.g, tenant, now))).not.toContain('sensitive');
  });
});

describe('Exchange configuration rollout', () => {
  afterEach(() => {
    delete cfg.EXCHANGE_CONFIG_SOURCES[tenant];
    delete cfg.GRAPH_INSIGHTS[tenant];
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('combines native and optional checks with no snapshot reads before opt-in', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const { g, get } = graph();
    vi.spyOn(graphClient, 'graphFor').mockReturnValue(g);
    const risk = vi.spyOn(riskClient, 'exchangeRisk').mockResolvedValue(null);
    cfg.GRAPH_INSIGHTS[tenant] = ['sharedSignIn'];
    expect((await collect(tenant, 'exchange')).posture?.map(f => f.id)).toEqual(['sharedSignIn']);
    cfg.EXCHANGE_CONFIG_SOURCES[tenant] = 'worker';
    expect((await collect(tenant, 'exchange')).posture?.[0]).toMatchObject({ source: 'worker', state: 'unavailable' });
    risk.mockResolvedValueOnce(parseRisk({ configuration: mailFlow, rules: [], acceptedDomains: ['example.org'],
      forwarding: [], dkim: [], connectors: [], trace: null, shared: [] }));
    const live = await collect(tenant, 'exchange');
    expect(live.posture?.[0]).toMatchObject({ source: 'worker', id: 'spamBypass', status: 'cr' });
    expect(live.posture?.at(-1)?.id).toBe('sharedSignIn');
    expect(get).not.toHaveBeenCalled();
    cfg.EXCHANGE_CONFIG_SOURCES[tenant] = 'snapshot';
    const result = await collect(tenant, 'exchange');
    expect(result.posture?.map(f => f.id)).toEqual(['connectionIPs', 'connectionSafeList', 'sharedSignIn']);
    expect(get).toHaveBeenCalledTimes(1);
    cfg.EXCHANGE_CONFIG_SOURCES[tenant] = 'worker';
    expect(present(result, tenant, now).posture?.map(f => f.id)).toEqual(['sharedSignIn']);
  });

  it('expires old snapshot evidence even when the collector has just run', async () => {
    cfg.EXCHANGE_CONFIG_SOURCES[tenant] = 'snapshot';
    const posture = await exchangeSnapshot(graph([{ ...job, createdDateTime: at(-snapshotLifetime) }]).g, tenant, now);
    const service: ServiceSnapshot = { service: 'exchange', kpis: [], tables: [], collectedAt: at(0), posture };
    expect(present(service, tenant, now).posture?.[0].table).toBeDefined();
    expect(present(service, tenant, now + 1).posture?.[0]).toMatchObject({ state: 'delayed', status: 'in', table: undefined });
    expect(present(service, other, now).posture).toEqual([]);
  });
});
