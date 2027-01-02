import { EXCHANGE_MAX_ROWS, EXCHANGE_SOURCES, type ExchangeSection, type ExchangeSource, type ExchangeStatus, type PostureFinding } from '@hub/shared';
import { z } from 'zod';
import { exchangeChecks } from './checks';
import { ExchangeError, exchangeFor, type Exchange, type ExchangeCmdlet } from './client';

/** What one collection stores. Findings use every row that was read, not only the stored ones. */
export interface StoredConfiguration {
  collectedAt: string;
  sections: ExchangeSection[];
  findings: PostureFinding[];
}

/** One source with its typed rows, before the storage limit. */
export type SourceResult<T> =
  | { status: 'available'; rows: T[]; incomplete: boolean }
  | { status: Exclude<ExchangeStatus, 'available'> };

// A slow source must not hold up the scheduler. Sources run side by side, so it only costs its own section.
const TIME_LIMIT_MS = 120_000;
// The default result size of these commands. A full last page without a link can mean that rows are missing.
const RESULT_LIMIT = 1000;

// In every row below, undefined means missing or not recognised, and null means that Exchange reported no value.
const text = z.string().transform((v) => v.trim() || null).nullable().optional().catch(undefined);
const flag = z.union([z.boolean(), z.enum(['True', 'False', 'true', 'false']).transform((v) => v.toLowerCase() === 'true')]).optional().catch(undefined);
const texts = z.array(z.string()).nullable().transform((v) => (v ?? []).map((s) => s.trim()).filter(Boolean)).optional().catch(undefined);
const choice = <T extends string>(...values: [T, ...T[]]) => z.enum(values).nullable().optional().catch(undefined);
const whole = z.union([z.number().int(), z.string().regex(/^-?\d{1,9}$/).transform(Number)]).nullable().optional().catch(undefined);

const HOUR_MS = 3_600_000;
/** The period in which a date can fall. Without a time zone it can be up to 14 hours earlier or 12 hours later than in UTC. */
const date = z.string().transform((v) => {
  if (!v.trim()) return null;
  // A very old year is the default of an unset date, not a real one.
  const [, local, zone] = /^((?:19|[2-9]\d)\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?)(Z|[+-]\d\d:\d\d)?$/.exec(v.trim()) ?? [];
  const at = Date.parse(`${local}${zone ?? 'Z'}`);
  // JavaScript moves an impossible date, such as 31 February, to the next month.
  if (Number.isNaN(at) || new Date(`${local}Z`).toISOString().slice(0, 19) !== local.slice(0, 19)) return undefined;
  return zone ? { earliest: at, latest: at } : { earliest: at - 14 * HOUR_MS, latest: at + 12 * HOUR_MS };
}).nullable().optional().catch(undefined);

/** Exchange writes a domain as smtp:contoso.com;1. Several domains in one text are not split, because the format is not documented. */
function senderDomains(values: string[] | undefined): string[] | undefined {
  const domains = values?.map((v) => v.replace(/^smtp:/i, '').replace(/;\d+$/, '').trim());
  return domains?.every((d) => /^[^\s,;:]+$/.test(d)) ? domains : undefined;
}

/** The number of conditions. Entries without content are unreadable, which is not the same as no conditions. */
function conditions(values: unknown[] | null): number | undefined {
  if (!values?.length) return 0;
  const filled = (v: unknown) => (typeof v === 'string' ? v.trim() !== '' : typeof v === 'object' && v !== null);
  return values.filter((v) => filled(v) && (typeof v === 'string' || Object.values(v as object).some((x) => typeof x === 'number' || typeof x === 'boolean' || filled(x)))).length || undefined;
}

