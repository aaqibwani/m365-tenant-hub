import type { PostureFinding } from '@hub/shared';
import { z } from 'zod';

export type ExchangeSource = 'worker' | 'snapshot';
export type ExchangeSections = Record<string, unknown>;
type Row = Record<string, unknown>;
const text = z.string().trim().min(1).max(256);
const count = z.number().int().nonnegative().safe();
const flag = z.boolean();
const strings = z.array(z.string().max(512));
const domain = text.toLowerCase().transform(s => s.replace(/\.$/, '')).pipe(
  z.string().max(253).regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/)
);
const singletons = new Set(['organizationconfig', 'transportconfig', 'externalinoutlook', 'atppolicyforo365']);

export const snapshotLifetime = 24 * 3600_000;
function sourceInfo(source: ExchangeSource) {
  return { source, permissions: source === 'worker' ? ['Exchange.ManageAsApp'] : ['ConfigurationMonitoring.Read.All'] };
}

export function sourceUnavailable(source: ExchangeSource, detail: string, action: string, delayed = false): PostureFinding {
  return {
    ...sourceInfo(source), id: 'exchangeConfiguration', title: 'Exchange configuration source', refs: [],
    status: 'in', state: delayed ? 'delayed' : 'unavailable', detail, coverage: 'Not measured', action,
  };
}

interface PolicyCheck {
  id: string;
  resource: string;
  title: string;
  refs: string[];
  action: string;
  // Null marks an unknown field without discarding other signals on the same policy.
  review: (row: Row, source: ExchangeSource) => (string | null)[];
}

function switches(settings: Record<string, boolean>) {
  return (row: Row) => Object.entries(settings).flatMap<string | null>(([key, expected]) =>
    typeof row[key] !== 'boolean' ? [null] : row[key] === expected ? [] : [`${key} is ${!expected}`]);
}

function listCount(row: Row, property: string, summary: string, source: ExchangeSource) {
  return source === 'worker' ? count.safeParse(row[summary]).data : z.array(text).safeParse(row[property]).data?.length;
}

const limits = { RecipientLimitExternalPerHour: 500, RecipientLimitInternalPerHour: 1000, RecipientLimitPerDay: 1000 };

