import { KPI_ACTIONS, messageNeedsAction, type ChartTone, type Kpi, type ServiceChart } from '@hub/shared';
import { z } from 'zod';
import type { Graph } from '../graph';
import { appExpiry } from './credentials';
import { certificateStatus, compliancePopulation, deviceInventoryPath, GRACE, graceDevices, type GraceDevices, type ManagedDevice } from './devices';
import { persistentPolicyErrors } from './feeds/policyDeployment';
import { pendingQuarantineRequests } from './feeds/quarantineRequests';
import { enrollmentFailures } from './enrollment';
import { inboxExposure } from './inbox';
import { attempt, daysLeft, INCOMPLETE, kpi, level, na, pct, safe, unread, type Attempt, type Collector } from './kit';
import { licenseFailures } from './licenses';
import { licenseBasis } from './storagePool';
import { mfaReport } from './mfa';
import {
  alertQueue, highSeverity, highStatus, INCIDENT_AGE, INCIDENT_QUEUE, queueKpi, queueNotes, readQueue, unassignedKpi, unassignedList,
} from './queue';
import { userInventory } from './inventory';
import { compliance } from '../insights/compliance';
import type { StoredList } from '../details';
import { opens } from '../details/core';
import { graceList, nonCompliantDevices } from '../details/devices';
import { skuList } from '../details/licensing';
import { alertList, incidentList, QUARANTINE_QUERY, quarantineList } from '../details/security';
import { appCredentials, directoryUsers, riskyUsers, usersWithoutMfa } from '../details/users';
import { measure } from '../insights/evidence';
import { signInClusters } from '../insights/signins';

const RISKY = "/identityProtection/riskyUsers?$filter=riskLevel eq 'high' and riskState eq 'atRisk'";
const MAX_RISKY_USERS = 5000;

// Names are read only when the count is above zero. A complete list is counted directly.
async function highRiskUsers(g: Graph) {
  const count = await safe(() => g.count(RISKY));
  const found = count ? await safe(() => g.sample<any>(
    `${RISKY}&$select=id,userDisplayName,userPrincipalName,riskLevel,riskState,riskDetail,riskLastUpdatedDateTime&$top=500`, MAX_RISKY_USERS,
  )) : null;
  const total = found && !found.truncated ? found.rows.length : count;
  return { total, list: found && total !== null ? riskyUsers(found.rows, total, []) : undefined };
}

const ADMIN_MFA = 'Administrators without MFA capability';

function adminMfaKpi(read: Attempt<Awaited<ReturnType<typeof mfaReport>>>): Kpi {
  if (read.failed) return unread(ADMIN_MFA, read.failed, 'Needs AuditLog.Read.All and Entra ID P1 or P2');
  const { admins, adminsNotCapable: { length: n } } = read.data;
  // A tenant always has an administrator, so a report without one is not complete.
  if (!admins) return na(ADMIN_MFA, 'The registration report lists no administrators.');
  const card = kpi(ADMIN_MFA, n, level(n, 'cr'), n ? 'Act now' : 'Healthy',
    `Of ${admins} administrators in the registration report. Capable means registered with a method that the tenant allows.`);
  return opens(n ? { ...card, action: KPI_ACTIONS.adminMfa } : card, 'admins-without-mfa-capability');
}

