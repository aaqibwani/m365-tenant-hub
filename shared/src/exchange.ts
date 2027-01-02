import { findingsCoverage, type PostureFinding, type ServiceSnapshot, type Status } from './index';

/** The Exchange configuration sections, in page order. The first column names the item. */
export const EXCHANGE_SOURCES = {
  acceptedDomains: { title: 'Accepted domains', columns: ['Domain', 'Type', 'Default', 'Includes subdomains'] },
  inboundConnectors: {
    title: 'Inbound connectors',
    columns: ['Connector', 'State', 'Type', 'Sender domains', 'Sender IP addresses', 'Certificate name', 'Restricted by', 'TLS required', 'Treated as internal'],
  },
  outboundConnectors: {
    title: 'Outbound connectors',
    columns: ['Connector', 'State', 'Type', 'Recipient domains', 'Route', 'TLS', 'Only used by rules'],
  },
  transportRules: { title: 'Transport rules', columns: ['Rule', 'Priority', 'State', 'Mode', 'Conditions', 'Spam confidence level'] },
  remoteDomains: { title: 'Remote domains', columns: ['Name', 'Domain', 'Automatic forwarding', 'Automatic replies', 'Out-of-office messages'] },
  organization: { title: 'Organization settings', columns: ['Setting', 'Value'] },
} as const satisfies Record<string, { title: string; columns: readonly string[] }>;

export type ExchangeSource = keyof typeof EXCHANGE_SOURCES;

export const isExchangeSource = (value: unknown): value is ExchangeSource =>
  typeof value === 'string' && Object.hasOwn(EXCHANGE_SOURCES, value);

/** Rows stored and shown per section. */
export const EXCHANGE_MAX_ROWS = 500;

export const EXCHANGE_STATUS = {
  notConfigured: 'Not configured',
  denied: 'Access denied',
  available: 'Available',
  failed: 'Collection failed',
} as const;

export type ExchangeStatus = keyof typeof EXCHANGE_STATUS;

export interface ExchangeSection {
  source: ExchangeSource;
  status: ExchangeStatus;
  /** Rows that Exchange returned. Can be higher than the number of stored rows. */
  total: number;
  /** Exchange returned a warning, or a full page without a link to more, so rows can be missing. */
  incomplete: boolean;
  rows: string[][];
}

export interface ExchangeConfiguration {
  /** A collection is running. */
  pending: boolean;
  /** Missing until the first collection finishes. */
  collectedAt?: string;
  /** Collection has stopped or is behind schedule. */
  stale: boolean;
  /** Empty until the first collection finishes. */
  sections: ExchangeSection[];
  findings: PostureFinding[];
}

/** Whether the configuration was read in full, or is not set up. A refresh in progress keeps the last result. */
const configurationSettled = (config: ExchangeConfiguration | undefined) =>
  !!config?.sections.length && !config.stale
  && config.sections.every((s) => s.status === 'notConfigured' || (s.status === 'available' && !s.incomplete))
  && config.findings.every((f) => f.state === 'ready');

/** The status of the Exchange page: never better than its findings, and only healthy when the configuration is known. */
export function exchangePageStatus(service: Status, config: ExchangeConfiguration | undefined, failed: boolean): Status {
  const urgent = (['cr', 'wn'] as const).find((level) => service === level || config?.findings.some((f) => f.status === level));
  return urgent ?? (service === 'ok' && (failed || !configurationSettled(config)) ? 'in' : service);
}

export const needsAttention = (findings: PostureFinding[]) => findings.filter((f) => f.status === 'cr' || f.status === 'wn').length;

/** The results for the Configuration checks page. The affected items are configuration, so they stay on the Exchange page. */
export const exchangeCheckRows = (config: ExchangeConfiguration | undefined): PostureFinding[] =>
  (config?.findings ?? []).map(({ table: _, ...result }) => result);

/** Why Exchange configuration checks are missing from the Configuration checks page. Not configured is a choice, not a problem. */
export function missingExchangeChecks(config: ExchangeConfiguration | undefined, failed: boolean): 'failed' | 'pending' | 'notCollected' | 'notConfigured' | undefined {
  if (failed) return 'failed';
  if (!config) return undefined;
  if (!config.sections.length) return config.pending ? 'pending' : 'notCollected';
  return config.sections.some((s) => s.status === 'notConfigured') ? 'notConfigured' : undefined;
}

/**
 * What an empty list of findings on Overview means. Exchange configuration checks are not listed there, so
 * `checks` says that one of them needs attention. The other values are those of findingsCoverage.
 */
export function overviewCoverage(
  services: ServiceSnapshot[], config: ExchangeConfiguration | undefined, failed: boolean,
): ReturnType<typeof findingsCoverage> | 'checks' {
  const coverage = findingsCoverage(services);
  if (coverage === 'unknown') return coverage;
  if (config && needsAttention(config.findings)) return 'checks';
  const calibrating = services.some((s) => s.kpis.some((k) => k.calibrating));
  return calibrating || exchangePageStatus('ok', config, failed) !== 'ok' ? 'partial' : coverage;
}

export const EXCHANGE_TABS = {
  overview: 'Overview',
  configuration: 'Configuration',
  security: 'Security findings',
} as const;

export type ExchangeTab = keyof typeof EXCHANGE_TABS;

/** The tab a URL stands for. KPI links and open lists belong to Overview, and unknown values fall back to it. */
export function exchangeTab(search: string, hash = ''): ExchangeTab {
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  if (hash.startsWith('#kpi-') || params.has('panel') || tab === null || !Object.hasOwn(EXCHANGE_TABS, tab)) return 'overview';
  return tab as ExchangeTab;
}

/** The query string of a tab. Overview has no parameter, and an open list does not follow to another tab. */
export function exchangeTabSearch(search: string, tab: ExchangeTab): string {
  const params = new URLSearchParams(search);
  for (const name of ['tab', 'panel', 'item']) params.delete(name);
  if (tab !== 'overview') params.set('tab', tab);
  return params.toString();
}