const policies: PolicyCheck[] = [
  {
    id: 'connectionIPs', resource: 'hostedconnectionfilterpolicy', title: 'Connection filter IP allow lists',
    refs: ['CISA.MS.SECURITYSUITE.8.1', 'ORCA.114', 'CIS.M365.2.1.12'],
    review(row, source) {
      const n = listCount(row, 'IPAllowList', 'IPAllowCount', source);
      return n === undefined ? [null] : n ? [`${n} allowed IP entries`] : [];
    },
    action: 'Review every connection filter exception in Defender. Verify the source and remove unnecessary IP allowances.',
  },
  {
    id: 'connectionSafeList', resource: 'hostedconnectionfilterpolicy', title: 'Connection filter safe lists',
    refs: ['CISA.MS.SECURITYSUITE.8.2', 'CIS.M365.2.1.13'], review: switches({ EnableSafeList: false }),
    action: 'Check the safe-list toggle separately from manually allowed IP addresses.',
  },
  {
    id: 'remoteForwarding', resource: 'remotedomain', title: 'Remote domains permitting automatic forwarding',
    refs: ['CISA.MS.EXO.1.1'], review: switches({ AutoForwardEnabled: false }),
    action: 'Check the default and partner domains alongside outbound spam policy. Permission here does not prove delivery.',
  },
  {
    id: 'outboundLimits', resource: 'hostedoutboundspamfilterpolicy', title: 'Outbound spam limits and notifications',
    refs: ['CIS.M365.2.1.6', 'CIS.M365.2.1.15', 'ORCA.103'],
    review(row, source) {
      const recipients = listCount(row, 'NotifyOutboundSpamRecipients', 'NotificationCount', source);
      const action = text.safeParse(row.ActionWhenThresholdReached).data;
      return [
        ...Object.entries(limits).flatMap<string | null>(([key, max]) => {
          const n = count.safeParse(row[key]).data;
          if (n === undefined) return [null];
          return !n ? [`${key} uses service defaults`] : n > max ? [`${key} exceeds ${max}`] : [];
        }),
        ...switches({ NotifyOutboundSpam: true })(row),
        ...(!action ? [null] : action !== 'BlockUser' ? ['Threshold action is not BlockUser'] : []),
        ...(recipients === undefined ? [null] : !recipients ? ['No notification recipients'] : []),
      ];
    },
    action: 'Verify organization-specific limits and monitored notification recipients. A zero setting uses service limits.',
  },
  {
    id: 'trustedSenders', resource: 'hostedcontentfilterpolicy', title: 'Inbound spam filter exceptions',
    refs: ['CIS.M365.2.1.14', 'CISA.MS.SECURITYSUITE.6.2', 'ORCA.109', 'ORCA.118.1'],
    review(row, source) {
      const senders = listCount(row, 'AllowedSenders', 'AllowedSenderCount', source);
      const domains = listCount(row, 'AllowedSenderDomains', 'AllowedDomainCount', source);
      return [
        ...(senders === undefined ? [null] : senders ? [`${senders} allowed senders`] : []),
        ...(domains === undefined ? [null] : domains ? [`${domains} allowed domains`] : []),
      ];
    },
    action: 'Verify approved exceptions and expiry. Remove obsolete broad sender and domain allowances.',
  },
  {
    id: 'spamPurge', resource: 'hostedcontentfilterpolicy', title: 'Post-delivery spam and phishing protection',
    refs: ['ORCA.120.1', 'ORCA.120.3', 'ORCA.104'],
    review(row) {
      const action = text.safeParse(row.HighConfidencePhishAction).data;
      return [
        ...switches({ PhishZapEnabled: true, SpamZapEnabled: true })(row),
        ...(!action ? [null] : action === 'Quarantine' ? [] : ['High-confidence phishing not set to quarantine']),
      ];
    },
    action: 'Review Zero-hour Auto Purge and the high-confidence phishing disposition in the affected policies.',
  },
  {
    id: 'malwareProtection', resource: 'malwarefilterpolicy', title: 'Malware filtering and post-delivery purge',
    refs: ['CIS.M365.2.1.2', 'ORCA.205', 'ORCA.120.2'], review: switches({ EnableFileFilter: true, ZapEnabled: true }),
    action: 'Check the common attachment filter, file types and malware purge settings.',
  },
  {
    id: 'impersonation', resource: 'antiphishpolicy', title: 'Spoof and impersonation protections',
    refs: ['ORCA.180', 'ORCA.221', 'CISA.MS.SECURITYSUITE.2.2'],
    review: switches({ EnableSpoofIntelligence: true, EnableMailboxIntelligence: true, EnableOrganizationDomainsProtection: true }),
    action: 'Review spoof intelligence, mailbox intelligence and protection for organization domains. Verify Defender licensing.',
  },
  {
    id: 'safeLinks', resource: 'safelinkspolicy', title: 'Safe Links protections and click-through',
    refs: ['ORCA.113', 'ORCA.156', 'ORCA.236', 'ORCA.237', 'ORCA.238'],
    review: switches({ EnableSafeLinksForEmail: true, EnableSafeLinksForOffice: true, EnableSafeLinksForTeams: true,
      AllowClickThrough: false, TrackClicks: true }),
    action: 'Confirm protection in each workload, warning-page behavior, tracking requirements and assigned users.',
  },
  {
    id: 'safeAttachments', resource: 'safeattachmentpolicy', title: 'Safe Attachments handling',
    refs: ['ORCA.124', 'CIS.M365.2.1.4'],
    review: row => !flag.parse(row.Enable) ? ['Disabled'] :
      ['Block', 'DynamicDelivery'].includes(text.parse(row.Action)) ? [] : ['Not Block or Dynamic Delivery'],
    action: 'Review policy order and assignment before choosing Block or Dynamic Delivery.',
  },
  {
    id: 'collaborationAttachments', resource: 'atppolicyforo365', title: 'Safe Attachments for collaboration',
    refs: ['CIS.M365.2.1.5', 'ORCA.158', 'CISA.MS.SECURITYSUITE.1.4'], review: switches({ EnableATPForSPOTeamsODB: true }),
    action: 'Verify Safe Attachments protection for SharePoint, OneDrive and Teams.',
  },
  {
    id: 'smtpAuth', resource: 'transportconfig', title: 'Organization SMTP AUTH default',
    refs: ['CIS.M365.6.5.4', 'CISA.MS.EXO.5.1'], review: switches({ SmtpClientAuthenticationDisabled: true }),
    action: 'Check mailbox overrides, printers and application dependencies before disabling SMTP AUTH.',
  },
  {
    id: 'directSend', resource: 'organizationconfig', title: 'Direct Send acceptance',
    refs: ['MT.1062', 'CIS.M365.6.5.5'], review: switches({ RejectDirectSend: true }),
    action: 'Identify required relays and application senders before rejecting Direct Send.',
  },
  {
    id: 'externalSender', resource: 'externalinoutlook', title: 'Native external sender identification',
    refs: ['CIS.M365.6.2.3', 'ORCA.240'], review: switches({ Enabled: true }),
    action: 'Check native Outlook labels and existing transport banners before enabling duplicate warnings.',
  },
  {
    id: 'mailboxAudit', resource: 'organizationconfig', title: 'Organization mailbox auditing',
    refs: ['CIS.M365.6.1.1', 'CISA.MS.EXO.13.1'], review: switches({ AuditDisabled: false }),
    action: 'Verify organization auditing. Per-mailbox actions and audit bypass associations are separate.',
  },
  {
    id: 'mailTips', resource: 'organizationconfig', title: 'MailTips availability',
    refs: ['MT.1039', 'CIS.M365.6.5.2'], review: switches({ MailTipsAllTipsEnabled: true }),
    action: 'Review the organization-wide MailTips switch and recipient warnings in Outlook.',
  },
  {
    id: 'modernAuth', resource: 'organizationconfig', title: 'Modern authentication for Outlook',
    refs: ['MT.1044', 'CIS.M365.6.5.1'], review: switches({ OAuth2ClientProfileEnabled: true }),
    action: 'Check modern authentication readiness for Outlook clients before changing this setting.',
  },
];