export const entra: Collector = async (g, tid) => {
  const lists: StoredList[] = [];
  const [inventory, risky, mfaRead, appsRead, findings] = await Promise.all([
    userInventory(g, Date.now(), (users, tags) => lists.push(directoryUsers(users, tags))),
    highRiskUsers(g),
    attempt(() => mfaReport(g)),
    attempt(() => g.list<any>('/applications?$select=id,displayName,passwordCredentials,keyCredentials&$top=999')),
    measure(tid, 'I02', () => signInClusters(g, tid)),
  ]);
  const apps = appsRead.data;
  const lastCredentials = appExpiry(appsRead, Date.now());
  const { unclear } = lastCredentials;
  const creds = (apps ?? []).flatMap((a) => [
    ...(Array.isArray(a.passwordCredentials) ? a.passwordCredentials : []).map((c: any) => ({ appId: a.id, app: String(a.displayName ?? 'Unknown'), type: 'Secret', left: daysLeft(c.endDateTime), end: c.endDateTime })),
    ...(Array.isArray(a.keyCredentials) ? a.keyCredentials : []).map((c: any) => ({ appId: a.id, app: String(a.displayName ?? 'Unknown'), type: 'Certificate', left: daysLeft(c.endDateTime), end: c.endDateTime })),
  ]);
  // An empty report says nothing about coverage.
  const mfa = mfaRead.data?.total ? mfaRead.data : null;
  const due = creds.filter((c) => Number.isFinite(c.left) && c.left <= 30).sort((a, b) => a.left - b.left);
  const expired = due.filter((c) => c.left <= 0);
  const expiring = due.filter((c) => c.left > 0);

  const charts: ServiceChart[] = [];
  if (apps !== null && creds.length > 0) {
    let d7 = 0, d30 = 0, d90 = 0, later = 0;
    for (const c of creds) {
      if (!Number.isFinite(c.left) || c.left <= 0) continue;
      if (c.left <= 7) d7++;
      else if (c.left <= 30) d30++;
      else if (c.left <= 90) d90++;
      else later++;
    }
    charts.push({
      id: 'entra-credential-expiry',
      kind: 'bars',
      orientation: 'vertical',
      compact: true,
      title: 'App credential expiry timeline',
      subtitle: `${creds.length} secrets and certificates across ${apps.length} app registrations`,
      items: [
        { label: 'Expired', value: expired.length, tone: expired.length ? 'danger' : 'muted' },
        { label: '1–7d', value: d7, tone: d7 ? 'danger' : 'muted' },
        { label: '8–30d', value: d30, tone: d30 ? 'warning' : 'muted' },
        { label: '31–90d', value: d90, tone: 'info' },
        { label: '>90d', value: later, tone: 'success' },
      ],
    });
  }

  const totalUsers = Number(inventory.find((k) => k.label === 'Total users')?.value);
  const coverage: Extract<ServiceChart, { kind: 'progress' }>['items'] = [];
  if (Number.isFinite(totalUsers) && totalUsers > 0) {
    const activeKpi = inventory.find((k) => k.label === 'Active users');
    const disabledUsers = Number(inventory.find((k) => k.label === 'Disabled users')?.value);
    const guestUsers = Number(inventory.find((k) => k.label === 'Guest users')?.value);
    if (activeKpi?.activityCounts) {
      const a30 = activeKpi.activityCounts[30];
      const a90 = activeKpi.activityCounts[90];
      coverage.push(
        { label: 'Active users (30d)', value: a30, max: totalUsers, valueText: `${a30} / ${totalUsers} (${pct(a30, totalUsers)}%)`, tone: 'success' },
        { label: 'Active users (90d)', value: a90, max: totalUsers, valueText: `${a90} / ${totalUsers} (${pct(a90, totalUsers)}%)`, tone: 'primary' },
      );
    }
    if (Number.isFinite(disabledUsers)) {
      coverage.push({ label: 'Disabled accounts', value: disabledUsers, max: totalUsers, valueText: `${disabledUsers} (${pct(disabledUsers, totalUsers)}%)`, tone: 'muted' });
    }
    if (Number.isFinite(guestUsers)) {
      coverage.push({ label: 'Guest accounts', value: guestUsers, max: totalUsers, valueText: `${guestUsers} (${pct(guestUsers, totalUsers)}%)`, tone: 'info' });
    }
  }
  if (mfa) {
    const { total, registered, capable, adminsMissing, missing } = mfa;
    coverage.push({
      label: 'MFA registered', value: registered, max: total,
      valueText: `${registered} / ${total} (${pct(registered, total)}%)`,
      tone: adminsMissing ? 'danger' : missing.length ? 'warning' : 'success',
      detail: missing.length ? `${missing.length} missing (${adminsMissing} admins)` : 'All reported users registered',
    }, {
      label: 'MFA capable', value: capable, max: total,
      valueText: `${capable} / ${total} (${pct(capable, total)}%)`,
      tone: capable < total ? 'warning' : 'success',
      detail: 'Registered with a method that the tenant allows',
    });
  }
  if (coverage.length) {
    charts.push({
      id: 'entra-directory-breakdown',
      kind: 'progress',
      title: 'Directory & MFA coverage',
      subtitle: [
        ...(totalUsers > 0 ? [`Accounts: share of ${totalUsers.toLocaleString('en-US')} in Entra ID`] : []),
        ...(mfa ? [`MFA: share of ${mfa.total.toLocaleString('en-US')} enabled users in the registration report`] : []),
      ].join(' · '),
      items: coverage,
    });
  }

  if (risky.list) lists.push(risky.list);
  if (mfa) lists.push(usersWithoutMfa(mfa.missing, mfa.admins ? mfa.adminsNotCapable : undefined));
  if (apps !== null) lists.push(appCredentials(due));
  if (lastCredentials.list) lists.push(lastCredentials.list);
  const riskKpi = risky.total === null
    ? na('High-risk users', 'Needs Entra ID P2 and IdentityRiskyUser.Read.All')
    : kpi('High-risk users', risky.total, level(risky.total, 'cr'), 'Investigate', 'At risk and unresolved');

  return {
    findings,
    charts,
    kpis: [
      ...inventory,
      risky.list ? opens(riskKpi, 'users-high-risk') : riskKpi,
      adminMfaKpi(mfaRead),
      mfa
        // Administrators have their own card, so this one is critical only for other users.
        ? opens(kpi('Users without MFA', mfa.missing.length, mfa.missing.length > mfa.adminsMissing ? 'cr' : mfa.missing.length ? 'in' : 'ok', `${mfa.adminsMissing} admins`,
            `No MFA method registered, of ${mfa.total} enabled users in the registration report`), 'users-without-mfa')
        : mfaRead.failed ? unread('Users without MFA', mfaRead.failed, 'Needs AuditLog.Read.All')
          : na('Users without MFA', 'The registration report has no users.'),
      ...(apps === null ? [
        na('Expired app credentials', 'Needs Application.Read.All'),
        na('App credentials expiring in 30 days', 'Needs Application.Read.All'),
      ] : [
        opens(kpi('Expired app credentials', expired.length, level(expired.length, 'cr'), 'Replace', 'Secrets and certificates that no longer work'), 'credentials-expired'),
        // An app with a newer credential keeps working, so the card for apps owns the warning. It cannot judge an app
        // with an unreadable date, so this card then warns about the credential that is known to expire.
        opens(kpi('App credentials expiring in 30 days', expiring.length, unclear ? 'wn' : expiring.length ? 'in' : 'ok', unclear ? 'Review' : expiring.length ? 'Info' : 'Healthy',
          `Secrets and certificates that still work today. Some apps already have a newer one.${unclear ? ` Warns because ${unclear === 1 ? '1 app has' : `${unclear} apps have`} a credential that expires soon and another with an unreadable date, so the Hub cannot tell whether the app has a newer one.` : ''}`), 'credentials-expiring'),
      ]),
      lastCredentials.card,
    ],
    tables: [],
    lists,
  };
};

