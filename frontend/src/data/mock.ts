import {
  calibrate,
  inCalibration,
  KPI_ACTIONS,
  type AuditHours,
  type AuditLogEntry,
  type AuditLogsPayload,
  type CorrelatedInsight,
  type DeliveryInput,
  type DeliveryResult,
  type DetailListKey,
  type DetailListPage,
  type DetailListQuery,
  type EntityDetail,
  type OverviewPayload,
  type ServiceChart,
  type ServiceKey,
  type ServiceSnapshot,
} from '@hub/shared';
import type { DashboardClient } from './client';
import { demoConfiguration } from './demoExchange';
import { DEMO_NO_MFA, DEMO_QUARANTINED, demoCount, demoItem, demoList } from './demoLists';
import { DEMO_ASSIGNED, demoChanges, demoSaveCapacity, demoSaveChange, demoStorage, SITE_STORAGE_TB as STORAGE_DAYS, withDemoRecords } from './demoOperator';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const isoAgo = (ms: number) => new Date(Date.now() - ms).toISOString();
const isoAhead = (ms: number) => new Date(Date.now() + ms).toISOString();
const dateAgo = (days: number) => isoAgo(days * DAY).slice(0, 10);
const shortDateAgo = (days: number) =>
  new Date(Date.now() - days * DAY).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
/** Start of the quarter hour that is `n` quarters before the last one that collection reads. */
const QUARTER = 15 * 60_000;
const quarterAgo = (n: number) => new Date((Math.floor(Date.now() / QUARTER) - 1 - n) * QUARTER).toISOString();
/** The registration report leaves out the 88 disabled users. */
const DEMO_MFA = { total: 1394, registered: 1394 - DEMO_NO_MFA.total, capable: 1371 };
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

  return [
    {
      id: 'defender-email-threats-30d',
      kind: 'timeseries',
      variant: 'line',
      title: 'Daily email threat detections (30 days)',
      subtitle: 'Click legend items to isolate specific threat verdicts from EmailEvents',
      unit: 'emails',
      series: [
        { key: 'SPAM', label: 'SPAM', tone: 'info' },
        { key: 'HSPM', label: 'HSPM', tone: 'warning' },
        { key: 'PHISH', label: 'PHISH', tone: 'purple' },
        { key: 'HPHISH', label: 'HPHISH', tone: 'danger' },
        { key: 'MALWARE', label: 'MALWARE', tone: 'primary' },
        { key: 'SPOOF', label: 'SPOOF', tone: 'teal' },
      ],
      points: spam.map((_, i) => ({
        label: shortDateAgo(29 - i),
        values: {
          SPAM: spam[i],
          HSPM: hspm[i],
          PHISH: phish[i],
          HPHISH: hphish[i],
          MALWARE: malware[i],
          SPOOF: spoof[i],
        },
      })),
    },
    {
      id: 'defender-quarantined-30d',
      kind: 'timeseries',
      variant: 'area',
      compact: true,
      title: 'Emails last seen in quarantine (30 days)',
      subtitle: 'By delivery day, from the latest recorded location',
      unit: 'emails',
      series: [{ key: 'QUARANTINED', label: 'Quarantined', tone: 'warning' }],
      points: DEMO_QUARANTINED.map((q, i) => ({
        label: shortDateAgo(29 - i),
        values: { QUARANTINED: q },
      })),
    },
    {
      id: 'defender-severity-breakdown',
      kind: 'grouped-bars',
      title: 'Open incidents and Office 365 alerts by severity',
      subtitle: 'An alert can belong to an incident, so the two are not added up',
      series: [
        { key: 'incidents', label: 'Incidents', tone: 'danger' },
        { key: 'alerts', label: 'Office 365 alerts', tone: 'info' },
      ],
      items: [
        { label: 'High', values: { incidents: 2, alerts: 1 } },
        { label: 'Medium', values: { incidents: 1, alerts: 3 } },
        { label: 'Low', values: { incidents: 0, alerts: 0 } },
        { label: 'Informational', values: { incidents: 0, alerts: 0 } },
      ],
    },
  ];
}

function buildEntraSignInTrend(): ServiceChart {
  const rates = [3.1, 2.8, 3.4, 2.6, 2.9, 3.5, 3.2, 2.7, 3.3, 3.6, 3.1, 2.9, 3.4, 3.8, 3.3, 3, 3.5, 3.7, 4.1, 4.4, 5.2, 6.8, 12.6, 11.2];
  return {
    id: 'entra-signin-failure-trend',
    kind: 'timeseries',
    variant: 'line',
    compact: true,
    title: 'Interactive sign-in failure rate (UTC)',
    subtitle: '15-minute failure rate across eligible apps vs. historical baseline',
    unit: '%',
    referenceLine: { value: 3.4, label: '28d avg (3.4%)' },
    series: [{ key: 'failureRate', label: 'Failure rate', tone: 'warning' }],
    points: rates.map((failureRate, i) => ({ label: quarterAgo(rates.length - i).slice(11, 16), values: { failureRate } })),
  };
}

/** Total site storage per day, oldest first. The trend chart and the storage KPI both use it. */
const SITE_STORAGE_TB = STORAGE_DAYS.slice(-14);