function readRows(data: ExchangeSections, key: string) {
  const rows = z.array(z.record(z.unknown())).safeParse(data[key]);
  return rows.success ? rows.data : undefined;
}

function policyResult(def: PolicyCheck, data: ExchangeSections, source: ExchangeSource): PostureFinding {
  const { id, title, refs, resource, action } = def;
  const rows = readRows(data, resource) ?? [];
  const findings: string[][] = [];
  let assessed = 0, partial = 0;
  for (const row of rows) {
    try {
      const name = singletons.has(resource) ? 'Organization' : text.safeParse(row.Name ?? row.Identity).data;
      const fields = def.review(row, source);
      const issues = fields.filter(issue => issue !== null);
      if (issues.length) findings.push([name ?? 'Unnamed policy', issues.join('; ')]);
      if (!name || fields.includes(null)) {
        if (!issues.length) continue;
        partial++;
      }
      assessed++;
    } catch { /* Missing properties are unknown, not disabled settings. */ }
  }
  const complete = assessed > 0 && !partial && assessed === rows.length && (!singletons.has(resource) || rows.length === 1);
  return {
    ...sourceInfo(source), id, title, refs, action,
    state: complete ? 'ready' : rows.length ? 'incomplete' : 'unavailable',
    status: findings.length ? 'wn' : complete ? 'ok' : 'in',
    detail: !assessed ? 'Required policy data was not returned. Check role access, licensing and source coverage.'
      : singletons.has(resource) ? findings[0]?.[1] ?? 'The observed setting matches the recommendation.'
      : `${findings.length} of ${assessed} assessed policies need review.`,
    coverage: `${assessed - partial}/${rows.length} returned configurations fully evaluated · effective assignments not checked`,
    table: findings.length && !singletons.has(resource) ? {
      title: 'Settings to review (up to 8)', columns: ['Policy', 'Review'], rows: findings.slice(0, 8),
    } : undefined,
  };
}

function bypass(data: ExchangeSections, source: ExchangeSource): PostureFinding {
  const rules = readRows(data, 'transportrule');
  const rows: string[][] = [];
  let scoped = 0, active = 0, unknown = 0;
  for (const rule of rules ?? []) {
    try {
      const scl = z.union([z.number().int(), z.string().regex(/^-?\d+$/).transform(Number)]).nullable().parse(rule.SetSCL);
      if (scl !== -1) continue;
      const mode = rule.Enabled === false ? 'Disabled' : rule.Enabled === true && rule.Mode === 'Enforce' ? 'Enforced'
        : rule.Mode === 'Audit' || rule.Mode === 'AuditAndNotify' ? 'Audit' : 'Unknown';
      const parsed = strings.nullable().safeParse(rule.SenderDomainIs);
      const domains = parsed.success ? (parsed.data ?? []).map(d => d.trim()).filter(Boolean) : [];
      const name = text.safeParse(rule.Name).data;
      if (!parsed.success || mode === 'Unknown' || !name) unknown++;
      if (domains.length) scoped++;
      if (mode === 'Enforced') active++;
      rows.push([name ?? 'Unnamed rule', mode, !parsed.success ? 'Unknown' : domains.slice(0, 5).join(', ') || 'No SenderDomainIs']);
    } catch { unknown++; }
  }
  const complete = !!rules && !unknown;
  return {
    ...sourceInfo(source), id: 'spamBypass', title: 'Transport rules bypassing spam filtering',
    refs: ['MT.1043', 'CIS.M365.6.2.2'], state: complete ? 'ready' : 'incomplete',
    status: active ? 'cr' : rows.length ? 'wn' : complete ? 'ok' : 'in',
    detail: !rules ? 'Transport rule inventory unavailable.' :
      `${rows.length} rules set SCL −1, ${scoped} specify sender domains and ${active} are enforced.`,
    coverage: `${rules?.length ?? 0} rules returned · ${unknown} incomplete · audit and disabled rules remain visible`,
    action: 'Review the rule conditions, domains and exceptions. Remove unnecessary bypasses, starting with enforced rules.',
    table: rows.length ? { title: 'SCL −1 rules (up to 8)', columns: ['Rule', 'Mode', 'Sender domains (up to 5)'], rows: rows.slice(0, 8) } : undefined,
  };
}