export const licensing: Collector = async (g) => {
  const subscribed = await g.list<any>('/subscribedSkus');
  const failures = await licenseFailures(
    g, new Map(subscribed.map((s) => [String(s.skuId).toLowerCase(), String(s.skuPartNumber)])), Date.now(),
  );
  const skus = subscribed
    .map((s) => ({
      id: s.skuId, name: String(s.skuPartNumber), total: Number(s.prepaidUnits.enabled), used: Number(s.consumedUnits),
      suspended: s.prepaidUnits.suspended, warning: s.prepaidUnits.warning,
    }))
    .filter((s) => s.total > 0 && s.total < 1_000_000);
  const isOver = (s: { total: number; used: number }) => s.used > s.total;
  // An over-assigned license has its own card.
  const isLow = (s: { total: number; used: number }) => !isOver(s) && (s.total - s.used) / s.total < 0.05;
  const low = skus.filter(isLow);
  const over = skus.filter(isOver);
  const basis = licenseBasis(subscribed);
  return {
    ...(basis ? { licenseBasis: basis } : {}),
    kpis: [
      opens(kpi('SKUs nearly out of seats', low.length, level(low.length), 'Low', 'Fewer than 5% of seats available, without over-assigned SKUs'), 'skus-low'),
      opens(kpi('Over-assigned SKUs', over.length, level(over.length, 'cr'), over.length ? 'Fix' : 'Healthy', 'Consumed units exceed enabled seats—onboarding and license errors'), 'skus-over'),
      failures.card,
    ],
    tables: [
      {
        title: 'Licenses by SKU',
        columns: ['SKU', 'Assigned', 'Available'],
        rows: skus.map((s) => [s.name, `${s.used} of ${s.total}`, String(s.total - s.used)]),
        rowStatuses: skus.map((s) => (isOver(s) ? 'cr' : isLow(s) ? 'wn' : undefined)),
      },
    ],
    lists: [skuList(skus, isLow, isOver), ...(failures.list ? [failures.list] : [])],
  };
};

const WORKLOAD_MAP: Record<string, string> = {
  exchange: 'exchange',
  exchangeonline: 'exchange',
  microsoftteams: 'teams',
  sharepoint: 'sharepoint',
  sharepointonline: 'sharepoint',
  onedrive: 'onedrive',
  onedriveforbusiness: 'onedrive',
  identity: 'entra',
  microsoftentra: 'entra',
  microsoftentraid: 'entra',
  azureactivedirectory: 'entra',
};

