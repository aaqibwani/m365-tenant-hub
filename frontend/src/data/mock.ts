import type {
  AuditHours,
  AuditLogEntry,
  AuditLogsPayload,
  CorrelatedInsight,
  DeliveryInput,
  DeliveryResult,
  OverviewPayload,
  ServiceChart,
  ServiceKey,
  ServiceSnapshot,
} from '@hub/shared';
import type { DashboardClient } from './client';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const isoAgo = (ms: number) => new Date(Date.now() - ms).toISOString();
const isoAhead = (ms: number) => new Date(Date.now() + ms).toISOString();
const dateAgo = (days: number) => isoAgo(days * DAY).slice(0, 10);
const shortDateAgo = (days: number) =>
  new Date(Date.now() - days * DAY).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function buildDefenderDemoCharts(): ServiceChart[] {
  // Deterministic 30-day daily series whose sums match the Defender KPI totals:
  // SPAM 1842, HSPM 416, PHISH 129, HPHISH 37, MALWARE 12, SPOOF 64, QUARANTINED 518.
  const spam = [55, 63, 69, 60, 65, 39, 35, 62, 67, 73, 64, 59, 42, 37, 66, 71, 69, 62, 65, 41, 36, 64, 75, 79, 70, 66, 43, 40, 112, 129];
  const hspm = [11, 13, 15, 12, 14, 7, 6, 13, 14, 16, 13, 12, 8, 7, 14, 16, 15, 13, 14, 8, 7, 14, 17, 19, 16, 15, 9, 8, 31, 39];
  const phish = [3, 4, 3, 4, 3, 2, 1, 4, 3, 5, 4, 3, 2, 1, 4, 5, 4, 3, 4, 2, 1, 4, 5, 6, 4, 5, 2, 3, 14, 21];
  const hphish = [1, 1, 0, 1, 1, 0, 0, 1, 1, 2, 1, 1, 0, 0, 1, 1, 1, 1, 1, 0, 0, 1, 2, 2, 1, 1, 0, 1, 6, 9];
  const malware = [0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 1, 2];
  const spoof = [1, 2, 2, 1, 2, 1, 1, 2, 2, 3, 2, 1, 1, 0, 2, 2, 3, 2, 2, 1, 1, 2, 3, 3, 2, 2, 1, 2, 6, 9];
  const quarantined = [13, 16, 17, 14, 17, 8, 7, 16, 17, 21, 16, 14, 9, 8, 17, 19, 18, 15, 17, 9, 8, 17, 21, 24, 19, 18, 10, 11, 44, 57];

  return [
    {
      id: 'defender-email-threats-30d',
      kind: 'timeseries',
      variant: 'line',
      title: 'Email threats detected (last 30 days)',
      subtitle: 'Daily breakdown from Defender EmailEvents · Finance phishing spike in last 48h',
      unit: 'emails',
      series: [
        { key: 'spam', label: 'Spam', tone: 'muted' },
        { key: 'hspm', label: 'High-conf. spam', tone: 'info' },
        { key: 'phish', label: 'Phish', tone: 'warning' },
        { key: 'hphish', label: 'High-conf. phish', tone: 'danger' },
        { key: 'malware', label: 'Malware', tone: 'purple' },
        { key: 'spoof', label: 'Spoof', tone: 'teal' },
      ],
      points: spam.map((_, i) => ({
        label: shortDateAgo(29 - i),
        values: {
          spam: spam[i],
          hspm: hspm[i],
          phish: phish[i],
          hphish: hphish[i],
          malware: malware[i],
          spoof: spoof[i],
        },
      })),
    },
    {
      id: 'defender-severity-breakdown',
      kind: 'bars',
      orientation: 'horizontal',
      title: 'Open incidents & alerts by severity',
      subtitle: '3 active incidents · 4 Defender for Office 365 alerts',
      unit: 'items',
      items: [
        { label: 'High severity', value: 2, tone: 'danger', detail: '1 incident · 1 MDO alert' },
        { label: 'Medium severity', value: 5, tone: 'warning', detail: '2 incidents · 3 MDO alerts' },
        { label: 'Low severity', value: 0, tone: 'info', detail: '0 open' },
      ],
    },
    {
      id: 'defender-quarantined-30d',
      kind: 'timeseries',
      variant: 'area',
      title: 'Quarantined emails (last 30 days)',
      subtitle: 'Daily messages held in quarantine',
      unit: 'emails',
      series: [{ key: 'quarantined', label: 'Quarantined', tone: 'warning' }],
      points: quarantined.map((q, i) => ({
        label: shortDateAgo(29 - i),
        values: { quarantined: q },
      })),
    },
  ];
}

function buildEntraSignInTrend(): ServiceChart {
  const now = Date.now();
  const rates = [3.1, 2.8, 3.4, 2.6, 2.9, 3.5, 4.1, 3.8, 4.4, 5.2, 6.8, 9.4, 12.6, 11.2, 8.7, 6.1, 4.8, 4.2, 3.9, 4.6, 5.4, 4.9, 4.3, 3.7];
  return {
    id: 'entra-signin-failure-trend',
    kind: 'timeseries',
    variant: 'line',
    compact: true,
    title: 'Interactive sign-in failure rate (24h)',
    subtitle: 'Hourly failure % vs. 28d avg · CA policy block spike',
    unit: '%',
    referenceLine: { value: 3.4, label: '28d avg (3.4%)' },
    series: [{ key: 'rate', label: 'Failure rate', tone: 'danger' }],
    points: rates.map((rate, i) => {
      const d = new Date(now - (23 - i) * HOUR);
      return {
        label: `${String(d.getUTCHours()).padStart(2, '0')}:00`,
        values: { rate },
      };
    }),
  };
}