const acceptedDomain = z.object({
  DomainName: text, DomainType: choice('Authoritative', 'InternalRelay', 'ExternalRelay'), Default: flag, MatchSubDomains: flag,
});
const inboundConnector = z.object({
  Name: text, Enabled: flag, ConnectorType: choice('Partner', 'OnPremises'),
  SenderDomains: texts.transform(senderDomains),
  SenderIPAddresses: texts, TlsSenderCertificateName: text,
  RestrictDomainsToIPAddresses: flag, RestrictDomainsToCertificate: flag, RequireTls: flag, TreatMessagesAsInternal: flag,
});
const outboundConnector = z.object({
  Name: text, Enabled: flag, ConnectorType: choice('Partner', 'OnPremises'), RecipientDomains: texts,
  UseMXRecord: flag, SmartHosts: texts, TlsSettings: choice('EncryptionOnly', 'CertificateValidation', 'DomainValidation'),
  IsTransportRuleScoped: flag,
});
const transportRule = z.object({
  Name: text, Priority: whole, State: choice('Enabled', 'Disabled'), Mode: choice('Enforce', 'Audit', 'AuditAndNotify'), SetSCL: whole,
  Conditions: z.array(z.unknown()).nullable().transform(conditions).optional().catch(undefined), ActivationDate: date, ExpiryDate: date,
});
const remoteDomain = z.object({
  Name: text, DomainName: text, AutoForwardEnabled: flag, AutoReplyEnabled: flag,
  AllowedOOFType: choice('External', 'ExternalLegacy', 'InternalLegacy', 'None'),
});
const organization = z.object({
  DisplayName: text, OAuth2ClientProfileEnabled: flag, AuditDisabled: flag, CustomerLockBoxEnabled: flag, RejectDirectSend: flag,
  ActivityBasedAuthenticationTimeoutEnabled: flag, MailTipsExternalRecipientsTipsEnabled: flag,
});

export type InboundConnector = z.output<typeof inboundConnector>;
export type TransportRule = z.output<typeof transportRule>;
export type RemoteDomain = z.output<typeof remoteDomain>;

const UNKNOWN = 'Unknown';
const MAX_CELL = 300;
const MAX_LISTED = 20;
const clip = (v: string) => (v.length > MAX_CELL ? `${v.slice(0, MAX_CELL - 1)}…` : v);
const show = (v: string | number | null | undefined, none = 'None') => (v === undefined ? UNKNOWN : v === null ? none : clip(String(v)));
const yes = (v: boolean | undefined, on = 'Yes', off = 'No') => (v === undefined ? UNKNOWN : v ? on : off);
const list = (v: string[] | undefined, none = 'None') => {
  if (!v) return UNKNOWN;
  const more = v.length - MAX_LISTED;
  return v.length ? `${v.slice(0, MAX_LISTED).map(clip).join(', ')}${more > 0 ? ` and ${more} more` : ''}` : none;
};
const named = (v: string | null | undefined, labels: Record<string, string>, none = 'None') =>
  (v ? labels[v] : show(v, none));

const CONNECTOR_TYPE = { Partner: 'Partner', OnPremises: 'On-premises' };
const DOMAIN_TYPE = { Authoritative: 'Authoritative', InternalRelay: 'Internal relay', ExternalRelay: 'External relay' };
const TLS = { EncryptionOnly: 'Encryption only', CertificateValidation: 'Trusted certificate', DomainValidation: 'Trusted certificate and name' };
const MODE = { Enforce: 'Enforced', Audit: 'Test', AuditAndNotify: 'Test with notifications' };
const OOF = { External: 'External', ExternalLegacy: 'External and legacy', InternalLegacy: 'Internal and legacy', None: 'None' };

/** False when one value is false, otherwise unknown when one is unknown. */
const every = (...values: (boolean | undefined)[]) => (values.includes(false) ? false : values.includes(undefined) ? undefined : true);

/**
 * What limits who can use an inbound connector. The two restriction settings apply to partner connectors
 * only. An on-premises connector is matched by its IP addresses or certificate name instead. Microsoft does
 * not say whether the name still limits it when TLS is not required, so that is unknown. If the type is
 * unknown, both readings must agree.
 */
export function restrictedBy(c: InboundConnector): { ip: boolean | undefined; certificate: boolean | undefined } {
  const addresses = c.SenderIPAddresses && c.SenderIPAddresses.length > 0;
  const hasName = c.TlsSenderCertificateName === undefined ? undefined : c.TlsSenderCertificateName !== null;
  const partner = { ip: c.RestrictDomainsToIPAddresses, certificate: every(c.RestrictDomainsToCertificate, hasName, c.RequireTls) };
  if (c.ConnectorType === 'Partner') return partner;
  const named = hasName && c.RequireTls !== true ? undefined : hasName;
  if (c.ConnectorType === 'OnPremises') return { ip: addresses, certificate: named };
  return {
    ip: partner.ip === addresses ? addresses : undefined,
    certificate: partner.certificate === named ? named : undefined,
  };
}