function buildDemoSnapshots(collectedAt: string): ServiceSnapshot[] {
  const demoBlocked = `Observed Conditional Access failures matched 9/19 identifiable noncompliant devices (96/96 quarters in the 24h to ${quarterAgo(0)}).`;
  const reportAsOf = isoAgo(4 * HOUR);

  return [
    {
      service: 'entra',
      collectedAt,
      kpis: [
        {
          label: 'Total users',
          listKey: 'users-all',
          value: '1482',
          status: 'in',
          statusText: 'Inventory',
          hint: '1394 enabled · Includes guests',
          overview: true,
        },
        {
          label: 'Active users',
          listKey: 'users-active-90',
          value: '1246',
          status: 'in',
          statusText: '90 days',
          hint: 'Enabled with a successful sign-in · 76 unknown',
          overview: true,
          activityCounts: { 30: 1184, 90: 1246, 180: 1318 },
        },
        {
          label: 'Disabled users',
          listKey: 'users-disabled',
          value: '88',
          status: 'in',
          statusText: 'Inventory',
          hint: 'Accounts with sign-in disabled',
          overview: true,
        },
        {
          label: 'Guest users',
          listKey: 'users-guest',
          value: '142',
          status: 'in',
          statusText: 'Inventory',
          hint: 'Guest accounts, enabled or disabled',
          overview: true,
        },
        {
          label: 'High-risk users',
          listKey: 'users-high-risk',
          value: '2',
          status: 'cr',
          statusText: 'Investigate',
          hint: 'At risk and unresolved',
        },
        {
          label: 'Administrators without MFA capability',
          listKey: 'admins-without-mfa-capability',
          value: String(DEMO_NO_MFA.admins),
          status: 'cr',
          statusText: 'Act now',
          hint: 'Of 21 administrators in the registration report. Capable means registered with a method that the tenant allows.',
          action: KPI_ACTIONS.adminMfa,
        },
        {
          label: 'Users without MFA',
          value: String(DEMO_NO_MFA.total),
          status: 'cr',
          statusText: `${DEMO_NO_MFA.admins} admins`,
          listKey: 'users-without-mfa',
          hint: `No MFA method registered, of ${DEMO_MFA.total} enabled users in the registration report`,
        },
        {
          label: 'Expired app credentials',
          listKey: 'credentials-expired',
          value: '1',
          status: 'cr',
          statusText: 'Replace',
          hint: 'Secrets and certificates that no longer work',
        },
        {
          label: 'App credentials expiring in 30 days',
          listKey: 'credentials-expiring',
          value: '4',
          status: 'in',
          statusText: 'Info',
          hint: 'Secrets and certificates that still work today. Some apps already have a newer one.',
        },
        {
          label: 'Apps approaching credential expiry',
          listKey: 'apps-expiring',
          value: String(demoCount('apps-expiring')),
          status: 'cr',
          statusText: '1 within 7 days',
          hint: 'Apps whose last valid secret or certificate expires within 30 days. Critical within 7 days. Federated credentials are not checked.',
          action: KPI_ACTIONS.appExpiry,
        },
      ],
      findings: [
        {
          evidence: {
            id: 'I02',
            title: 'Interactive sign-in failure clusters',
            state: 'ready',
            asOf: quarterAgo(0),
            coverage: '9/9 eligible app-window pairs compared; 0 app windows missing user IDs; CA policy details available.',
            confidence: 'medium',
            status: 'wn',
            detail: '2 app/error clusters in the last measured hour. Each needs ≥100 attempts, ≥10 affected users and ≥2× the 28-day same-hour rate in both 15-minute windows.',
            action: 'Review these apps and error codes in Entra sign-in logs.',
          },
          kpis: [{
            label: 'Sign-in failure clusters, last hour',
            value: '2',
            status: 'wn',
            statusText: 'Review',
            hint: '2 app/error clusters in the last measured hour. Each needs ≥100 attempts, ≥10 affected users and ≥2× the 28-day same-hour rate in both 15-minute windows.',
          }, {
            label: 'Apps with enough sign-ins to detect clusters',
            value: '3 of 41',
            status: 'in',
            statusText: 'Coverage',
            hint: 'Apps with at least 100 interactive attempts in two consecutive 15-minute windows of the last measured hour. Failures in other apps are not evaluated.',
          }],
          tables: [{
            title: 'Sustained failures by application and error',
            columns: ['Application ID', 'Error', 'Start (UTC)', 'Users/attempts 1', 'Users/attempts 2', 'Rates 1 / 2', 'Baseline 1 / 2'],
            rows: [
              ['6f1d2c84-3b7a-4e59-9c02-5a8e7d41b390', '53003', quarterAgo(2), '34/212', '31/205', '16.04% / 15.12%', '3.10% / 3.30%'],
              ['b27e90a5-81cc-4d36-a4f7-0e63c95d218b', '50078', quarterAgo(2), '14/120', '12/118', '11.67% / 10.17%', '2.40% / 2.60%'],
            ],
          }],
        },
      ],
      posture: [
        {
          id: 'mfaReadiness',
          title: 'MFA registration and capability',
          refs: ['CIS.M365.5.2.3.4'],
          permissions: ['AuditLog.Read.All'],
          status: 'cr',
          state: 'ready',
          detail: `${DEMO_MFA.capable}/${DEMO_MFA.total} MFA capable; ${DEMO_MFA.registered} registered, ${DEMO_MFA.registered - DEMO_MFA.capable} registered but not capable. ${DEMO_NO_MFA.admins} admins not capable.`,
          coverage: 'Registration report including guests; excludes disabled users. Capability is not MFA enforcement.',
          action: 'Prioritize admins, then compare registered methods with allowed methods and check guest home-tenant MFA.',
        },
        {
          id: 'riskyUsers',
          title: 'Unresolved risky users',
          refs: ['MT.1260', 'MT.1261'],
          permissions: ['IdentityRiskyUser.Read.All'],
          status: 'cr',
          state: 'ready',
          detail: '2 unresolved: 2 high, 0 medium, 0 other or hidden. 0 confirmed compromised.',
          coverage: '6 ID Protection records; 0 unknown states. 0 deleted users excluded.',
          action: 'Investigate confirmed compromises and high risk first in Entra ID Protection. Contain affected identities before dismissing risk.',
        },
        {
          id: 'appRegistrations',
          title: 'App credentials, implicit grants and ownership',
          refs: ['MT.1057', 'MT.1198', 'MT.1199', 'MT.1289', 'ZTA.21867'],
          permissions: ['Application.Read.All'],
          status: 'wn',
          state: 'ready',
          beyondKpi: true,
          detail: 'Expired credentials: 1; expiring within 30 days: 4; active certificates valid over 365 days: 2. Secrets: 26; apps allowing implicit access tokens: 1; ownerless apps: 2.',
          coverage: '31 registrations; 0 unknown credential dates or grant settings. Counts can overlap.',
          action: 'Review owners and expiry in App registrations. Rotate expiring credentials, replace secrets with federation and use authorization code with PKCE.',
          table: {
            title: 'App registrations to review (up to 8)',
            columns: ['App object ID', 'Review'],
            rows: [
              ['0c5d1f0e-6a1b-4c86-9a53-2f6f0f1b7a11', 'Client secret, Expired'],
              ['1b7e42c9-08d4-4f0a-8f5c-77c1d0a9e522', 'Client secret, Expires within 30 days'],
              ['2f90ab36-5c1e-4b7d-a0e4-91d3c6b8f433', 'Client secret, Expires within 30 days'],
              ['3a61cd57-e2f8-49c3-b6d7-a4e5f7092844', 'Expires within 30 days, Long-lived certificate'],
              ['4d82ef78-b3a9-4de5-87f1-b5f608193955', 'Client secret, Expires within 30 days'],
              ['5e93f089-c4ba-4ef6-9802-c607192a4a66', 'No owner, Client secret'],
              ['6fa4019a-d5cb-4f07-a913-d718203b5b77', 'No owner, Implicit access tokens'],
              ['70b512ab-e6dc-4018-ba24-e829314c6c88', 'Long-lived certificate'],
            ],
          },
        },
      ],
      tables: [],
      charts: [
        buildEntraSignInTrend(),
        {
          id: 'entra-credential-expiry',
          kind: 'bars',
          orientation: 'vertical',
          compact: true,
          title: 'App credential expiry timeline',
          subtitle: '34 secrets and certificates across 31 app registrations',
          items: [
            { label: 'Expired', value: 1, tone: 'danger' },
            { label: '1–7d', value: 1, tone: 'danger' },
            { label: '8–30d', value: 3, tone: 'warning' },
            { label: '31–90d', value: 5, tone: 'info' },
            { label: '>90d', value: 24, tone: 'success' },
          ],
        },
        {
          id: 'entra-directory-breakdown',
          kind: 'progress',
          title: 'Directory & MFA coverage',
          subtitle: 'Accounts: share of 1,482 in Entra ID · MFA: share of 1,394 enabled users in the registration report',
          items: [
            { label: 'Active users (30d)', value: 1184, max: 1482, valueText: '1184 / 1482 (80%)', tone: 'success' },
            { label: 'Active users (90d)', value: 1246, max: 1482, valueText: '1246 / 1482 (84%)', tone: 'primary' },
            { label: 'Disabled accounts', value: 88, max: 1482, valueText: '88 (6%)', tone: 'muted' },
            { label: 'Guest accounts', value: 142, max: 1482, valueText: '142 (10%)', tone: 'info' },
            { label: 'MFA registered', value: DEMO_MFA.registered, max: DEMO_MFA.total, valueText: `${DEMO_MFA.registered} / ${DEMO_MFA.total} (99%)`, tone: 'danger', detail: `${DEMO_NO_MFA.total} missing (${DEMO_NO_MFA.admins} admins)` },
            { label: 'MFA capable', value: DEMO_MFA.capable, max: DEMO_MFA.total, valueText: `${DEMO_MFA.capable} / ${DEMO_MFA.total} (98%)`, tone: 'warning', detail: 'Registered with a method that the tenant allows' },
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
          label: 'Unassigned high-severity incidents',
          listKey: 'incidents-unassigned',
          value: '1',
          status: 'cr',
          statusText: 'Assign',
          hint: 'Open, high severity, without an assignee and created at least 30 minutes ago.',
          action: KPI_ACTIONS.incidents,
        },
        {
          label: 'Open incidents',
          listKey: 'incidents-open',
          value: '3',
          status: 'wn',
          statusText: '1 below high',
          hint: 'Active, in progress or awaiting action across Defender XDR.',
        },
        {
          label: 'High-severity incidents',
          listKey: 'incidents-high',
          value: '2',
          status: 'cr',
          statusText: 'Investigate',
          hint: 'Triage these first.',
        },
        {
          label: 'Open Defender for Office 365 alerts',
          listKey: 'mail-alerts-open',
          value: '4',
          status: 'wn',
          statusText: 'Review',
          hint: 'Unresolved alerts from Defender for Office 365.',
        },
        {
          label: 'Potential malicious inbox exposure',
          listKey: 'emails-inbox-threats',
          value: String(demoCount('emails-inbox-threats')),
          status: 'wn',
          statusText: 'Investigate',
          hint: 'Of 6,412 inbound deliveries in the last 24 hours: malware or high-confidence phishing last seen in the Inbox. Phishing simulations are left out.',
          action: KPI_ACTIONS.inbox,
        },
        {
          label: 'Emails last seen in quarantine',
          listKey: 'emails-quarantined',
          value: '518',
          status: 'in',
          statusText: '30 days',
          hint: 'Emails from the last 30 days whose latest recorded location is quarantine (EmailEvents). These are not release requests.',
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
              ['high', '2', '1', '1', '28h'],
              ['medium', '1', '0', '0', '11h'],
            ],
          },
        },
        {
          id: 'defenderAlerts',
          title: 'Open Defender alerts: age and assignment',
          refs: ['ZTA.41121'],
          permissions: ['SecurityAlert.Read.All'],
          status: 'cr',
          state: 'ready',
          detail: 'Open alerts: 4; 2 unassigned; 3 at least 24h old.',
          coverage: 'All retained open items across Defender services, without DLP alerts, which have a check under Purview. Age is since creation; 24h is a review threshold.',
          action: 'Assign owners in Defender and review the oldest high-severity alerts first.',
          table: {
            title: 'Open alerts by severity',
            columns: ['Severity', 'Open', 'Unassigned', '≥24h', 'Oldest'],
            rows: [
              ['high', '1', '0', '1', '26h'],
              ['medium', '3', '2', '2', '50h'],
            ],
          },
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
              ['aad_blocklegacyauth', '0', '8'],
              ['mdo_safeattachments', '4', '10'],
              ['mdo_antiphish_impersonation', '3', '8'],
              ['aad_admin_consent_workflow', '0', '4'],
              ['exo_mailboxaudit', '1', '5'],
              ['mip_sensitivitylabels', '2', '5'],
              ['spo_idle_session_timeout', '0', '1'],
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
      tables: [],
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
          listKey: 'mailboxes-near-quota',
          value: '7', // The limit card judges all of these, so this one only lists them.
          status: 'in',
          statusText: '2 at limit',
          hint: 'Measured 1324/1324. A full quota blocks new content or mail',
        },
        {
          label: 'Inactive mailboxes, 90 days',
          listKey: 'mailboxes-inactive',
          value: '43',
          status: 'in',
          statusText: 'Info',
          hint: '186.4 GB held by inactive mailboxes',
        },
        {
          label: 'Total storage used',
          value: '14.6 TB',
          status: 'in',
          statusText: 'Info',
          hint: 'Across 1324 mailboxes',
        },
      ],
      findings: [
        {
          evidence: {
            id: 'I14',
            title: 'Primary mailbox capacity forecast',
            state: 'ready',
            asOf: reportAsOf,
            coverage: '1324/1324 usable rows; 1324 with ≥10 dates in 14 days',
            confidence: 'medium',
            status: 'cr',
            detail: '5 at a threshold or estimated within 30 days. 612 projected using positive median daily growth. Primary only; estimates are not outage dates.',
            action: 'Review primary usage and quotas with mailbox owners.',
          },
          kpis: [{
            label: 'Mailboxes approaching enforced limits',
            listKey: 'mailboxes-near-limit',
            value: '3',
            status: 'cr',
            statusText: '2 at limit',
            hint: `Send limit within 7 days or receive limit within 3 days, or already reached. Estimated from usage history up to the ${reportAsOf.slice(0, 10)} report.`,
            action: KPI_ACTIONS.mailboxes,
          }],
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
          coverage: 'EmailEvents by envelope sender domain, seven closed UTC days. Not the rolling 24-hour Exchange recipient limit.',
          action: 'Use a verified custom domain for routine outbound mail and review sending volume in Exchange.',
          table: {
            title: 'Outbound recipient events',
            columns: ['UTC day', 'Highest .onmicrosoft.com domain count', 'All outbound'],
            rows: [
              [dateAgo(1), '14', '6840'],
              [dateAgo(2), '9', '7112'],
              [dateAgo(3), '11', '6590'],
              [dateAgo(4), '8', '6904'],
              [dateAgo(5), '12', '7020'],
              [dateAgo(6), '3', '1310'],
              [dateAgo(7), '2', '1184'],
            ],
          },
        },
      ],
      tables: [],
      charts: [
        {
          id: 'exchange-quota-distribution',
          kind: 'bars',
          orientation: 'vertical',
          title: 'Mailboxes quota utilization',
          subtitle: 'Distribution across 1,324 measured mailboxes',
          items: [
            { label: '<50%', value: 1126, tone: 'success' },
            { label: '50–74%', value: 148, tone: 'info' },
            { label: '75–89%', value: 43, tone: 'primary' },
            { label: '90–99%', value: 5, tone: 'warning' },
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
          listKey: 'sites-all',
          value: '418',
          status: 'in',
          statusText: 'Inventory',
          hint: 'Live SharePoint inventory (excludes personal OneDrive sites)',
          overview: true,
        },
        {
          label: 'Active sites',
          listKey: 'sites-active-90',
          value: '302',
          status: 'in',
          statusText: '90 days',
          hint: `Live inventory + ${dateAgo(1)} usage report · 0 unknown`,
          overview: true,
          activityCounts: { 30: 248, 90: 302, 180: 356 },
        },
        {
          label: 'Inactive sites',
          listKey: 'sites-inactive-90',
          value: '116',
          status: 'in',
          statusText: '90 days',
          hint: `Live inventory + ${dateAgo(1)} usage report · 0 unknown`,
          overview: true,
          activityCounts: { 30: 170, 90: 116, 180: 62 },
        },
        {
          label: 'Sites at 90% of reported allocation or more',
          listKey: 'sites-near-allocation',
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
          label: 'Workspaces without resilient ownership',
          listKey: 'sites-weak-ownership',
          value: String(demoCount('sites-weak-ownership')),
          status: 'wn',
          statusText: `${demoCount('sites-weak-ownership', 'none')} no owner`,
          hint: 'Group sites without a team with no enabled internal owner in daily checks, or only one for 7 days. Guests, disabled accounts and apps do not count as owners.',
          action: KPI_ACTIONS.ownership,
        },
        {
          label: 'Dormant workspaces with guests',
          listKey: 'sites-dormant-guests',
          value: String(demoCount('sites-dormant-guests')),
          status: 'cr',
          statusText: `${demoCount('sites-dormant-guests', 'long')} over 180 days`,
          hint: 'Group sites without a team that have direct guests and no SharePoint activity for at least 90 days, in checks a week apart.',
          action: KPI_ACTIONS.dormant,
        },
        {
          label: 'Tenant external sharing',
          value: 'New guests',
          status: 'in',
          statusText: 'Tenant setting',
          hint: 'New and existing guests, no Anyone links',
        },
      ],
      findings: [
        {
          evidence: {
            id: 'I06',
            title: 'SharePoint site storage growth',
            state: 'ready',
            asOf: reportAsOf,
            coverage: '418/418 usable rows; 418 with ≥10 dates in 14 days',
            confidence: 'medium',
            status: 'wn',
            detail: '5 at a threshold or estimated within 30 days of the report. 203 projected using positive median daily growth. Reported allocation only; enforcement and tenant pool are unknown.',
            action: 'Review site growth and verify allocation settings.',
          },
          kpis: [
            {
              label: 'Sites reaching allocation within 30 days',
              listKey: 'sites-to-review',
              value: '5',
              status: 'wn',
              statusText: 'Review',
              hint: '5 at a threshold or estimated within 30 days of the report. 203 projected using positive median daily growth. Reported allocation only; enforcement and tenant pool are unknown.',
            },
            {
              label: 'Storage added, 14 days',
              value: `${((SITE_STORAGE_TB[SITE_STORAGE_TB.length - 1] - SITE_STORAGE_TB[0]) * 1024).toFixed(1)} GB`,
              status: 'in',
              statusText: 'Info',
              hint: `Change in total storage across tracked sites from ${dateAgo(13)} to ${dateAgo(0)}.`,
            },
          ],
          tables: [],
        },
        {
          evidence: {
            id: 'I26',
            title: 'Group sites without a visible user owner',
            state: 'ready',
            asOf: isoAgo(35 * 60_000),
            coverage: '112 of 112 groups checked · 0 without a mapped root site · 184 teams reported on the Teams page',
            confidence: 'medium',
            status: OWNERLESS_CARD.status,
            detail: '3 mapped sites have no user listed among group owners.',
            action: 'Review the connected group. This does not establish site admin or service-principal ownership.',
          },
          kpis: [{
            label: 'Group sites without an owner',
            listKey: 'sites-ownerless',
            value: '3',
            ...OWNERLESS_CARD,
            hint: 'Checked 112 mapped Microsoft 365 group sites for a user among the group owners. Teams are counted on the Teams page.',
          }],
          tables: [],
        },
      ],
      posture: [
        {
          id: 'sharingControls',
          title: 'SharePoint external sharing controls',
          refs: ['CIS.M365.7.2.1', 'CIS.M365.7.2.3', 'CIS.M365.7.2.5', 'CIS.M365.7.2.6', 'CISA.MS.SHAREPOINT.1.1'],
          permissions: ['SharePointTenantSettings.Read.All'],
          status: 'wn',
          state: 'ready',
          detail: 'Users can invite new guests. No restrictions on partner domains.',
          coverage: 'SharePoint tenant defaults only, not site or OneDrive permissions',
          action: 'Review authentication and sharing defaults against the approved partner policy before restricting access.',
        },
      ],
      tables: [],
      charts: [
        {
          id: 'sharepoint-top-sites',
          kind: 'progress',
          title: 'Largest sites by reported allocation',
          subtitle: 'Top SharePoint sites by storage consumed',
          items: [
            { label: '/sites/MediaAssets', value: 4.2, max: 4.2, valueText: '4.2 TB (100%)', tone: 'danger', detail: 'Allocated 4.2 TB' },
            { label: '/sites/ProductEngineering', value: 3.1, max: 3.3, valueText: '3.1 TB (94%)', tone: 'warning', detail: 'Allocated 3.3 TB' },
            { label: '/sites/CustomerMigrations', value: 1.82, max: 2, valueText: '1.8 TB (91%)', tone: 'warning', detail: 'Allocated 2.0 TB' },
            { label: '/sites/BrandDesign', value: 1.4, max: 1.67, valueText: '1.4 TB (84%)', tone: 'warning', detail: 'Allocated 1.7 TB' },
            { label: '/sites/FieldOperations', value: 1.1, max: 1.4, valueText: '1.1 TB (79%)', tone: 'primary', detail: 'Allocated 1.4 TB' },
            { label: '/sites/LegalDiscovery', value: 0.92, max: 1.26, valueText: '942.1 GB (73%)', tone: 'primary', detail: 'Allocated 1.3 TB' },
            { label: '/sites/Training2003', value: 0.63, max: 1, valueText: '645.1 GB (63%)', tone: 'primary', detail: 'Allocated 1.0 TB' },
            { label: '/sites/Partners2003', value: 0.5, max: 1, valueText: '512.0 GB (50%)', tone: 'primary', detail: 'Allocated 1.0 TB' },
          ],
        },
        {
          id: 'capacity-trend-sharepoint',
          kind: 'timeseries',
          variant: 'area',
          title: 'SharePoint storage trend (14 days)',
          subtitle: 'Observed daily total storage across tracked usage reports',
          unit: 'GB',
          series: [{ key: 'usedGb', label: 'Storage used', tone: 'primary' }],
          points: SITE_STORAGE_TB.map((tb, i) => ({
            label: shortDateAgo(13 - i),
            values: { usedGb: Number((tb * 1024).toFixed(1)) },
          })),
        },
      ],
    },

    {
      service: 'onedrive',
      collectedAt,
      kpis: [
        {
          label: 'Accounts at 90% of quota or more',
          listKey: 'drives-near-quota',
          value: '2',
          status: 'wn',
          statusText: '0 at limit',
          hint: 'Measured 1290/1290. A full quota blocks new content or mail',
        },
        {
          label: 'Inactive accounts, 90 days',
          listKey: 'drives-inactive',
          value: '68',
          status: 'in',
          statusText: 'Info',
          hint: '412.8 GB held by inactive accounts',
        },
        {
          label: 'Total storage used',
          value: '22.4 TB',
          status: 'in',
          statusText: 'Info',
          hint: 'Across 1290 accounts',
        },
      ],
      tables: [],
      charts: [
        {
          id: 'onedrive-storage-activity',
          kind: 'progress',
          title: 'Storage held by active and inactive accounts',
          subtitle: 'Inactive means no activity for more than 90 days',
          items: [
            { label: 'Held by active accounts', value: 21.99, max: 22.4, valueText: '22.0 TB (98%)', tone: 'primary', detail: '1222 accounts' },
            { label: 'Held by inactive accounts', value: 0.41, max: 22.4, valueText: '412.8 GB (2%)', tone: 'warning', detail: '68 accounts' },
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
          listKey: 'teams-all',
          value: '184',
          status: 'in',
          statusText: 'Inventory',
          hint: 'Current Microsoft Teams inventory',
          overview: true,
        },
        {
          label: 'Active teams',
          listKey: 'teams-active-90',
          value: '138',
          status: 'in',
          statusText: '90 days',
          hint: `As of ${dateAgo(1)} · 0 unknown`,
          overview: true,
          activityCounts: { 30: 119, 90: 138, 180: 162 },
        },
        {
          label: 'Inactive teams',
          listKey: 'teams-inactive-90',
          value: '46',
          status: 'in',
          statusText: '90 days',
          hint: `As of ${dateAgo(1)} · 0 unknown`,
          overview: true,
          activityCounts: { 30: 65, 90: 46, 180: 22 },
        },
        {
          label: 'Teams without an owner',
          listKey: 'teams-ownerless',
          value: '5',
          ...OWNERLESS_CARD,
          hint: 'Checked 184 of 184 teams',
        },
        {
          label: 'Workspaces without resilient ownership',
          listKey: 'teams-weak-ownership',
          value: String(demoCount('teams-weak-ownership')),
          status: 'wn',
          statusText: `${demoCount('teams-weak-ownership', 'none')} no owner`,
          hint: 'Teams with no enabled internal owner in daily checks, or only one for 7 days. Guests, disabled accounts and apps do not count as owners.',
          action: KPI_ACTIONS.ownership,
        },
        {
          label: 'Dormant workspaces with guests',
          listKey: 'teams-dormant-guests',
          value: String(demoCount('teams-dormant-guests')),
          status: 'cr',
          statusText: `${demoCount('teams-dormant-guests', 'long')} over 180 days`,
          hint: 'Teams with direct guests and no activity in Teams or SharePoint for at least 90 days, in checks a week apart.',
          action: KPI_ACTIONS.dormant,
        },
        {
          label: 'Public teams',
          listKey: 'teams-public',
          value: '29',
          status: 'in',
          statusText: 'Info',
          hint: 'Anyone in the organization can join',
        },
        {
          label: 'Teams with guests',
          listKey: 'teams-guests',
          value: '24',
          status: 'in',
          statusText: 'Info',
          hint: 'External members can read and post',
        },
        {
          label: 'Teams with shared channels',
          listKey: 'teams-shared',
          value: '8',
          status: 'in',
          statusText: 'Info',
          hint: 'Cross-tenant access settings apply',
        },
        {
          label: 'Custom apps awaiting approval',
          listKey: 'teams-apps-pending',
          value: '2',
          status: 'wn',
          statusText: 'Queue',
          hint: 'Submitted for admin review',
        },
      ],
      tables: [],
    },

    {
      service: 'intune',
      collectedAt,
      kpis: [
        {
          label: 'Non-compliant devices',
          listKey: 'devices-noncompliant',
          value: '19',
          status: 'wn',
          statusText: 'Review',
          hint: 'Of 1128 devices with a compliant or non-compliant result, whenever they last synced',
        },
        {
          label: 'Compliance grace expiring within 48 hours',
          listKey: 'devices-grace-expiring',
          value: '6',
          status: 'wn',
          statusText: '2 within 12h',
          hint: 'Devices that synced within 7 days. Warns from 5 devices.',
          action: KPI_ACTIONS.grace,
        },
        {
          label: 'Enrollment failure clusters',
          listKey: 'enrollment-failures',
          value: String(demoCount('enrollment-failures')),
          status: 'wn',
          statusText: 'Investigate',
          hint: 'Platform and failure category with at least 5 users in 24 hours and twice the 14-day median.',
          action: KPI_ACTIONS.enrollment,
        },
        {
          label: 'Apple push certificate expires in',
          value: '24 days',
          status: 'wn',
          statusText: 'Renew soon',
          hint: 'iOS and macOS management stops at expiry',
        },
      ],
      findings: [
        {
          evidence: {
            id: 'I07',
            title: 'Intune compliance regression',
            state: 'ready',
            asOf: isoAgo(22 * 60_000),
            coverage: '1030 eligible (synced within 24h), 104 stale, 8 unknown state or sync, 0 missing OS/version; 4/4 groups compared.',
            confidence: 'medium',
            status: 'wn',
            detail: `OS/version groups down at least 10 pp since ${isoAgo(52 * 60_000)}: 1.`,
            deviceContext: demoBlocked,
            auditContext: 'Recorded Intune changes between snapshots: 1. Timing does not establish deployment or causation.',
            action: 'Review device check-ins and compliance policies for the affected OS versions.',
          },
          kpis: [
            {
              label: 'OS versions with compliance drops',
              value: '1',
              status: 'wn',
              statusText: 'Review',
              hint: 'At least 10 percentage points down, with 30+ eligible devices in both snapshots.',
            },
            {
              label: 'Non-compliant devices with Conditional Access failures',
              value: '9',
              status: 'wn',
              statusText: '24 hours',
              hint: demoBlocked,
            },
          ],
          tables: [{
            title: 'Fresh device compliance by OS version',
            columns: ['OS', 'Version', 'Previous eligible', 'Eligible', 'Previous', 'Current', 'Change', 'Regression'],
            rows: [
              ['Windows', '10.0.22631', '45', '45', '84.4%', '73.3%', '-11.1 pp', 'Yes'],
              ['iOS', '17.4', '206', '206', '99.5%', '99.5%', '0.0 pp', 'No'],
              ['macOS', '14.3', '218', '218', '100.0%', '100.0%', '0.0 pp', 'No'],
              ['Windows', '10.0.26100', '561', '561', '100.0%', '100.0%', '0.0 pp', 'No'],
            ],
          }],
        },
      ],
      posture: [
        {
          id: 'deviceHealth',
          title: 'Device compliance and check-ins',
          refs: ['MT.1267', 'MP.NIS2.1048'],
          permissions: ['DeviceManagementManagedDevices.Read.All'],
          status: 'wn',
          state: 'ready',
          beyondKpi: true,
          detail: '19/1128 devices with a known state are non-compliant (1.68%; alert above 5%). 2 in conflict or error and 8 in a grace period. 14 last synced over 30 days ago; 0 missing or future check-ins.',
          coverage: '1142 managed devices; 14 without a compliant or non-compliant result. Conflict or error also alerts above 5% of devices.',
          action: 'Review affected states in Intune, sync inactive devices and confirm ownership before retiring them.',
        },
        {
          id: 'applePushCertificate',
          title: 'Apple push certificate expiry',
          refs: ['MT.1092'],
          permissions: ['DeviceManagementServiceConfig.Read.All'],
          status: 'wn',
          state: 'ready',
          detail: `APNs certificate expires on ${dateAgo(-24)} UTC.`,
          coverage: 'Intune APNs certificate. Warning within 30 days of expiry, critical within 7.',
          action: 'If managing Apple devices, renew the existing certificate with the original Apple account.',
        },
      ],
      tables: [],
      charts: [
        {
          id: 'intune-compliance-trend',
          kind: 'timeseries',
          variant: 'line',
          compact: true,
          title: 'Compliance rate of recently synced devices',
          subtitle: 'Devices synced within 24 hours of each daily snapshot',
          unit: '%',
          series: [{ key: 'compliancePct', label: 'Compliance', tone: 'success' }],
          points: [99.1, 99, 99.2, 99.1, 98.9, 99, 99.1, 99.2, 99.1, 99, 99.1, 99.2, 99.2, 98.7].map((compliancePct, i) => ({
            label: shortDateAgo(13 - i),
            values: { compliancePct },
          })),
        },
        {
          id: 'intune-sync-freshness',
          kind: 'bars',
          orientation: 'vertical',
          compact: true,
          title: 'Managed device sync freshness',
          subtitle: 'Time since last Intune check-in across managed devices',
          items: [
            { label: '<24h', value: 1038, tone: 'success' },
            { label: '1–7d', value: 74, tone: 'info' },
            { label: '7–30d', value: 16, tone: 'warning' },
            { label: '>30d', value: 14, tone: 'danger' },
          ],
        },
        {
          id: 'intune-os-compliance',
          kind: 'bars',
          orientation: 'horizontal',
          title: 'Device compliance by OS & version',
          subtitle: 'Devices synced in the last 24 hours (marker shows prior snapshot)',
          unit: '%',
          items: [
            { label: 'Windows 10.0.22631', value: 73.3, secondaryValue: 84.4, secondaryLabel: 'Previous', tone: 'danger', detail: '33/45 compliant · -11.1 pp' },
            { label: 'iOS 17.4', value: 99.5, secondaryValue: 99.5, secondaryLabel: 'Previous', tone: 'success', detail: '205/206 compliant · +0.0 pp' },
            { label: 'Windows 10.0.26100', value: 100, secondaryValue: 100, secondaryLabel: 'Previous', tone: 'success', detail: '561/561 compliant · +0.0 pp' },
            { label: 'macOS 14.3', value: 100, secondaryValue: 100, secondaryLabel: 'Previous', tone: 'success', detail: '218/218 compliant · +0.0 pp' },
          ],
        },
      ],
    },

    {
      service: 'purview',
      collectedAt,
      kpis: [
        {
          label: 'Unassigned high-severity DLP alerts',
          listKey: 'dlp-alerts-unassigned',
          value: '1',
          status: 'cr',
          statusText: 'Assign',
          hint: 'Open, high severity, without an assignee and created at least 4 hours ago.',
          action: KPI_ACTIONS.dlp,
        },
        {
          label: 'Open DLP alerts',
          listKey: 'dlp-alerts-open',
          value: '4',
          status: 'wn',
          statusText: '1 high',
          hint: 'All unresolved DLP alerts.',
        },
        {
          label: 'DLP alerts open over 3 days',
          listKey: 'dlp-alerts-stale',
          value: '1',
          status: 'in',
          statusText: 'Backlog',
          hint: 'Included in the open DLP alerts.',
        },
        {
          label: 'Open eDiscovery cases',
          listKey: 'cases-open',
          value: '3',
          status: 'in',
          statusText: 'Info',
          hint: 'Cases in the active state',
        },
        {
          label: 'eDiscovery cases open over a year',
          listKey: 'cases-old',
          value: '0',
          status: 'in',
          statusText: 'Governance',
          hint: 'Check that holds are still needed',
        },
      ],
      posture: [
        {
          id: 'dlpAlerts',
          title: 'Open DLP alerts: age and assignment',
          refs: [],
          permissions: ['SecurityAlert.Read.All'],
          status: 'cr',
          state: 'ready',
          detail: 'Open DLP alerts: 4; 3 unassigned; 3 at least 24h old.',
          coverage: 'All retained open DLP alerts. Age is since creation; 24h is a review threshold.',
          action: 'Assign owners in Purview and review the oldest high-severity DLP alerts first.',
          table: {
            title: 'Open DLP alerts by severity',
            columns: ['Severity', 'Open', 'Unassigned', '≥24h', 'Oldest'],
            rows: [
              ['high', '1', '1', '1', '50h'],
              ['medium', '1', '1', '1', '122h'],
              ['low', '2', '1', '1', '26h'],
            ],
          },
        },
      ],
      tables: [],
      charts: [
        {
          id: 'purview-dlp-severity',
          kind: 'bars',
          orientation: 'horizontal',
          title: 'Open DLP alerts by severity',
          subtitle: '4 unresolved alerts',
          items: [
            { label: 'High', value: 1, tone: 'danger' },
            { label: 'Medium', value: 1, tone: 'warning' },
            { label: 'Low', value: 2, tone: 'info' },
            { label: 'Informational', value: 0, tone: 'muted' },
          ],
        },
        {
          id: 'purview-dlp-backlog-age',
          kind: 'bars',
          orientation: 'vertical',
          title: 'Open DLP alert backlog age',
          subtitle: 'Days since creation for unresolved alerts',
          items: [
            { label: '<24h', value: 1, tone: 'info' },
            { label: '1–3d', value: 2, tone: 'primary' },
            { label: '3–7d', value: 1, tone: 'warning' },
            { label: '>7d', value: 0, tone: 'muted' },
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
          listKey: 'skus-low',
          value: '2',
          status: 'wn',
          statusText: 'Low',
          hint: 'Fewer than 5% of seats available, without over-assigned SKUs',
        },
        {
          label: 'Over-assigned SKUs',
          listKey: 'skus-over',
          value: '0',
          status: 'ok',
          statusText: 'Healthy',
          hint: 'Consumed units exceed enabled seats—onboarding and license errors',
        },
        {
          label: 'License assignment failures',
          listKey: 'license-errors',
          value: String(demoCount('license-errors')),
          status: 'wn',
          statusText: 'Fix',
          hint: 'Users with a failed license assignment for at least 60 minutes. Warns when 5 users have the same product and error.',
          action: KPI_ACTIONS.licenseErrors,
        },
      ],
      tables: [
        {
          title: 'Licenses by SKU',
          columns: ['SKU', 'Assigned', 'Available'],
          rows: [
            ['SPE_E5', '688 of 700', '12'],
            ['SPE_E3', '545 of 600', '55'],
            ['M365_COPILOT', '246 of 250', '4'],
            ['DEFENDER_ENDPOINT_P2', '189 of 200', '11'],
            ['TEAMS_ROOMS_PRO', '38 of 40', '2'],
            ['VISIO_PLAN2', '54 of 70', '16'],
            ['PROJECTPREMIUM', '36 of 50', '14'],
          ],
          rowStatuses: ['wn', undefined, 'wn', undefined, undefined, undefined, undefined],
        },
      ],
    },

    {
      service: 'health',
      collectedAt,
      kpis: [
        {
          label: 'Active incidents',
          listKey: 'health-incidents',
          value: '1',
          status: 'cr',
          statusText: 'Action needed',
          hint: 'Tenant-impacting service incidents',
        },
        {
          label: 'Workloads with open issues',
          listKey: 'health-workloads',
          value: '3',
          status: 'in',
          statusText: 'Info',
          hint: 'Services with an open incident or advisory, which have their own cards',
        },
        {
          label: 'Active advisories',
          listKey: 'health-advisories',
          value: '2',
          status: 'wn',
          statusText: 'Review',
          hint: 'Degradations that may affect users',
        },
        {
          label: 'Message center changes needing action',
          listKey: 'health-changes',
          value: '6',
          status: 'wn',
          statusText: '1 overdue',
          hint: 'Changes with an action-by date ahead or up to 30 days overdue',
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
            ['Microsoft Teams: Classic meeting add-in for Outlook stops loading', 'planForChange', isoAhead(9 * DAY).slice(0, 10), dateAgo(1)],
            ['Microsoft Teams: New default for meeting recording expiration', 'planForChange', isoAhead(12 * DAY).slice(0, 10), dateAgo(2)],
            ['Microsoft Teams: Enforcement of updated external access policies', 'planForChange', isoAhead(45 * DAY).slice(0, 10), dateAgo(2)],
            ['Microsoft Entra ID: Mandatory MFA for Microsoft 365 admin portals', 'preventOrFixIssue', isoAhead(19 * DAY).slice(0, 10), dateAgo(3)],
            ['Defender for Office 365: Expanded QR code phishing telemetry in EmailEvents', 'stayInformed', '—', dateAgo(4)],
            ['SharePoint Online: Retirement of SharePoint Add-ins', 'planForChange', dateAgo(6), dateAgo(20)],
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
            id: 'MC1049377',
            title: 'Microsoft Teams: Classic meeting add-in for Outlook stops loading',
            services: ['Microsoft Teams'],
            category: 'planForChange',
            severity: 'high',
            isMajorChange: true,
            actionRequiredByDateTime: isoAhead(9 * DAY),
            lastModifiedDateTime: isoAgo(1 * DAY),
            body: 'The classic Teams meeting add-in stops loading in Outlook after the action-by date.\n\nWhat you need to do:\n- Find devices that still have the classic add-in.\n- Deploy the current add-in before the action-by date.',
          },
          {
            id: DEMO_ASSIGNED,
            title: 'Microsoft Teams: New default for meeting recording expiration',
            services: ['Microsoft Teams', 'SharePoint Online'],
            category: 'planForChange',
            severity: 'normal',
            isMajorChange: false,
            actionRequiredByDateTime: isoAhead(12 * DAY),
            lastModifiedDateTime: isoAgo(2 * DAY),
            body: 'New meeting recordings expire after 120 days unless a policy sets another value. Review the meeting policies and tell recording owners before the action-by date.',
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
          {
            id: 'MC1039377',
            title: 'SharePoint Online: Retirement of SharePoint Add-ins',
            services: ['SharePoint Online'],
            category: 'planForChange',
            severity: 'normal',
            isMajorChange: true,
            actionRequiredByDateTime: isoAgo(6 * DAY),
            lastModifiedDateTime: isoAgo(20 * DAY),
            body: 'SharePoint Add-ins stop working after the action-by date. Replace any that are still in use with SharePoint Framework solutions.',
          },
        ],
      },
    },
  ];
}

const demoCorrelatedInsights: CorrelatedInsight[] = [
  {
    id: 'entra-risk-signins',
    severity: 'wn',
    title: 'Identity risk with sign-in failure spike',
    detail: '2 high-risk users and a sustained interactive failure cluster. Check Entra logs before linking the two.',
    services: ['entra'],
    path: '/entra',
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

// The ownership card takes over this warning when its calibration ends.
const OWNERLESS_CARD = inCalibration('Workspaces without resilient ownership')
  ? { status: 'wn', statusText: 'Review' } as const : { status: 'in', statusText: 'Info' } as const;

let lastCollectedAt = new Date().toISOString();

function getSnapshots(): ServiceSnapshot[] {
  // The API also adds the insight cards to the page's own cards.
  return buildDemoSnapshots(lastCollectedAt).map(withDemoRecords).map((s) => ({
    ...s, kpis: [...s.kpis.map(calibrate), ...(s.findings ?? []).flatMap((f) => f.kpis)],
  }));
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

  async getDetailList(key: DetailListKey, query: DetailListQuery): Promise<DetailListPage> {
    await sleep(200);
    return demoList(key, query, lastCollectedAt);
  },

  async getDetailItem(key: DetailListKey, ref: string): Promise<EntityDetail> {
    await sleep(300);
    return demoItem(key, ref, lastCollectedAt);
  },

  getChanges: async () => demoChanges(getSnapshots().find((s) => s.service === 'health')!),

  async saveChange(messageId, input) {
    await sleep(250);
    return demoSaveChange(messageId, input);
  },

  getStorage: async () => demoStorage(),

  getExchangeConfiguration: async () => demoConfiguration(lastCollectedAt),

  async saveCapacity(input) {
    await sleep(250);
    return demoSaveCapacity(input);
  },
};