function buildDemoSnapshots(collectedAt: string): ServiceSnapshot[] {
  const reportAsOf = isoAgo(4 * HOUR);

  return [
    {
      service: 'entra',
      collectedAt,
      kpis: [
        {
          label: 'Total users',
          value: '1482',
          status: 'in',
          statusText: 'Inventory',
          hint: '1,394 enabled · 88 disabled · 142 guests',
          overview: true,
        },
        {
          label: 'Active users',
          value: '1246',
          status: 'in',
          statusText: '90 days',
          hint: 'Enabled accounts with a successful sign-in in the selected window',
          overview: true,
          activityCounts: { 30: 1184, 90: 1246, 180: 1318 },
        },
        {
          label: 'Disabled users',
          value: '88',
          status: 'in',
          statusText: 'Inventory',
          hint: 'Accounts with sign-in blocked in Entra ID',
          overview: true,
        },
        {
          label: 'Guest users',
          value: '142',
          status: 'in',
          statusText: 'Inventory',
          hint: 'External B2B guest identities across the directory',
        },
        {
          label: 'High-risk users',
          value: '2',
          status: 'cr',
          statusText: 'Investigate',
          hint: 'At risk and unresolved in Entra ID Protection',
        },
        {
          label: 'Users without MFA',
          value: '14',
          status: 'cr',
          statusText: '2 admins',
          hint: 'No MFA method registered in authentication methods report',
        },
        {
          label: 'App credentials expiring in 30 days',
          value: '4',
          status: 'wn',
          statusText: 'Review',
          hint: 'Secrets and certificates expiring within 30 days, including expired ones',
        },
      ],
      findings: [
        {
          evidence: {
            id: 'I02',
            title: 'Interactive sign-in failure clusters (24h)',
            state: 'ready',
            asOf: isoAgo(18 * 60_000),
            coverage: 'Interactive user sign-ins in the last 24 hours across Entra ID',
            confidence: 'high',
            status: 'wn',
            detail: '47 interactive sign-in failures clustered around Conditional Access error 53003 (29 events) and expired MFA sessions (18 events), concentrated on 6 users.',
            deviceContext: '19 of 29 Conditional Access blocks originated from unmanaged Windows devices missing Intune compliance.',
            action: 'Review the top failing Conditional Access policies and help affected users enroll unmanaged devices in Intune.',
          },
          kpis: [],
          tables: [],
        },
      ],
      posture: [
        {
          id: 'caRequireMfaAdmins',
          title: 'Conditional Access: require MFA for admin roles',
          refs: ['MT.1007'],
          permissions: ['Policy.Read.All'],
          status: 'ok',
          state: 'ready',
          detail: 'Enabled policy covers privileged directory roles with phishing-resistant or MFA grant control.',
          coverage: 'Active Conditional Access policies targeting built-in admin roles.',
          action: 'Keep break-glass accounts excluded cleanly and verify report-only changes before rollout.',
        },
        {
          id: 'caBlockLegacyAuth',
          title: 'Conditional Access: block legacy authentication',
          refs: ['MT.1009'],
          permissions: ['Policy.Read.All'],
          status: 'wn',
          state: 'ready',
          detail: '1 legacy authentication block policy is still in report-only mode with 2 excluded service accounts.',
          coverage: 'All enabled and report-only Conditional Access policies targeting legacy clients.',
          action: 'Move "CA004 - Block Legacy Auth" from report-only to On after confirming legacy mail clients are retired.',
          table: {
            title: 'Legacy authentication policies',
            columns: ['Policy', 'State', 'Exclusions'],
            rows: [
              ['CA004 - Block Legacy Auth', 'enabledForReportingButNotEnforced', '2 users'],
            ],
          },
        },
        {
          id: 'appRegistrations',
          title: 'App registrations with long-lived secrets or high privileges',
          refs: ['ZTA.22337'],
          permissions: ['Application.Read.All'],
          status: 'wn',
          state: 'ready',
          detail: '3 app registrations use client secrets valid longer than 180 days.',
          coverage: 'Single-tenant and multi-tenant app registrations with active credentials.',
          action: 'Rotate expiring secrets and migrate scheduled services to certificates or federated credentials.',
          table: {
            title: 'Flagged app registrations',
            columns: ['Application', 'Credential', 'Expires in'],
            rows: [
              ['ERP Invoice Sync', 'Client secret', '6 days'],
              ['HR Onboarding Connector', 'Client secret', '14 days'],
              ['Legacy SharePoint Exporter', 'Certificate', '22 days'],
            ],
          },
        },
      ],
      tables: [
        {
          title: 'Users without MFA (admins first)',
          columns: ['User', 'Admin'],
          rows: [
            ['svc-backup-admin@contoso.com', 'Yes'],
            ['temp.helpdesk@contoso.com', 'Yes'],
            ['megan.bowen@contoso.com', 'No'],
            ['nestor.wilke@contoso.com', 'No'],
            ['patti.fernandez@contoso.com', 'No'],
            ['diego.siciliani@contoso.com', 'No'],
            ['johanna.lorenz@contoso.com', 'No'],
          ],
        },
        {
          title: 'Apps with expiring credentials',
          columns: ['App', 'Type', 'Days left'],
          rows: [
            ['ERP Invoice Sync', 'Secret', '6'],
            ['HR Onboarding Connector', 'Secret', '14'],
            ['Legacy SharePoint Exporter', 'Certificate', '22'],
            ['Finance BI Gateway', 'Secret', '29'],
          ],
        },
      ],
      charts: [
        buildEntraSignInTrend(),
        {
          id: 'entra-credential-expiry',
          kind: 'bars',
          orientation: 'vertical',
          compact: true,
          title: 'App credential expiry schedule',
          subtitle: 'Client secrets & certificates by remaining lifetime',
          unit: 'creds',
          items: [
            { label: 'Expired', value: 0, tone: 'danger' },
            { label: '1–7d', value: 1, tone: 'danger' },
            { label: '8–30d', value: 3, tone: 'warning' },
            { label: '31–90d', value: 5, tone: 'info' },
            { label: '>90d', value: 24, tone: 'success' },
          ],
        },
        {
          id: 'entra-directory-breakdown',
          kind: 'progress',
          title: 'Directory activity & MFA coverage',
          subtitle: 'Share of 1,482 total directory accounts',
          items: [
            { label: 'MFA registered', value: 1468, max: 1482, valueText: '1,468 (99.1%)', tone: 'success', detail: '14 without MFA (2 admins)' },
            { label: 'Active in last 90 days', value: 1246, max: 1482, valueText: '1,246 (84.1%)', tone: 'primary' },
            { label: 'Active in last 30 days', value: 1184, max: 1482, valueText: '1,184 (79.9%)', tone: 'info' },
            { label: 'External guest accounts', value: 142, max: 1482, valueText: '142 (9.6%)', tone: 'warning' },
            { label: 'Disabled accounts', value: 88, max: 1482, valueText: '88 (5.9%)', tone: 'muted' },
          ],
        },
      ],
    },

    {
      service: 'defender',
      collectedAt,
      deliveryLookup: true,
      kpis: [
        {
          label: 'Open incidents',
          value: '3',
          status: 'cr',
          statusText: '1 high',
          hint: 'Active incidents across Defender XDR',
        },
        {
          label: 'High-severity incidents',
          value: '1',
          status: 'cr',
          statusText: 'Investigate',
          hint: 'Triage these first',
        },
        {
          label: 'Open Defender for Office 365 alerts',
          value: '4',
          status: 'wn',
          statusText: 'Review',
          hint: 'Among the 19 most recent open alerts across Defender services',
        },
        {
          label: 'SPAM emails',
          value: '1842',
          status: 'in',
          statusText: '30 days',
          hint: 'Normal-confidence spam emails in the last 30 days (EmailEvents)',
        },
        {
          label: 'HSPM emails',
          value: '416',
          status: 'in',
          statusText: '30 days',
          hint: 'High-confidence spam emails in the last 30 days (EmailEvents)',
        },
        {
          label: 'PHISH emails',
          value: '129',
          status: 'in',
          statusText: '30 days',
          hint: 'Normal-confidence phishing emails in the last 30 days (EmailEvents)',
        },
        {
          label: 'HPHISH emails',
          value: '37',
          status: 'in',
          statusText: '30 days',
          hint: 'High-confidence phishing emails in the last 30 days (EmailEvents)',
        },
        {
          label: 'MALWARE emails',
          value: '12',
          status: 'in',
          statusText: '30 days',
          hint: 'Malware emails detected in the last 30 days (EmailEvents)',
        },
        {
          label: 'SPOOF emails',
          value: '64',
          status: 'in',
          statusText: '30 days',
          hint: 'Spoofed emails detected in the last 30 days (EmailEvents)',
        },
        {
          label: 'QUARANTINED emails',
          value: '518',
          status: 'in',
          statusText: '30 days',
          hint: 'Emails currently in quarantine from the last 30 days (EmailEvents)',
        },
      ],
      posture: [
        {
          id: 'defenderIncidents',
          title: 'Open Defender incidents: age and assignment',
          refs: ['ZTA.41061'],
          permissions: ['SecurityIncident.Read.All'],
          status: 'cr',
          state: 'ready',
          detail: 'Open incidents: 3; 1 unassigned; 1 at least 24h old.',
          coverage: 'All retained open items across Defender services. Age is since creation; 24h is a review threshold.',
          action: 'Assign owners in Defender and review the oldest high-severity incidents first.',
          table: {
            title: 'Open incidents by severity',
            columns: ['Severity', 'Open', 'Unassigned', '≥24h', 'Oldest'],
            rows: [
              ['high', '1', '0', '1', '28h'],
              ['medium', '2', '1', '0', '11h'],
            ],
          },
        },
        {
          id: 'defenderAlerts',
          title: 'Open Defender alerts: age and assignment',
          refs: ['ZTA.41121'],
          permissions: ['SecurityAlert.Read.All'],
          status: 'wn',
          state: 'ready',
          detail: 'Open alerts: 7; 2 unassigned; 2 at least 24h old.',
          coverage: 'All retained open items across Defender services. Age is since creation; 24h is a review threshold.',
          action: 'Assign owners in Defender and review the oldest high-severity alerts first.',
        },
        {
          id: 'secureScoreBacklog',
          title: 'Secure Score improvement backlog',
          refs: ['MT.1264'],
          permissions: ['SecurityEvents.Read.All'],
          status: 'wn',
          state: 'ready',
          detail: '9 of 54 assessed controls below full points; 4 excluded. Score: 412/540.',
          coverage: `Secure Score on ${dateAgo(0)}. Only scored controls with active, matched profiles; exceptions excluded.`,
          action: 'Review the largest point gaps and confirm excluded controls in Defender Secure Score.',
          table: {
            title: 'Largest point gaps',
            columns: ['Control', 'Earned', 'Maximum'],
            rows: [
              ['mdo_safelinks', '2', '10'],
              ['mdo_safeattachments', '4', '10'],
              ['aad_blocklegacyauth', '0', '8'],
              ['mdo_antiphish_impersonation', '3', '8'],
            ],
          },
        },
        {
          id: 'attackSimulation',
          title: 'Last completed attack simulation',
          refs: ['ZTA.41036'],
          permissions: ['AttackSimulation.Read.All'],
          status: 'ok',
          state: 'ready',
          detail: `Last successful simulation: ${dateAgo(42)} (42 days ago).`,
          coverage: 'Successful Defender simulations in the last 12 months; external training is not measured.',
          action: 'Review training outcomes and schedule the next exercise.',
        },
      ],
      tables: [
        {
          title: 'Open incidents (Defender XDR)',
          columns: ['Incident', 'Severity', 'Created'],
          rows: [
            ['Multi-stage credential phishing campaign targeting Finance', 'high', dateAgo(1)],
            ['Suspicious inbox forwarding rule after impossible travel sign-in', 'medium', dateAgo(0)],
            ['Multiple malicious URL clicks blocked by Safe Links', 'medium', dateAgo(0)],
          ],
        },
        {
          title: 'Open email and collaboration alerts',
          columns: ['Alert', 'Severity', 'Source'],
          rows: [
            ['Email messages containing phish URLs removed after delivery (ZAP)', 'high', 'microsoftDefenderForOffice365'],
            ['User reported message confirmed as credential phishing', 'medium', 'microsoftDefenderForOffice365'],
            ['Suspicious spoofed invoice from lookalike vendor domain', 'medium', 'microsoftDefenderForOffice365'],
            ['Attachment detonated as TrojanDownloader in Safe Attachments', 'medium', 'microsoftDefenderForOffice365'],
          ],
        },
      ],
      charts: buildDefenderDemoCharts(),
    },

    {
      service: 'exchange',
      collectedAt,
      kpis: [
        {
          label: 'Total user mailboxes',
          value: '1324',
          status: 'in',
          statusText: 'Inventory',
          hint: `User mailboxes only · Graph report for ${dateAgo(1)}`,
          overview: true,
        },
        {
          label: 'Mailboxes at 90% of quota or more',
          value: '7',
          status: 'wn',
          statusText: '2 at limit',
          hint: 'Measured 1,324/1,324. A full quota blocks new content or mail',
        },
        {
          label: 'Inactive mailboxes, 90 days',
          value: '43',
          status: 'in',
          statusText: 'Reclaim',
          hint: '186.4 GB held across inactive user mailboxes',
        },
        {
          label: 'Total storage used',
          value: '14.6 TB',
          status: 'in',
          statusText: 'Info',
          hint: 'Across 1,324 mailboxes',
        },
      ],
      findings: [
        {
          evidence: {
            id: 'I14',
            title: 'Primary mailbox capacity forecast',
            state: 'ready',
            asOf: reportAsOf,
            coverage: '1,324 active user mailboxes tracked over 21 days of daily usage history',
            confidence: 'high',
            status: 'wn',
            detail: '2 mailboxes are already at 99%–100% of their 100 GB limit and 3 additional mailboxes are projected to cross 95% within 30 days.',
            action: 'Enable auto-expanding archiving or clean up large Sent/Deleted folders for the top growing mailboxes.',
          },
          kpis: [],
          tables: [],
        },
      ],
      posture: [
        {
          id: 'defaultDomainOutbound',
          title: 'Outbound mail from .onmicrosoft.com',
          refs: ['MT.1074'],
          permissions: ['ThreatHunting.Read.All'],
          status: 'ok',
          state: 'ready',
          detail: '0 of 7 days with at least 100 outbound events from one .onmicrosoft.com domain; daily peak 14.',
          coverage: 'EmailEvents by envelope sender domain, seven closed UTC days.',
          action: 'Use a verified custom domain for routine outbound mail and review sending volume in Exchange.',
          table: {
            title: 'Outbound recipient events',
            columns: ['UTC day', 'Highest .onmicrosoft.com domain count', 'All outbound'],
            rows: [
              [dateAgo(1), '14', '6840'],
              [dateAgo(2), '9', '7112'],
              [dateAgo(3), '11', '6590'],
            ],
          },
        },
        {
          id: 'sharedMailboxSignIn',
          title: 'Shared mailboxes with sign-in enabled',
          refs: ['MT.1073'],
          permissions: ['User.Read.All'],
          status: 'wn',
          state: 'ready',
          detail: '4 shared or resource mailbox accounts still allow interactive sign-in.',
          coverage: 'Entra user accounts matched to shared mailbox naming/license patterns.',
          action: 'Block direct sign-in on shared mailboxes and grant delegated Full Access / Send As permissions instead.',
        },
      ],
      tables: [
        {
          title: 'Mailboxes nearest quota',
          columns: ['Owner', 'Usage', 'Used'],
          rows: [
            ['ap-invoices@contoso.com', '100%', '99.8 GB'],
            ['legal.archive@contoso.com', '99%', '99.1 GB'],
            ['miriam.graham@contoso.com', '96%', '96.0 GB'],
            ['alex.wilber@contoso.com', '94%', '94.2 GB'],
            ['adele.vance@contoso.com', '93%', '46.5 GB'],
            ['sales.ops@contoso.com', '92%', '92.1 GB'],
            ['henrietta.mueller@contoso.com', '91%', '45.5 GB'],
          ],
        },
      ],
      charts: [
        {
          id: 'exchange-quota-distribution',
          kind: 'bars',
          orientation: 'vertical',
          title: 'Mailbox quota utilization',
          subtitle: 'Distribution across 1,324 measured user mailboxes',
          unit: 'mailboxes',
          items: [
            { label: '<50%', value: 1126, tone: 'success' },
            { label: '50–74%', value: 148, tone: 'info' },
            { label: '75–89%', value: 43, tone: 'warning' },
            { label: '90–99%', value: 5, tone: 'danger' },
            { label: '100%', value: 2, tone: 'danger' },
          ],
        },
      ],
    },

    {
      service: 'sharepoint',
      collectedAt,
      kpis: [
        {
          label: 'Total sites',
          value: '418',
          status: 'in',
          statusText: 'Inventory',
          hint: 'Live SharePoint sites excluding personal OneDrive sites',
          overview: true,
        },
        {
          label: 'Active sites',
          value: '302',
          status: 'in',
          statusText: '90 days',
          hint: 'Sites with file or page activity in the selected window',
          overview: true,
          activityCounts: { 30: 248, 90: 302, 180: 356 },
        },
        {
          label: 'Inactive sites',
          value: '116',
          status: 'in',
          statusText: '90 days',
          hint: 'Sites with no observed activity in the selected window',
          overview: true,
          activityCounts: { 30: 170, 90: 116, 180: 62 },
        },
        {
          label: 'Sites at 90% of reported allocation or more',
          value: '3',
          status: 'wn',
          statusText: '1 at limit',
          hint: 'Measured 418/418. Enforcement and tenant headroom are unknown.',
        },
        {
          label: 'Total storage used',
          value: '18.9 TB',
          status: 'in',
          statusText: 'Info',
          hint: 'Across 418 sites',
        },
        {
          label: 'Tenant external sharing',
          value: 'New & existing guests',
          status: 'in',
          statusText: 'Tenant setting',
          hint: 'Anonymous Anyone links are disabled at tenant level',
        },
      ],
      findings: [
        {
          evidence: {
            id: 'I06',
            title: 'SharePoint site storage growth',
            state: 'ready',
            asOf: reportAsOf,
            coverage: '418 SharePoint sites tracked across 30 days of daily storage reports',
            confidence: 'high',
            status: 'wn',
            detail: 'Tenant SharePoint storage grew by 640 GB over the past 30 days, led by Media Assets (+290 GB) and Product Engineering (+185 GB).',
            action: 'Review version history limits on the top two fast-growing document libraries and archive completed project sites.',
          },
          kpis: [],
          tables: [],
        },
        {
          evidence: {
            id: 'I26',
            title: 'Mapped Microsoft 365 group sites without owners',
            state: 'ready',
            asOf: isoAgo(35 * 60_000),
            coverage: '296 group-connected SharePoint sites verified against Entra group ownership',
            confidence: 'high',
            status: 'ok',
            detail: 'All 296 mapped Microsoft 365 group sites have at least one active owner assigned.',
            action: 'Continue periodic access reviews for externally shared group sites.',
          },
          kpis: [],
          tables: [],
        },
      ],
      posture: [
        {
          id: 'sharingControls',
          title: 'SharePoint external sharing and link defaults',
          refs: ['MT.1051'],
          permissions: ['SharePointTenantSettings.Read.All'],
          status: 'ok',
          state: 'ready',
          detail: 'Tenant disables anonymous Anyone links and defaults sharing links to People in your organization.',
          coverage: 'SharePoint Online tenant settings.',
          action: 'Verify site-level overrides do not relax sharing on confidential workspaces.',
        },
      ],
      tables: [
        {
          title: 'Sites nearest reported allocation',
          columns: ['Site', 'Usage', 'Used'],
          rows: [
            ['https://contoso.sharepoint.com/sites/MediaAssets', '100%', '4.2 TB'],
            ['https://contoso.sharepoint.com/sites/ProductEngineering', '94%', '3.1 TB'],
            ['https://contoso.sharepoint.com/sites/CustomerMigrations', '91%', '1.8 TB'],
            ['https://contoso.sharepoint.com/sites/BrandDesign', '84%', '1.4 TB'],
            ['https://contoso.sharepoint.com/sites/FieldOperations', '79%', '1.1 TB'],
            ['https://contoso.sharepoint.com/sites/LegalDiscovery', '73%', '920.0 GB'],
          ],
        },
      ],
      charts: [
        {
          id: 'capacity-trend-sharepoint',
          kind: 'timeseries',
          variant: 'area',
          title: 'SharePoint storage trend (14d)',
          subtitle: 'Total storage across 418 sites · led by Media Assets & Product Engineering',
          unit: 'TB',
          series: [{ key: 'tb', label: 'Storage used', tone: 'primary' }],
          points: [18.58, 18.6, 18.63, 18.66, 18.69, 18.7, 18.72, 18.75, 18.78, 18.81, 18.84, 18.86, 18.88, 18.9].map((tb, i) => ({
            label: shortDateAgo(13 - i),
            values: { tb },
          })),
        },
        {
          id: 'sharepoint-top-sites',
          kind: 'progress',
          title: 'Largest SharePoint sites',
          subtitle: 'Storage consumed relative to tenant largest site (4.2 TB)',
          items: [
            { label: 'MediaAssets', value: 4.2, max: 4.2, valueText: '4.2 TB', tone: 'danger', detail: '100% of allocation' },
            { label: 'ProductEngineering', value: 3.1, max: 4.2, valueText: '3.1 TB', tone: 'danger', detail: '94% of allocation' },
            { label: 'CustomerMigrations', value: 1.8, max: 4.2, valueText: '1.8 TB', tone: 'warning', detail: '91% of allocation' },
            { label: 'BrandDesign', value: 1.4, max: 4.2, valueText: '1.4 TB', tone: 'info', detail: '84% of allocation' },
            { label: 'FieldOperations', value: 1.1, max: 4.2, valueText: '1.1 TB', tone: 'info', detail: '79% of allocation' },
            { label: 'LegalDiscovery', value: 0.92, max: 4.2, valueText: '920 GB', tone: 'primary', detail: '73% of allocation' },
          ],
        },
      ],
    },

    {
      service: 'onedrive',
      collectedAt,
      kpis: [
        {
          label: 'Accounts at 90% of quota or more',
          value: '2',
          status: 'wn',
          statusText: '0 at limit',
          hint: 'Measured 1,290/1,290. A full quota blocks new content or sync',
        },
        {
          label: 'Inactive accounts, 90 days',
          value: '68',
          status: 'in',
          statusText: 'Reclaim',
          hint: '412.8 GB held across inactive OneDrive accounts',
        },
        {
          label: 'Total storage used',
          value: '22.4 TB',
          status: 'in',
          statusText: 'Info',
          hint: 'Across 1,290 accounts',
        },
      ],
      tables: [
        {
          title: 'Accounts nearest quota',
          columns: ['Owner', 'Usage', 'Used'],
          rows: [
            ['grady.archie@contoso.com', '95%', '972.8 GB'],
            ['lynne.robbins@contoso.com', '91%', '931.8 GB'],
          ],
        },
      ],
      charts: [
        {
          id: 'onedrive-storage-activity',
          kind: 'progress',
          title: 'Storage by account activity',
          subtitle: '22.4 TB total across 1,290 OneDrive accounts',
          items: [
            { label: 'Active accounts (<90d)', value: 21.99, max: 22.4, valueText: '22.0 TB (98.2%)', tone: 'primary', detail: '1,222 accounts' },
            { label: 'Inactive accounts (90d+)', value: 0.41, max: 22.4, valueText: '412.8 GB (1.8%)', tone: 'warning', detail: '68 accounts · reclaimable' },
          ],
        },
      ],
    },

    {
      service: 'teams',
      collectedAt,
      kpis: [
        {
          label: 'Total teams',
          value: '184',
          status: 'in',
          statusText: 'Inventory',
          hint: 'Current Microsoft Teams inventory',
          overview: true,
        },
        {
          label: 'Active teams',
          value: '138',
          status: 'in',
          statusText: '90 days',
          hint: 'Teams with channel messages, meetings, or calls in the selected window',
          overview: true,
          activityCounts: { 30: 119, 90: 138, 180: 162 },
        },
        {
          label: 'Inactive teams',
          value: '46',
          status: 'in',
          statusText: '90 days',
          hint: 'Teams with no observed activity in the selected window',
          overview: true,
          activityCounts: { 30: 65, 90: 46, 180: 22 },
        },
        {
          label: 'Teams without an owner',
          value: '5',
          status: 'wn',
          statusText: 'Review',
          hint: 'Checked 184 of 184 teams',
        },
        {
          label: 'Public teams',
          value: '29',
          status: 'in',
          statusText: 'Info',
          hint: 'Anyone in the organization can join',
        },
        {
          label: 'Teams with guests',
          value: '24',
          status: 'wn',
          statusText: 'Review',
          hint: 'External members can read and post',
        },
        {
          label: 'Teams with shared channels',
          value: '8',
          status: 'in',
          statusText: 'Info',
          hint: 'Cross-tenant access settings apply',
        },
        {
          label: 'Custom apps awaiting approval',
          value: '2',
          status: 'wn',
          statusText: 'Queue',
          hint: 'Submitted for admin review',
        },
      ],
      posture: [
        {
          id: 'teamsGuestGovernance',
          title: 'Teams external guest access review',
          refs: ['MT.1066'],
          permissions: ['Group.Read.All', 'Reports.Read.All'],
          status: 'wn',
          state: 'ready',
          detail: '5 teams have no active owner and 24 teams include external guest members.',
          coverage: 'All 184 teams cross-checked with Entra group owners and activity reports.',
          action: 'Assign owners to ownerless teams and run an Entra access review on guest-enabled teams.',
        },
      ],
      tables: [
        {
          title: 'Teams without an owner',
          columns: ['Team', 'Visibility', 'Last active'],
          rows: [
            ['FY25 Launch Readiness', 'Private', dateAgo(118)],
            ['Vendor RFP - Logistics', 'Private', dateAgo(94)],
            ['EMEA Partner Working Group', 'Private', dateAgo(61)],
            ['Office Move 2025', 'Public', dateAgo(142)],
            ['Legacy Support Escalations', 'Private', dateAgo(37)],
          ],
        },
        {
          title: 'Teams with guests',
          columns: ['Team', 'Guests', 'Active users'],
          rows: [
            ['Fabrikam Joint Engineering', '14', '32'],
            ['Agency Brand Studio', '9', '18'],
            ['External Audit 2026', '7', '12'],
            ['Northwind Supply Chain', '6', '21'],
            ['Advisory Board', '5', '11'],
            ['Customer Beta Program', '5', '28'],
          ],
        },
      ],
      charts: [
        {
          id: 'teams-health-ratios',
          kind: 'metrics',
          title: 'Teams lifecycle & governance ratios',
          subtitle: 'Share of 184 total Microsoft Teams workspaces',
          items: [
            { label: 'Active in last 90 days', value: '138', share: '75.0%', tone: 'success' },
            { label: 'Active in last 30 days', value: '119', share: '64.7%', tone: 'primary' },
            { label: 'Inactive 90+ days', value: '46', share: '25.0%', tone: 'warning' },
            { label: 'Public visibility', value: '29', share: '15.8%', tone: 'info' },
            { label: 'External guest members', value: '24', share: '13.0%', tone: 'warning' },
            { label: 'Shared channels enabled', value: '8', share: '4.3%', tone: 'teal' },
            { label: 'Ownerless teams', value: '5', share: '2.7%', tone: 'danger' },
          ],
        },
      ],
    },

    {
      service: 'intune',
      collectedAt,
      kpis: [
        {
          label: 'Non-compliant devices',
          value: '19',
          status: 'wn',
          statusText: 'Review',
          hint: 'Of 1,142 managed devices',
        },
        {
          label: 'Platforms with non-compliance',
          value: '3',
          status: 'wn',
          statusText: 'Breakdown',
          hint: 'Help desk: ask which device OS—match Platform column',
        },
        {
          label: 'Apple push certificate expires in',
          value: '24 days',
          status: 'cr',
          statusText: 'Renew soon',
          hint: 'iOS and macOS management stops at expiry',
        },
      ],
      findings: [
        {
          evidence: {
            id: 'I07',
            title: 'Device compliance breakdown by OS and version',
            state: 'ready',
            asOf: isoAgo(22 * 60_000),
            coverage: '1,142 Intune managed devices across Windows, macOS, and iOS',
            confidence: 'high',
            status: 'wn',
            detail: '12 of 19 non-compliant devices are running Windows 11 23H2 builds missing the latest monthly security cumulative update.',
            deviceContext: '9 non-compliant endpoints also triggered Conditional Access blocks in the last 24h (correlated with I02).',
            auditContext: 'Last compliance policy change was made 6 days ago by intune.admin@contoso.com (Minimum OS version update).',
            action: 'Verify Windows Update rings on the 12 affected endpoints and renew the Apple MDM Push certificate before day 0.',
          },
          kpis: [],
          tables: [],
        },
      ],
      posture: [
        {
          id: 'deviceHealth',
          title: 'Intune compliance policies and stale endpoints',
          refs: ['ZTA.22395'],
          permissions: ['DeviceManagementManagedDevices.Read.All'],
          status: 'wn',
          state: 'ready',
          detail: '19 non-compliant devices and 14 endpoints not synced in over 30 days.',
          coverage: 'All Intune managed corporate devices.',
          action: 'Remediate non-compliant Windows endpoints and retire inactive devices.',
        },
      ],
      tables: [
        {
          title: 'Non-compliant devices (sample)',
          columns: ['Device', 'OS'],
          rows: [
            ['CONTOSO-LT-0412', 'Windows'],
            ['CONTOSO-LT-0887', 'Windows'],
            ['CONTOSO-LT-1024', 'Windows'],
            ['CONTOSO-MBP-019', 'macOS'],
            ['CONTOSO-MBP-064', 'macOS'],
            ['CONTOSO-IPAD-011', 'iOS'],
          ],
        },
        {
          title: 'Non-compliance by platform',
          columns: ['Platform', 'Devices'],
          rows: [
            ['Windows', '12'],
            ['macOS', '5'],
            ['iOS', '2'],
          ],
        },
      ],
      charts: [
        {
          id: 'intune-compliance-trend',
          kind: 'timeseries',
          variant: 'line',
          compact: true,
          title: 'Fleet compliance rate (14d)',
          subtitle: 'Overall percentage of Intune devices in compliant state across 1,142 endpoints',
          unit: '%',
          series: [{ key: 'pct', label: 'Compliance rate', tone: 'primary' }],
          points: [99.1, 99.0, 99.2, 99.1, 98.9, 98.8, 98.9, 98.7, 98.5, 98.2, 98.0, 98.1, 98.2, 98.3].map((pct, i) => ({
            label: shortDateAgo(13 - i),
            values: { pct },
          })),
        },
        {
          id: 'intune-sync-freshness',
          kind: 'bars',
          orientation: 'vertical',
          compact: true,
          title: 'Device check-in freshness',
          subtitle: 'Time since last successful Intune sync across 1,142 devices',
          unit: 'devices',
          items: [
            { label: '<24h', value: 1038, tone: 'success' },
            { label: '1–7d', value: 74, tone: 'info' },
            { label: '8–30d', value: 16, tone: 'warning' },
            { label: '>30d', value: 14, tone: 'danger' },
          ],
        },
        {
          id: 'intune-os-compliance',
          kind: 'bars',
          orientation: 'horizontal',
          title: 'Compliance rate by OS',
          subtitle: 'Current compliance % vs. 24h prior snapshot marker',
          unit: '%',
          items: [
            { label: 'iOS', value: 99.1, secondaryValue: 99.1, secondaryLabel: '24h ago', tone: 'success', detail: '220/222 compliant' },
            { label: 'Windows', value: 98.2, secondaryValue: 98.9, secondaryLabel: '24h ago', tone: 'primary', detail: '668/680 compliant' },
            { label: 'macOS', value: 97.9, secondaryValue: 98.3, secondaryLabel: '24h ago', tone: 'primary', detail: '235/240 compliant' },
          ],
        },
      ],
    },

    {
      service: 'purview',
      collectedAt,
      kpis: [
        {
          label: 'Open DLP alerts',
          value: '4',
          status: 'wn',
          statusText: 'Review',
          hint: 'Among the 200 most recent alerts',
        },
        {
          label: 'DLP alerts open over 3 days',
          value: '1',
          status: 'wn',
          statusText: 'Backlog',
          hint: 'Alerts nobody has triaged yet',
        },
        {
          label: 'Open eDiscovery cases',
          value: '3',
          status: 'in',
          statusText: 'Info',
          hint: 'Cases in the active state',
        },
        {
          label: 'eDiscovery cases open over a year',
          value: '0',
          status: 'ok',
          statusText: 'Healthy',
          hint: 'Check that holds are still needed',
        },
      ],
      posture: [
        {
          id: 'purviewDlpBacklog',
          title: 'Purview DLP alert triage SLA',
          refs: ['MT.1088'],
          permissions: ['SecurityAlert.Read.All'],
          status: 'wn',
          state: 'ready',
          detail: '1 medium-severity DLP alert has remained open for 5 days without triage.',
          coverage: 'Recent Data Loss Prevention alerts in Microsoft Purview.',
          action: 'Assign and resolve open DLP alerts exceeding the 72-hour review SLA.',
        },
        {
          id: 'purviewRetentionUnavailable',
          title: 'Purview retention label policy verification',
          refs: ['MP.2001'],
          permissions: ['RecordsManagement.Read.All'],
          status: 'in',
          state: 'unavailable',
          detail: 'Graph denied access to this source.',
          coverage: 'Not measured',
          action: 'Check the listed application permissions, tenant consent, scope and licensing.',
        },
      ],
      tables: [
        {
          title: 'Open DLP alerts',
          columns: ['Alert', 'Severity', 'Created'],
          rows: [
            ['External SharePoint link containing Credit Card Numbers', 'medium', dateAgo(5)],
            ['Outbound email matched Financial Forecasting sensitivity label', 'medium', dateAgo(1)],
            ['Bulk download of Confidential HR files to unmanaged endpoint', 'low', dateAgo(1)],
            ['Teams chat message matched Tax ID pattern', 'low', dateAgo(0)],
          ],
        },
        {
          title: 'Active eDiscovery cases',
          columns: ['Case', 'Status', 'Created'],
          rows: [
            ['2026-Q1 Vendor Contract Dispute', 'active', dateAgo(45)],
            ['IP Protection Review - Project Orion', 'active', dateAgo(92)],
            ['Regulatory Compliance Export', 'active', dateAgo(18)],
          ],
        },
      ],
      charts: [
        {
          id: 'purview-dlp-severity',
          kind: 'bars',
          orientation: 'horizontal',
          title: 'Open DLP alerts by severity',
          subtitle: '4 active Data Loss Prevention alerts awaiting resolution',
          unit: 'alerts',
          items: [
            { label: 'High', value: 0, tone: 'danger' },
            { label: 'Medium', value: 2, tone: 'warning' },
            { label: 'Low', value: 2, tone: 'info' },
          ],
        },
        {
          id: 'purview-dlp-backlog-age',
          kind: 'bars',
          orientation: 'vertical',
          title: 'Open DLP alert age',
          subtitle: 'Age since creation · 72h triage SLA threshold',
          unit: 'alerts',
          items: [
            { label: '<24h', value: 1, tone: 'success' },
            { label: '1–3d', value: 2, tone: 'info' },
            { label: '3–7d', value: 1, tone: 'warning' },
            { label: '>7d', value: 0, tone: 'danger' },
          ],
        },
      ],
    },

    {
      service: 'licensing',
      collectedAt,
      kpis: [
        {
          label: 'SKUs nearly out of seats',
          value: '2',
          status: 'wn',
          statusText: 'Low',
          hint: 'Fewer than 5% of seats available',
        },
        {
          label: 'Over-assigned SKUs',
          value: '0',
          status: 'ok',
          statusText: 'Healthy',
          hint: 'Consumed units exceed enabled seats—onboarding and license errors',
        },
        {
          label: 'Unassigned seats',
          value: '114',
          status: 'in',
          statusText: 'Info',
          hint: 'Across 7 SKUs',
        },
      ],
      tables: [
        {
          title: 'Licenses by SKU',
          columns: ['SKU', 'Assigned', 'Available'],
          rows: [
            ['SPE_E5', '688 of 700', '12'],
            ['SPE_E3', '542 of 600', '58'],
            ['M365_COPILOT', '246 of 250', '4'],
            ['DEFENDER_ENDPOINT_P2', '192 of 200', '8'],
            ['TEAMS_ROOMS_PRO', '38 of 40', '2'],
            ['VISIO_PLAN2', '54 of 70', '16'],
            ['PROJECTPREMIUM', '36 of 50', '14'],
          ],
          rowStatuses: ['cr', 'cr', 'cr', 'cr', 'cr', undefined, undefined],
        },
      ],
    },

    {
      service: 'health',
      collectedAt,
      kpis: [
        {
          label: 'Active incidents',
          value: '1',
          status: 'cr',
          statusText: 'Action needed',
          hint: 'Tenant-impacting service incidents',
        },
        {
          label: 'Workloads with open issues',
          value: '2',
          status: 'wn',
          statusText: 'Cross-check Overview',
          hint: 'Maps to hub service cards when Microsoft names match',
        },
        {
          label: 'Active advisories',
          value: '2',
          status: 'wn',
          statusText: 'Review',
          hint: 'Degradations that may affect users',
        },
        {
          label: 'Message center changes needing action',
          value: '3',
          status: 'wn',
          statusText: 'Plan',
          hint: 'Changes with an action-by date ahead (up to 100 recent)',
        },
      ],
      tables: [
        {
          title: 'Service health',
          columns: ['Service', 'Issue', 'Type', 'Started'],
          rows: [
            ['Exchange Online', 'Delayed delivery for some inbound external messages', 'incident', dateAgo(0)],
            ['Microsoft Teams', 'Users may see delayed presence status updates in desktop client', 'advisory', dateAgo(1)],
            ['SharePoint Online', 'Intermittent search indexing delay for newly uploaded PDFs', 'advisory', dateAgo(1)],
          ],
        },
        {
          title: 'Message center',
          columns: ['Title', 'Category', 'Action by', 'Updated'],
          rows: [
            ['Retirement of legacy Exchange Web Services (EWS) tokens', 'planForChange', isoAhead(28 * DAY).slice(0, 10), dateAgo(1)],
            ['Microsoft Teams: Enforcement of updated external access policies', 'planForChange', isoAhead(45 * DAY).slice(0, 10), dateAgo(2)],
            ['Microsoft Entra ID: Mandatory MFA for Microsoft 365 admin portals', 'preventOrFixIssue', isoAhead(19 * DAY).slice(0, 10), dateAgo(3)],
            ['Defender for Office 365: Expanded QR code phishing telemetry in EmailEvents', 'stayInformed', '—', dateAgo(4)],
          ],
        },
      ],
      healthItems: {
        issues: [
          {
            id: 'EX948210',
            title: 'Delayed delivery for some inbound external messages',
            service: 'Exchange Online',
            classification: 'incident',
            status: 'serviceDegradation',
            feature: 'E-Mail and calendar access',
            startDateTime: isoAgo(5 * HOUR),
            lastModifiedDateTime: isoAgo(35 * 60_000),
            impactDescription: 'Some external inbound emails routed through North America transport infrastructure may experience delivery delays of up to 25 minutes.',
            posts: [
              {
                createdDateTime: isoAgo(35 * 60_000),
                description: 'We have rerouted inbound mail queues away from the affected transport pool. Queue depths are recovering and message delivery latency is returning to normal.',
              },
              {
                createdDateTime: isoAgo(3 * HOUR),
                description: 'We identified elevated queue processing times in a subset of inbound Exchange Online Protection nodes and are initiating traffic rebalance.',
              },
            ],
          },
          {
            id: 'TM947882',
            title: 'Users may see delayed presence status updates in desktop client',
            service: 'Microsoft Teams',
            classification: 'advisory',
            status: 'investigating',
            feature: 'Presence',
            startDateTime: isoAgo(19 * HOUR),
            lastModifiedDateTime: isoAgo(2 * HOUR),
            impactDescription: 'Presence indicators may take up to 5 minutes to reflect busy or in-a-call state changes after joining a meeting.',
            posts: [
              {
                createdDateTime: isoAgo(2 * HOUR),
                description: 'Engineering has deployed a caching fix to 65% of affected tenants and continues monitoring presence sync telemetry.',
              },
            ],
          },
          {
            id: 'SP947415',
            title: 'Intermittent search indexing delay for newly uploaded PDFs',
            service: 'SharePoint Online',
            classification: 'advisory',
            status: 'serviceDegradation',
            feature: 'Search',
            startDateTime: isoAgo(27 * HOUR),
            lastModifiedDateTime: isoAgo(4 * HOUR),
            impactDescription: 'Newly uploaded PDF documents may take longer than usual to appear in Microsoft Search results.',
            posts: [
              {
                createdDateTime: isoAgo(4 * HOUR),
                description: 'Background re-indexing is in progress; existing indexed files remain unaffected.',
              },
            ],
          },
        ],
        messages: [
          {
            id: 'MC1048219',
            title: 'Retirement of legacy Exchange Web Services (EWS) tokens',
            services: ['Exchange Online'],
            category: 'planForChange',
            severity: 'high',
            isMajorChange: true,
            actionRequiredByDateTime: isoAhead(28 * DAY),
            lastModifiedDateTime: isoAgo(1 * DAY),
            body: 'Legacy Exchange Web Services (EWS) authentication tokens are being retired in favor of Microsoft Graph REST APIs.\n\nWhat you need to do:\n- Audit sign-in logs for apps still using EWS endpoints.\n- Migrate custom connectors and Outlook add-ins to Microsoft Graph before the action-by date.',
          },
          {
            id: 'MC1047904',
            title: 'Microsoft Entra ID: Mandatory MFA for Microsoft 365 admin portals',
            services: ['Microsoft Entra'],
            category: 'preventOrFixIssue',
            severity: 'high',
            isMajorChange: true,
            actionRequiredByDateTime: isoAhead(19 * DAY),
            lastModifiedDateTime: isoAgo(3 * DAY),
            body: 'Multifactor authentication will be enforced for all users signing in to Microsoft 365 administrative portals and Graph PowerShell.\n\nEnsure every privileged account has an MFA method registered and review service accounts.',
          },
          {
            id: 'MC1046511',
            title: 'Microsoft Teams: Enforcement of updated external access policies',
            services: ['Microsoft Teams'],
            category: 'planForChange',
            severity: 'normal',
            isMajorChange: false,
            actionRequiredByDateTime: isoAhead(45 * DAY),
            lastModifiedDateTime: isoAgo(2 * DAY),
            body: 'Organizations using allow-lists for federated external chat will automatically apply updated domain validation rules across new and existing chats.',
          },
          {
            id: 'MC1045902',
            title: 'Defender for Office 365: Expanded QR code phishing telemetry in EmailEvents',
            services: ['Microsoft Defender XDR'],
            category: 'stayInformed',
            severity: 'normal',
            isMajorChange: false,
            lastModifiedDateTime: isoAgo(4 * DAY),
            body: 'Advanced hunting EmailEvents now surfaces additional detection method detail for image-embedded QR code phishing attempts with no admin action required.',
          },
        ],
      },
    },
  ];
}