function plainText(raw: unknown, maxLen = 4000): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const text = raw
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(?:p|div|li|h[1-6]|tr)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return undefined;
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

const MAX_ISSUES = 200;
const MAX_MESSAGES = 50;
const MESSAGE_ACCESS = 'Needs ServiceMessage.Read.All';

export const health: Collector = async (g) => {
  const [issues, read] = await Promise.all([
    g.list<any>('/admin/serviceAnnouncement/issues?$filter=isResolved eq false'),
    attempt(() => g.list<any>('/admin/serviceAnnouncement/messages?$top=100')),
  ]);
  const messages = read.data;
  const incidents = issues.filter((i) => i.classification === 'incident').length;
  const advisories = issues.length - incidents;
  const workloadOf = (i: any) => WORKLOAD_MAP[String(i.service ?? '').replace(/\s/g, '').toLowerCase()] ?? String(i.service);
  const affectedWorkloads = new Set(issues.map(workloadOf));
  const now = Date.now();
  const isNeeded = (m: any) => messageNeedsAction(m, now);
  const needed = (messages ?? []).filter(isNeeded);
  const overdue = needed.filter((m) => Date.parse(m.actionRequiredByDateTime) <= now).length;

  const issueItems = [...issues]
    .sort((a, b) => String(b.lastModifiedDateTime ?? b.startDateTime ?? '').localeCompare(String(a.lastModifiedDateTime ?? a.startDateTime ?? '')))
    .slice(0, MAX_ISSUES)
    .map((i, idx) => ({
      id: String(i.id ?? `issue-${idx}`),
      title: String(i.title ?? 'Untitled issue'),
      service: String(i.service ?? 'Microsoft 365'),
      workload: workloadOf(i),
      classification: String(i.classification ?? 'advisory'),
      status: String(i.status ?? 'unknown'),
      impactDescription: plainText(i.impactDescription, 1500),
      feature: typeof i.feature === 'string' && i.feature ? i.feature : undefined,
      startDateTime: typeof i.startDateTime === 'string' ? i.startDateTime : undefined,
      lastModifiedDateTime: typeof i.lastModifiedDateTime === 'string' ? i.lastModifiedDateTime : undefined,
      posts: Array.isArray(i.posts)
        ? i.posts
            .slice(-5)
            .reverse()
            .map((p: any) => ({
              createdDateTime: typeof p?.createdDateTime === 'string' ? p.createdDateTime : undefined,
              description: plainText(p?.description?.content, 1500) ?? '',
            }))
            .filter((p: { description: string }) => p.description.length > 0)
        : undefined,
    }));

  const messageItems = [...(messages ?? [])]
    .sort((a, b) => String(b.lastModifiedDateTime ?? b.startDateTime ?? '').localeCompare(String(a.lastModifiedDateTime ?? a.startDateTime ?? '')))
    // Every counted message is kept, so the count and its list match.
    .filter((m, idx) => idx < MAX_MESSAGES || isNeeded(m))
    .map((m, idx) => ({
      id: String(m.id ?? `msg-${idx}`),
      title: String(m.title ?? 'Untitled message'),
      services: Array.isArray(m.services) ? m.services.map(String) : [],
      category: String(m.category ?? 'stayInformed'),
      severity: typeof m.severity === 'string' ? m.severity : undefined,
      isMajorChange: typeof m.isMajorChange === 'boolean' ? m.isMajorChange : undefined,
      actionRequiredByDateTime: typeof m.actionRequiredByDateTime === 'string' ? m.actionRequiredByDateTime : undefined,
      lastModifiedDateTime: typeof m.lastModifiedDateTime === 'string' ? m.lastModifiedDateTime : undefined,
      startDateTime: typeof m.startDateTime === 'string' ? m.startDateTime : undefined,
      body: plainText(m.body?.content, 4000),
    }));

  return {
    kpis: [
      opens(kpi('Active incidents', incidents, level(incidents, 'cr'), incidents ? 'Action needed' : 'Healthy', 'Tenant-impacting service incidents'), 'health-incidents'),
      opens(kpi('Workloads with open issues', affectedWorkloads.size, 'in', 'Info', 'Services with an open incident or advisory, which have their own cards'), 'health-workloads'),
      opens(kpi('Active advisories', advisories, level(advisories), 'Review', 'Degradations that may affect users'), 'health-advisories'),
      read.failed
        ? unread('Message center changes needing action', read.failed, MESSAGE_ACCESS)
        : opens(kpi('Message center changes needing action', needed.length, level(needed.length), overdue ? `${overdue} overdue` : 'Plan',
            'Changes with an action-by date ahead or up to 30 days overdue'), 'health-changes'),
    ],
    tables: [
      { title: 'Service health', columns: ['Service', 'Issue', 'Type', 'Started'], rows: issueItems.slice(0, 20).map((i) => [i.service, i.title, i.classification, String(i.startDateTime ?? '').slice(0, 10) || '—']) },
      { title: 'Message center', columns: ['Title', 'Category', 'Action by', 'Updated'], rows: messageItems.slice(0, 20).map((m) => [m.title, m.category, String(m.actionRequiredByDateTime ?? '').slice(0, 10) || '—', String(m.lastModifiedDateTime ?? m.startDateTime ?? '').slice(0, 10) || '—']) },
    ],
    healthItems: {
      ...(issues.length > issueItems.length ? { omittedIssues: issues.length - issueItems.length } : {}),
      issues: issueItems,
      messages: messageItems,
      ...(read.failed ? { messagesUnavailable: read.failed === 'denied' ? MESSAGE_ACCESS : INCOMPLETE } : {}),
    },
    // Every post, unlike `messages`: an ownership record is kept while its change is in Message Center.
    ...(messages ? { messageIds: messages.map((m) => String(m.id)) } : {}),
  };
};