function forwarding(data: ExchangeSections, source: ExchangeSource): PostureFinding {
  const rules = readRows(data, 'transportrule');
  const policies = readRows(data, 'hostedoutboundspamfilterpolicy') ?? [];
  const domains = readRows(data, 'accepteddomain') ?? [];
  const accepted = new Set<string>();
  const rows: string[][] = [];
  let unknown = 0, external = 0, permissive = 0;
  for (const d of domains) {
    const value = domain.safeParse(d.Identity).data;
    if (value) accepted.add(value);
    else unknown++;
  }
  const domainsComplete = !!accepted.size && !unknown;
  for (const rule of rules ?? []) {
    if (rule.Enabled === false || rule.Mode === 'Audit' || rule.Mode === 'AuditAndNotify') continue;
    if (rule.Enabled !== true || rule.Mode !== 'Enforce') { unknown++; continue; }
    const targets = strings.nullable().safeParse(source === 'worker' ? rule.RedirectDomains : rule.RedirectMessageTo);
    if (!targets.success) { unknown++; continue; }
    const name = text.safeParse(rule.Name).data ?? 'Unnamed rule';
    for (const target of targets.data ?? []) {
      const raw = source === 'worker' ? target : /^[^@\s]+@([^@\s]+)$/.exec(target.trim())?.[1];
      const destination = domain.safeParse(raw).data;
      if (!destination || !domainsComplete) {
        rows.push([name, 'Unresolved redirect target']);
        unknown++;
      } else if (!accepted.has(destination)) {
        rows.push([name, `Redirect to ${destination}`]);
        external++;
      }
    }
  }
  const hasDefault = policies.some(p => p.IsDefault === true);
  for (const p of policies) {
    if (p.AutoForwardingMode === 'Off') continue;
    if (p.AutoForwardingMode !== 'On' && p.AutoForwardingMode !== 'Automatic') { unknown++; continue; }
    permissive++;
    rows.push([text.safeParse(p.Name ?? p.Identity).data ?? 'Outbound policy', `Automatic forwarding: ${p.AutoForwardingMode}`]);
  }
  const complete = !!rules && !!accepted.size && hasDefault && !unknown;
  return {
    ...sourceInfo(source), id: 'forwardingPolicy', title: 'External redirects and outbound forwarding policy',
    refs: ['CIS.M365.6.2.1', 'ORCA.103'], state: complete ? 'ready' : 'incomplete',
    status: external ? 'cr' : permissive || rows.length ? 'wn' : complete ? 'ok' : 'in',
    detail: `${external} external redirect targets; ${permissive} outbound policies not explicitly Off. ` +
      `${hasDefault ? 'Default policy present.' : 'Default policy not confirmed.'}`,
    coverage: `${rules?.length ?? 'Unknown'} transport rules · ${accepted.size} accepted domains · ${policies.length} outbound policies · ${unknown} unresolved`,
    action: 'Verify unresolved targets, accepted domains and default policy. Exclude audit and disabled rules from active exposure. Automatic does not prove forwarding occurred.',
    table: rows.length ? { title: 'Forwarding review (up to 8)', columns: ['Rule or policy', 'Reason'], rows: rows.slice(0, 8) } : undefined,
  };
}

export function exchangeFindings(data: ExchangeSections, source: ExchangeSource, observedAt: string): PostureFinding[] {
  const selected = (key: string) => source === 'worker' || Object.hasOwn(data, key);
  const results: PostureFinding[] = [];
  if (selected('transportrule')) results.push(bypass(data, source));
  if (selected('transportrule') || selected('hostedoutboundspamfilterpolicy')) results.push(forwarding(data, source));
  for (const policy of policies) {
    if (selected(policy.resource)) results.push(policyResult(policy, data, source));
  }
  return results.map(f => ({ ...f, observedAt }));
}