/** Why an enabled rule has no effect at this time. 'unknown': a date could not be read, so the rule can be in effect. */
export function ruleTiming(r: TransportRule, now: number): 'expired' | 'pending' | 'unknown' | undefined {
  if (r.ExpiryDate && r.ExpiryDate.latest <= now) return 'expired';
  if (r.ActivationDate && r.ActivationDate.earliest > now) return 'pending';
  return r.ExpiryDate === undefined || r.ActivationDate === undefined ? 'unknown' : undefined;
}

function ruleState(r: TransportRule, now: number) {
  const timing = ruleTiming(r, now);
  if (r.State !== 'Disabled' && timing === 'expired') return 'Expired';
  if (r.State !== 'Disabled' && timing === 'pending') return 'Not active yet';
  return r.State === 'Enabled' && timing === 'unknown' ? 'Enabled, dates unknown' : show(r.State);
}

function restriction(c: InboundConnector) {
  const { ip, certificate } = restrictedBy(c);
  const known = [ip && 'IP address', certificate && 'Certificate'].filter(Boolean).join(' and ');
  return known || (ip === undefined || certificate === undefined ? UNKNOWN : 'None');
}

const SOURCES = {
  acceptedDomains: {
    cmdlet: 'Get-AcceptedDomain', row: acceptedDomain,
    cells: (d: z.output<typeof acceptedDomain>) => [show(d.DomainName), named(d.DomainType, DOMAIN_TYPE), yes(d.Default), yes(d.MatchSubDomains)],
  },
  inboundConnectors: {
    cmdlet: 'Get-InboundConnector', row: inboundConnector,
    cells: (c: InboundConnector) => [
      show(c.Name), yes(c.Enabled, 'Enabled', 'Disabled'), named(c.ConnectorType, CONNECTOR_TYPE), list(c.SenderDomains), list(c.SenderIPAddresses),
      show(c.TlsSenderCertificateName), restriction(c), yes(c.RequireTls), yes(c.TreatMessagesAsInternal),
    ],
  },
  outboundConnectors: {
    cmdlet: 'Get-OutboundConnector', row: outboundConnector,
    cells: (c: z.output<typeof outboundConnector>) => [
      show(c.Name), yes(c.Enabled, 'Enabled', 'Disabled'), named(c.ConnectorType, CONNECTOR_TYPE), list(c.RecipientDomains),
      c.UseMXRecord === undefined ? UNKNOWN : c.UseMXRecord ? 'MX record' : `Smart hosts: ${list(c.SmartHosts)}`,
      named(c.TlsSettings, TLS, 'Not enforced'), yes(c.IsTransportRuleScoped),
    ],
  },
  transportRules: {
    cmdlet: 'Get-TransportRule', row: transportRule,
    cells: (r: TransportRule, now: number) => [
      show(r.Name), show(r.Priority), ruleState(r, now), named(r.Mode, MODE),
      show(r.Conditions === 0 ? null : r.Conditions), show(r.SetSCL, 'Not set'),
    ],
  },
  remoteDomains: {
    cmdlet: 'Get-RemoteDomain', row: remoteDomain,
    cells: (d: RemoteDomain) => [
      show(d.Name), show(d.DomainName), yes(d.AutoForwardEnabled, 'Allowed', 'Blocked'), yes(d.AutoReplyEnabled, 'Allowed', 'Blocked'), named(d.AllowedOOFType, OOF),
    ],
  },
  organization: { cmdlet: 'Get-OrganizationConfig', row: organization, cells: () => [] },
} as const satisfies Record<ExchangeSource, { cmdlet: ExchangeCmdlet; row: z.ZodTypeAny; cells: (row: never, now: number) => string[] }>;

