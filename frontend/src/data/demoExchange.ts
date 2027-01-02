import type { ExchangeConfiguration, ExchangeSection, PostureFinding } from '@hub/shared';

const PERMISSIONS = ['Exchange.ManageAsApp', 'View-Only Configuration (Exchange role)'];

const available = (source: ExchangeSection['source'], rows: string[][]): ExchangeSection =>
  ({ source, status: 'available', total: rows.length, incomplete: false, rows });

const sections: ExchangeSection[] = [
  available('acceptedDomains', [
    ['contoso.com', 'Authoritative', 'Yes', 'No'],
    ['contoso.onmicrosoft.com', 'Authoritative', 'No', 'No'],
    ['contoso.mail.onmicrosoft.com', 'Authoritative', 'No', 'No'],
    ['eu.contoso.com', 'Internal relay', 'No', 'Yes'],
  ]),
  available('inboundConnectors', [
    ['Hybrid from datacenter', 'Enabled', 'On-premises', '*', '203.0.113.10, 203.0.113.11', 'mail.contoso.com', 'IP address and Certificate', 'Yes', 'No'],
    ['Payroll application relay', 'Enabled', 'On-premises', '*', 'None', 'None', 'None', 'No', 'Yes'],
    ['Fabrikam partner mail', 'Enabled', 'Partner', 'fabrikam.com', 'None', 'mail.fabrikam.com', 'Certificate', 'Yes', 'No'],
    ['Old scanner relay', 'Disabled', 'On-premises', '*', '198.51.100.24', 'None', 'IP address', 'No', 'No'],
  ]),
  available('outboundConnectors', [
    ['Hybrid to datacenter', 'Enabled', 'On-premises', 'eu.contoso.com', 'Smart hosts: mail.contoso.com', 'Trusted certificate and name', 'No'],
    ['Fabrikam encrypted mail', 'Enabled', 'Partner', 'fabrikam.com', 'MX record', 'Trusted certificate', 'No'],
  ]),
  available('transportRules', [
    ['External sender banner', '0', 'Enabled', 'Enforced', '1', 'Not set'],
    ['Block executable attachments', '1', 'Enabled', 'Enforced', '1', 'Not set'],
    ['Allow newsletter provider', '2', 'Enabled', 'Enforced', '1', '-1'],
    ['Encrypt payroll mail', '3', 'Enabled', 'Test', '2', 'Not set'],
  ]),
  available('remoteDomains', [
    ['Default', '*', 'Allowed', 'Allowed', 'External'],
    ['Fabrikam', 'fabrikam.com', 'Blocked', 'Allowed', 'External'],
  ]),
  { source: 'organization', status: 'denied', total: 0, incomplete: false, rows: [] },
];

// The same results that the server checks give for the rows above.
const findings: PostureFinding[] = [
  {
    id: 'exoInboundConnectors', title: 'Inbound connector trust', refs: [], permissions: PERMISSIONS, status: 'cr', state: 'ready',
    detail: '1 connector to review, 1 critical.',
    coverage: '4 connectors read. 1 disabled and not assessed, because a disabled connector handles no mail.',
    action: 'Confirm the owner and purpose of each connector. Restrict it to known IP addresses or a certificate, and treat mail as internal only when it is required. Remove connectors that are no longer used.',
    table: {
      title: 'Affected items', columns: ['Name', 'Result', 'Reason'],
      rows: [['Payroll application relay', 'Critical', 'Mail is treated as internal without an IP address or certificate restriction.']],
    },
  },
  {
    id: 'exoSpamBypass', title: 'Transport rules that skip spam filtering', refs: ['MT.1043', 'CIS.M365.6.2.2'], permissions: PERMISSIONS, status: 'wn', state: 'ready',
    detail: '1 rule to review, 0 critical.',
    coverage: '4 rules read. Only rules that are enabled, enforced and within their dates count. Other ways to skip filtering, such as allow lists, are not read.',
    action: 'Remove the spam confidence level of -1, or limit the rule to senders that are verified by IP address or authentication result. A sender domain alone can be forged.',
    table: {
      title: 'Affected items', columns: ['Name', 'Result', 'Reason'],
      rows: [['Allow newsletter provider', 'Warning', 'Skips spam filtering for mail that matches 1 condition.']],
    },
  },
  {
    id: 'exoRemoteForwarding', title: 'Automatic forwarding to remote domains', refs: ['CISA.MS.EXO.1.1'], permissions: PERMISSIONS, status: 'in', state: 'ready',
    detail: '1 remote domain allows automatic forwarding. Exchange allows it by default, and the outbound spam policy can still block it. This check does not read that policy.',
    coverage: '2 remote domains read.',
    action: 'Turn off automatic forwarding for remote domains that do not need it, and review the outbound spam policy in Defender.',
    table: { title: 'Remote domains that allow forwarding', columns: ['Name', 'Domain'], rows: [['Default', '*']] },
  },
];

export const demoConfiguration = (collectedAt: string): ExchangeConfiguration =>
  ({ pending: false, stale: false, collectedAt, sections, findings });