const demoCorrelatedInsights: CorrelatedInsight[] = [
  {
    id: 'corr-health-exchange',
    severity: 'cr',
    title: 'Active Exchange Online incident may affect mail delivery and Defender lookup timing',
    detail: 'EX948210 reports up to 25-minute inbound delivery delays while 7 mailboxes are also near quota. Check Health before escalating mail delay tickets.',
    services: ['health', 'exchange'],
  },
  {
    id: 'corr-entra-intune',
    severity: 'wn',
    title: 'Conditional Access sign-in blocks correlate with non-compliant Windows endpoints',
    detail: '19 of 29 Entra Conditional Access blocks (I02) originated from Intune non-compliant Windows devices missing recent updates (I07).',
    services: ['entra', 'intune'],
  },
];

function buildDemoAuditEntries(): AuditLogEntry[] {
  const now = Date.now();
  return [
    {
      id: 'entra:demo-1',
      timestamp: new Date(now - 14 * 60_000).toISOString(),
      source: 'entra',
      service: 'entra',
      rawService: 'Core Directory',
      category: 'RoleManagement',
      activity: 'Add member to role',
      actor: 'secops.lead@contoso.com',
      target: 'Security Reader → alex.wilber@contoso.com',
      result: 'success',
      ipAddress: '198.51.100.12',
    },
    {
      id: 'purview:demo-2',
      timestamp: new Date(now - 38 * 60_000).toISOString(),
      source: 'purview',
      service: 'defender',
      rawService: 'ThreatIntelligence',
      category: 'Quarantine',
      activity: 'QuarantineDeleteMessage',
      actor: 'soc.analyst@contoso.com',
      target: 'urgent-wire-transfer@spoofed-vendor.example',
      result: 'logged',
      ipAddress: '198.51.100.44',
    },
    {
      id: 'purview:demo-3',
      timestamp: new Date(now - 2 * HOUR).toISOString(),
      source: 'purview',
      service: 'exchange',
      rawService: 'Exchange',
      category: 'ExchangeAdmin',
      activity: 'Set-TransportRule',
      actor: 'messaging.admin@contoso.com',
      target: 'External Sender Warning Banner',
      result: 'logged',
      ipAddress: '198.51.100.28',
    },
    {
      id: 'entra:demo-4',
      timestamp: new Date(now - 4 * HOUR).toISOString(),
      source: 'entra',
      service: 'entra',
      rawService: 'Conditional Access',
      category: 'Policy',
      activity: 'Update conditional access policy',
      actor: 'identity.admin@contoso.com',
      target: 'CA004 - Block Legacy Auth (Report-only)',
      result: 'success',
      ipAddress: '198.51.100.19',
    },
    {
      id: 'purview:demo-5',
      timestamp: new Date(now - 7 * HOUR).toISOString(),
      source: 'purview',
      service: 'sharepoint',
      rawService: 'SharePoint',
      category: 'SharePointSharingOperation',
      activity: 'AddedToSecureLink',
      actor: 'miriam.graham@contoso.com',
      target: 'https://contoso.sharepoint.com/sites/ProductEngineering/Q1-Roadmap.pptx',
      result: 'logged',
      ipAddress: '203.0.113.18',
    },
    {
      id: 'purview:demo-6',
      timestamp: new Date(now - 11 * HOUR).toISOString(),
      source: 'purview',
      service: 'teams',
      rawService: 'MicrosoftTeams',
      category: 'TeamsAdmin',
      activity: 'TeamMemberAdded',
      actor: 'adele.vance@contoso.com',
      target: 'Fabrikam Joint Engineering (guest@fabrikam.example)',
      result: 'logged',
      ipAddress: '203.0.113.52',
    },
    {
      id: 'entra:demo-7',
      timestamp: new Date(now - 15 * HOUR).toISOString(),
      source: 'entra',
      service: 'entra',
      rawService: 'Core Directory',
      category: 'ApplicationManagement',
      activity: 'Update application – Certificates and secrets management',
      actor: 'platform.eng@contoso.com',
      target: 'Finance BI Gateway',
      result: 'success',
      ipAddress: '198.51.100.71',
    },
    {
      id: 'purview:demo-8',
      timestamp: new Date(now - 19 * HOUR).toISOString(),
      source: 'purview',
      service: 'onedrive',
      rawService: 'OneDrive',
      category: 'FileOperation',
      activity: 'FileDownloaded',
      actor: 'grady.archie@contoso.com',
      target: '/personal/grady_archie/Documents/FY26-Forecast.xlsx',
      result: 'logged',
      ipAddress: '203.0.113.90',
    },
    {
      id: 'purview:demo-9',
      timestamp: new Date(now - 22 * HOUR).toISOString(),
      source: 'purview',
      service: 'purview',
      rawService: 'SecurityComplianceCenter',
      category: 'DLP',
      activity: 'DLPRuleMatch',
      actor: 'System',
      target: 'Credit Card Numbers – External SharePoint Link',
      result: 'logged',
    },
    {
      id: 'entra:demo-10',
      timestamp: new Date(now - 31 * HOUR).toISOString(),
      source: 'entra',
      service: 'intune',
      rawService: 'Intune',
      category: 'DeviceCompliance',
      activity: 'Patch DeviceCompliancePolicy',
      actor: 'intune.admin@contoso.com',
      target: 'Windows 11 Corporate Baseline v2.4',
      result: 'success',
      ipAddress: '198.51.100.33',
    },
    {
      id: 'purview:demo-11',
      timestamp: new Date(now - 46 * HOUR).toISOString(),
      source: 'purview',
      service: 'defender',
      rawService: 'ThreatIntelligence',
      category: 'Quarantine',
      activity: 'QuarantineReleaseMessage',
      actor: 'soc.analyst@contoso.com',
      target: 'statement@trusted-partner.example',
      result: 'logged',
      ipAddress: '198.51.100.44',
    },
    {
      id: 'entra:demo-12',
      timestamp: new Date(now - 62 * HOUR).toISOString(),
      source: 'entra',
      service: 'entra',
      rawService: 'Core Directory',
      category: 'UserManagement',
      activity: 'Reset user password',
      actor: 'temp.helpdesk@contoso.com',
      target: 'nestor.wilke@contoso.com',
      result: 'failure',
      ipAddress: '198.51.100.89',
    },
    {
      id: 'purview:demo-13',
      timestamp: new Date(now - 96 * HOUR).toISOString(),
      source: 'purview',
      service: 'exchange',
      rawService: 'Exchange',
      category: 'MailboxAudit',
      activity: 'New-InboxRule',
      actor: 'diego.siciliani@contoso.com',
      target: 'Auto-file Vendor Invoices',
      result: 'logged',
      ipAddress: '203.0.113.104',
    },
    {
      id: 'purview:demo-14',
      timestamp: new Date(now - 132 * HOUR).toISOString(),
      source: 'purview',
      service: 'purview',
      rawService: 'SecurityComplianceCenter',
      category: 'eDiscovery',
      activity: 'SearchExported',
      actor: 'legal.ops@contoso.com',
      target: '2026-Q1 Vendor Contract Dispute',
      result: 'logged',
      ipAddress: '198.51.100.61',
    },
  ];
}