const EMAIL_THREAT_QUERY = `EmailEvents
| where Timestamp >= ago(30d)
| where isnotempty(ThreatTypes)
    or DetectionMethods contains "spoof"
    or EmailActionPolicy contains "spoof"
    or DeliveryLocation =~ "Quarantine"
    or LatestDeliveryLocation =~ "Quarantine"
| extend cl = parse_json(ConfidenceLevel)
| extend spamConf = tostring(cl.Spam), phishConf = tostring(cl.Phish)
| extend loc = iff(isnotempty(LatestDeliveryLocation), LatestDeliveryLocation, DeliveryLocation)
| summarize
    SPAM = countif(ThreatTypes has "Spam" and spamConf !~ "High" and spamConf != "9"),
    HSPM = countif(ThreatTypes has "Spam" and (spamConf =~ "High" or spamConf == "9")),
    PHISH = countif(ThreatTypes has "Phish" and phishConf !~ "High"),
    HPHISH = countif(ThreatTypes has "Phish" and phishConf =~ "High"),
    MALWARE = countif(ThreatTypes has "Malware"),
    SPOOF = countif(DetectionMethods contains "spoof" or EmailActionPolicy contains "spoof"),
    QUARANTINED = countif(loc =~ "Quarantine")
  by Day = format_datetime(startofday(Timestamp), "yyyy-MM-dd")
| order by Day asc`;

const huntCount = z.union([
  z.number().int().safe().nonnegative(),
  z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().safe().nonnegative()),
]);

const emailThreatCounts = z.object({
  SPAM: huntCount,
  HSPM: huntCount,
  PHISH: huntCount,
  HPHISH: huntCount,
  MALWARE: huntCount,
  SPOOF: huntCount,
  QUARANTINED: huntCount,
});