/** The organization is one record, shown as one row per setting. */
const settings = (o: z.output<typeof organization>) => [
  ['Organization', show(o.DisplayName)],
  ['Modern authentication', yes(o.OAuth2ClientProfileEnabled, 'On', 'Off')],
  ['Mailbox auditing by default', yes(o.AuditDisabled, 'Off', 'On')],
  ['Customer Lockbox', yes(o.CustomerLockBoxEnabled, 'On', 'Off')],
  ['Reject Direct Send', yes(o.RejectDirectSend, 'On', 'Off')],
  ['Idle sign-out in Outlook on the web', yes(o.ActivityBasedAuthenticationTimeoutEnabled, 'On', 'Off')],
  ['MailTips for external recipients', yes(o.MailTipsExternalRecipientsTipsEnabled, 'On', 'Off')],
];

type Row<S extends ExchangeSource> = z.output<(typeof SOURCES)[S]['row']>;
export type Results = { [S in ExchangeSource]: SourceResult<Row<S>> };

const KEYS = Object.keys(EXCHANGE_SOURCES) as ExchangeSource[];

/** Settles with the work, or fails when the time is up even if the work never ends. */
function within<T>(stop: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const end = () => reject(new ExchangeError('Exchange collection timed out'));
    if (stop.aborted) end();
    else stop.addEventListener('abort', end, { once: true });
    work.then(resolve, reject).finally(() => stop.removeEventListener('abort', end));
  });
}

function parseRows<S extends ExchangeSource>(source: S, { rows: raw, warned }: Awaited<ReturnType<Exchange['run']>>): SourceResult<Row<S>> {
  // A tenant always has exactly one organization record.
  if (source === 'organization' && raw.length !== 1) return { status: 'failed' };
  return {
    status: 'available',
    rows: raw.map((row) => SOURCES[source].row.parse(row) as Row<S>),
    incomplete: warned || (raw.length > 0 && raw.length % RESULT_LIMIT === 0),
  };
}

function section(source: ExchangeSource, result: Results[ExchangeSource], now: number): ExchangeSection {
  if (result.status !== 'available') return { source, status: result.status, total: 0, incomplete: false, rows: [] };
  const rows = source === 'organization'
    ? result.rows.flatMap((row) => settings(row as Row<'organization'>))
    : result.rows.slice(0, EXCHANGE_MAX_ROWS).map((row) => (SOURCES[source].cells as (row: unknown, now: number) => string[])(row, now));
  return { source, status: 'available', total: source === 'organization' ? rows.length : result.rows.length, incomplete: result.incomplete, rows };
}

/** Never throws: each source reports its own failure. Logs hold the source and status, never values. */
export async function collectExchangeConfiguration(tid: string, limitMs = TIME_LIMIT_MS): Promise<StoredConfiguration> {
  const now = Date.now();
  const stop = AbortSignal.timeout(limitMs);
  const all = (status: Exclude<ExchangeStatus, 'available'>) => Object.fromEntries(KEYS.map((key) => [key, { status }])) as unknown as Results;
  const failure = (what: string, error: unknown) => {
    const known = error instanceof ExchangeError ? error : undefined;
    console.error(`exchange configuration ${what} failed for ${tid}:`, known?.message ?? 'Unexpected error');
    return known?.status === 401 || known?.status === 403 ? 'denied' as const : 'failed' as const;
  };

  let results: Results;
  try {
    const exchange = exchangeFor(tid, undefined, stop);
    // For display only. Without the role every call would be refused, so none is made.
    if (await within(stop, exchange.hasAppRole())) {
      results = Object.fromEntries(await Promise.all(KEYS.map(async (key) => {
        try {
          return [key, parseRows(key, await within(stop, exchange.run(SOURCES[key].cmdlet)))];
        } catch (e) {
          return [key, { status: failure(key, e) }];
        }
      }))) as Results;
    } else {
      results = all('notConfigured');
    }
  } catch (e) {
    // No usable token. That does not prove that the role is missing, or that Exchange refused access.
    failure('access check', e);
    results = all('failed');
  }
  return { collectedAt: new Date(now).toISOString(), sections: KEYS.map((key) => section(key, results[key], now)), findings: exchangeChecks(results, now) };
}