let lastCollectedAt = new Date().toISOString();

function getSnapshots(): ServiceSnapshot[] {
  return buildDemoSnapshots(lastCollectedAt);
}

export const mockClient: DashboardClient = {
  isDemo: true,

  async getOverview(): Promise<OverviewPayload> {
    return { services: getSnapshots(), insights: demoCorrelatedInsights };
  },

  async getService(key: ServiceKey): Promise<ServiceSnapshot> {
    const snapshot = getSnapshots().find((s) => s.service === key);
    if (!snapshot) throw new Error(`No demo data for service: ${key}`);
    return snapshot;
  },

  async refreshAll() {
    await sleep(300);
    lastCollectedAt = new Date().toISOString();
  },

  async refreshService(_key: ServiceKey) {
    await sleep(250);
    lastCollectedAt = new Date().toISOString();
  },

  async getAuditLogs(hours: AuditHours, refresh = false): Promise<AuditLogsPayload> {
    if (refresh) await sleep(250);
    const cutoff = Date.now() - hours * HOUR;
    const entries = buildDemoAuditEntries().filter((e) => Date.parse(e.timestamp) >= cutoff);
    const entraCount = entries.filter((e) => e.source === 'entra').length;
    const purviewCount = entries.filter((e) => e.source === 'purview').length;
    return {
      hours,
      collectedAt: new Date().toISOString(),
      sources: {
        entra: { state: 'ready', count: entraCount },
        purview: { state: 'ready', count: purviewCount },
      },
      entries,
    };
  },

  async lookupDelivery(input: DeliveryInput): Promise<DeliveryResult> {
    await sleep(300);
    const msg = input.messageId.toLowerCase();
    const rcpt = input.recipient.toLowerCase();
    if (msg.includes('missing') || rcpt.includes('notfound')) {
      return { state: 'notFound' };
    }
    const observedAt = new Date(
      Math.min(Date.parse(input.end), Math.max(Date.parse(input.start), Date.parse(input.end) - 12 * 60_000)),
    ).toISOString();
    if (msg.includes('phish') || msg.includes('malware') || msg.includes('block')) {
      return { state: 'matched', observedAt, defenderAction: 'Blocked' };
    }
    if (msg.includes('spam') || msg.includes('junk')) {
      return { state: 'matched', observedAt, defenderAction: 'Junked' };
    }
    return { state: 'matched', observedAt, defenderAction: 'Delivered' };
  },
};