const emailThreatRow = emailThreatCounts.extend({
  Day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

type EmailThreatCounts = z.infer<typeof emailThreatCounts>;
type EmailThreatDaily = EmailThreatCounts & { Day?: string };

const EMAIL_THREAT_KPIS: { key: keyof EmailThreatCounts; label: string; hint: string }[] = [
  { key: 'QUARANTINED', label: 'Emails last seen in quarantine', hint: 'Emails from the last 30 days whose latest recorded location is quarantine (EmailEvents). These are not release requests.' },
];

const THREAT_KEYS: (keyof EmailThreatCounts)[] = ['SPAM', 'HSPM', 'PHISH', 'HPHISH', 'MALWARE', 'SPOOF', 'QUARANTINED'];

function shortDayLabel(isoDay: string): string {
  const parsed = Date.parse(`${isoDay}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return isoDay;
  return new Date(parsed).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

async function emailThreatSummary(g: Graph): Promise<{ totals: EmailThreatCounts; daily: { day: string; counts: EmailThreatCounts }[] }> {
  const rows: EmailThreatDaily[] = emailThreatRow.array().max(35).parse(await g.hunt<unknown>(EMAIL_THREAT_QUERY));
  const totals: EmailThreatCounts = { SPAM: 0, HSPM: 0, PHISH: 0, HPHISH: 0, MALWARE: 0, SPOOF: 0, QUARANTINED: 0 };
  const byDay = new Map<string, EmailThreatCounts>();

  for (const row of rows) {
    for (const k of THREAT_KEYS) totals[k] += row[k];
    if (row.Day) {
      const existing = byDay.get(row.Day) ?? { SPAM: 0, HSPM: 0, PHISH: 0, HPHISH: 0, MALWARE: 0, SPOOF: 0, QUARANTINED: 0 };
      for (const k of THREAT_KEYS) existing[k] += row[k];
      byDay.set(row.Day, existing);
    }
  }

  const hasDaily = rows.length === 0 || rows.every((r) => Boolean(r.Day));
  const daily: { day: string; counts: EmailThreatCounts }[] = [];
  if (hasDaily) {
    const todayUtc = new Date();
    todayUtc.setUTCHours(0, 0, 0, 0);
    for (let i = 29; i >= 0; i--) {
      const d = new Date(todayUtc.getTime() - i * 86_400_000).toISOString().slice(0, 10);
      daily.push({
        day: d,
        counts: byDay.get(d) ?? { SPAM: 0, HSPM: 0, PHISH: 0, HPHISH: 0, MALWARE: 0, SPOOF: 0, QUARANTINED: 0 },
      });
    }
  }

  return { totals, daily };
}

const INCIDENT_ACCESS = 'Needs SecurityIncident.Read.All';
const UNASSIGNED_INCIDENTS = 'Unassigned high-severity incidents';
const SEVERITIES = [['high', 'High'], ['medium', 'Medium'], ['low', 'Low'], ['informational', 'Informational']] as const;

export const defender: Collector = async (g, tid) => {
  const now = Date.now();
  const [incidents, mailAlerts, emailThreats, quarantineRequests] = await Promise.all([
    readQueue(g, INCIDENT_QUEUE),
    readQueue(g, alertQueue('microsoftDefenderForOffice365')),
    safe(() => emailThreatSummary(g)),
    pendingQuarantineRequests(tid, now),
  ]);
  const open = incidents.data?.rows ?? [];
  const high = open.filter((i) => i.severity === 'high').length;
  const other = open.length - high;
  const found = highSeverity(open, INCIDENT_AGE, Date.now());
  const unassigned = unassignedList(found);

  const lists: StoredList[] = [];
  if (incidents.data) lists.push(incidentList(open, [...queueNotes(incidents.data), ...unassigned.notes], incidents.data.truncated, unassigned.rows));
  if (mailAlerts.data) lists.push(alertList('mail-alerts', mailAlerts.data.rows, queueNotes(mailAlerts.data), mailAlerts.data.truncated));
  // Senders, recipients and subjects go to this list only, never into the snapshot.
  const quarantined = emailThreats?.totals.QUARANTINED ?? 0;
  const quarantine = quarantined > 0
    ? await safe(async () => quarantineList(await g.hunt<unknown>(QUARANTINE_QUERY), quarantined)) : null;
  if (quarantine) lists.push(quarantine);
  const inbox = await inboxExposure(g);
  if (inbox.list && inbox.card.value !== 'n/a') lists.push(inbox.list);
  if (quarantineRequests.list) lists.push(quarantineRequests.list);

  const charts: ServiceChart[] = [];
  if (emailThreats?.daily.length) {
    charts.push({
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
      points: emailThreats.daily.map(({ day, counts }) => ({
        label: shortDayLabel(day),
        values: {
          SPAM: counts.SPAM,
          HSPM: counts.HSPM,
          PHISH: counts.PHISH,
          HPHISH: counts.HPHISH,
          MALWARE: counts.MALWARE,
          SPOOF: counts.SPOOF,
        },
      })),
    });
  }

  if (emailThreats?.daily.length) {
    charts.push({
      id: 'defender-quarantined-30d',
      kind: 'timeseries',
      variant: 'area',
      compact: true,
      title: 'Emails last seen in quarantine (30 days)',
      subtitle: 'By delivery day, from the latest recorded location',
      unit: 'emails',
      series: [{ key: 'QUARANTINED', label: 'Quarantined', tone: 'warning' }],
      points: emailThreats.daily.map(({ day, counts }) => ({
        label: shortDayLabel(day),
        values: { QUARANTINED: counts.QUARANTINED },
      })),
    });
  }

  // A source that could not be read has no bars, because a zero would look measured.
  const sources = [
    ...(incidents.data ? [{ key: 'incidents', label: 'Incidents', tone: 'danger' as const, rows: open }] : []),
    ...(mailAlerts.data ? [{ key: 'alerts', label: 'Office 365 alerts', tone: 'info' as const, rows: mailAlerts.data.rows }] : []),
  ];
  if (sources.some(({ rows }) => rows.length)) {
    const partial = incidents.data?.truncated || mailAlerts.data?.truncated;
    charts.push({
      id: 'defender-severity-breakdown',
      kind: 'grouped-bars',
      title: 'Open incidents and Office 365 alerts by severity',
      subtitle: `An alert can belong to an incident, so the two are not added up${partial ? '. Newest open items only' : ''}`,
      series: sources.map(({ key, label, tone }) => ({ key, label, tone })),
      items: SEVERITIES.map(([severity, label]) => ({
        label, values: Object.fromEntries(sources.map(({ key, rows }) => [key, rows.filter((r) => r.severity === severity).length])),
      })),
    });
  }

  return {
    kpis: [
      // High-severity incidents have their own card, so this one warns only about the others.
      ...(incidents.data ? [
        opens(unassignedKpi(UNASSIGNED_INCIDENTS, found, incidents.data, INCIDENT_AGE, KPI_ACTIONS.incidents), 'incidents-unassigned'),
        opens(queueKpi('Open incidents', open.length, incidents.data, other ? 'wn' : open.length ? 'in' : 'ok',
          other ? `${other} below high` : open.length ? 'All high severity' : 'Healthy',
          'Active, in progress or awaiting action across Defender XDR.'), 'incidents-open'),
        opens(queueKpi('High-severity incidents', high, incidents.data, highStatus(found), high ? 'Investigate' : 'Healthy', 'Triage these first.'), 'incidents-high'),
      ] : [unread(UNASSIGNED_INCIDENTS, incidents.failed, INCIDENT_ACCESS), unread('Open incidents', incidents.failed, INCIDENT_ACCESS), unread('High-severity incidents', incidents.failed, INCIDENT_ACCESS)]),
      mailAlerts.data
        ? opens(queueKpi('Open Defender for Office 365 alerts', mailAlerts.data.rows.length, mailAlerts.data, level(mailAlerts.data.rows.length),
            mailAlerts.data.rows.length ? 'Review' : 'Healthy', 'Unresolved alerts from Defender for Office 365.'), 'mail-alerts-open')
        : unread('Open Defender for Office 365 alerts', mailAlerts.failed, 'Needs SecurityAlert.Read.All'),
      inbox.card,
      quarantineRequests.card,
      ...(emailThreats === null
        ? [na('Email threat detections', 'Needs ThreatHunting.Read.All and Defender for Office 365')]
        : EMAIL_THREAT_KPIS.map(({ key, label, hint }) => {
          const k = kpi(label, emailThreats.totals[key], 'in', '30 days', hint);
          return quarantine ? opens(k, 'emails-quarantined') : k;
        })),
    ],
    charts,
    tables: [],
    lists,
  };
};

const GRACE_LABEL = 'Compliance grace expiring within 48 hours';

function graceKpi(found: GraceDevices, now: number): Kpi {
  const { due, recent, stale, retired, unknown } = found;
  const unread = unknown ? ` ${unknown} in a grace period could not be evaluated.` : '';
  if (!recent) return na(GRACE_LABEL, 'No device with a known compliance state synced within 7 days.');
  if (!due.length && unknown) return kpi(GRACE_LABEL, 'n/a', 'in', 'Incomplete', unread.trim());
  const urgent = due.filter(({ expiry }) => expiry <= now + GRACE.urgent).length;
  const ended = due.filter(({ expiry }) => expiry <= now).length;
  const status = urgent >= GRACE.devices ? 'cr' : due.length >= GRACE.devices ? 'wn' : due.length ? 'in' : 'ok';
  const left = [stale && `${stale} not synced within 7 days`, retired && `${retired} retired or wiped`].filter(Boolean).join(' and ');
  const card = kpi(GRACE_LABEL, `${due.length}${unknown ? '+' : ''}`, status,
    unknown ? 'Incomplete' : ended ? `${urgent} urgent` : urgent ? `${urgent} within 12h` : due.length ? 'Review' : 'Healthy',
    `Devices that synced within 7 days. Warns from ${GRACE.devices} devices.${ended ? ` The grace period of ${ended} has already ended.` : ''}${left ? ` Left out: ${left}.` : ''}${unread}`);
  return opens(due.length ? { ...card, action: KPI_ACTIONS.grace } : card, 'devices-grace-expiring');
}

export const intune: Collector = async (g, tid) => {
  const now = Date.now();
  const [inventory, apns, findings, enrollment, policyErrors] = await Promise.all([
    attempt(() => g.list<ManagedDevice>(deviceInventoryPath)),
    safe(() => g.get<any>('/deviceManagement/applePushNotificationCertificate')),
    measure(tid, 'I07', () => compliance(g, tid, true)),
    enrollmentFailures(g, tid, now),
    persistentPolicyErrors(g, tid, now),
  ]);
  const devices = inventory.data;
  const population = devices && compliancePopulation(devices);
  const grace = devices && await graceDevices(g, devices, now);
  const graceCard = grace ? graceKpi(grace, now)
    : unread(GRACE_LABEL, inventory.failed ?? 'incomplete', 'Needs DeviceManagementManagedDevices.Read.All and an Intune license');
  // The count alone can still work when a full inventory does not.
  const bad = population ? population.noncompliant.length
    : await safe(() => g.count("/deviceManagement/managedDevices?$filter=complianceState eq 'noncompliant'"));
  const rawExpiry = typeof apns?.expirationDateTime === 'string' ? apns.expirationDateTime : null;
  const parsedLeft = rawExpiry && !rawExpiry.startsWith('0001-') ? daysLeft(rawExpiry) : NaN;
  const left = Number.isFinite(parsedLeft) ? parsedLeft : null;
  const apnsStatus = left === null ? 'in' : certificateStatus(Date.parse(rawExpiry!), Date.now());
  const byOs = new Map<string, number>();
  for (const d of population?.noncompliant ?? []) {
    const os = String(d.operatingSystem ?? 'Unknown');
    byOs.set(os, (byOs.get(os) ?? 0) + 1);
  }
  const osRows = [...byOs].sort((a, b) => b[1] - a[1]);
  const hasComplianceChart = findings.some((f) => f.charts?.some((c) => c.id === 'intune-os-compliance'));
  const intuneCharts: ServiceChart[] = !hasComplianceChart && osRows.length
    ? [{
        id: 'intune-noncompliant-by-os',
        kind: 'bars',
        orientation: 'horizontal',
        title: 'Non-compliant devices by platform',
        subtitle: 'All non-compliant managed devices',
        items: osRows.slice(0, 6).map(([os, n]) => ({ label: os, value: n, tone: 'warning' as ChartTone })),
      }]
    : [];
  return {
    findings,
    charts: intuneCharts,
    kpis: [
      bad === null
        ? na('Non-compliant devices', 'Needs DeviceManagementManagedDevices.Read.All and an Intune license')
        // A zero cannot be told apart from devices without a known compliance state.
        : !population && !bad ? kpi('Non-compliant devices', 'n/a', 'in', 'Incomplete', 'The device inventory could not be read. Retry collection.')
        : !population ? kpi('Non-compliant devices', bad, level(bad), 'Review', 'Count only. The device inventory could not be read.')
          : bad === 0 && !population.known ? na('Non-compliant devices', 'No managed devices have a known compliance state.')
            : opens(kpi('Non-compliant devices', bad, level(bad), 'Review', `Of ${population.known} devices with a compliant or non-compliant result, whenever they last synced`), 'devices-noncompliant'),
      graceCard,
      enrollment.card,
      policyErrors.card,
      left === null
        ? na('Apple push certificate', 'Not configured, or DeviceManagementServiceConfig.Read.All is missing')
        : left <= 0
          ? kpi('Apple push certificate', left ? `Expired ${Math.abs(left)}d ago` : 'Expired today', 'cr', 'Expired', 'iOS and macOS management stops at expiry')
          : kpi('Apple push certificate expires in', `${left} ${left === 1 ? 'day' : 'days'}`, apnsStatus, apnsStatus === 'cr' ? 'Renew now' : apnsStatus === 'wn' ? 'Renew soon' : 'Healthy', 'iOS and macOS management stops at expiry'),
    ],
    tables: [],
    lists: [
      ...(population ? [nonCompliantDevices(population.noncompliant, population.noncompliant.length, [])] : []),
      ...(grace && graceCard.value !== 'n/a' ? [graceList(grace.due, grace.unknown
        ? [{ text: `${grace.unknown} devices in a grace period could not be evaluated and are missing from this list.` }] : [])] : []),
      ...(enrollment.list ? [enrollment.list] : []),
      ...(policyErrors.list ? [policyErrors.list] : []),
    ],
  };
};
