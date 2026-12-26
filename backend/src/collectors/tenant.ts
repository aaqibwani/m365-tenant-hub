import type { ChartTone, Kpi, ServiceChart } from '@hub/shared';
import { z } from 'zod';
import type { Graph } from '../graph';
import { daysLeft, kpi, level, na, pct, safe, type Collector } from './kit';
import { userInventory } from './inventory';
import { compliance } from '../insights/compliance';
import type { StoredList } from '../details';
import { opens } from '../details/core';
import { DEVICE_FIELDS, nonCompliantDevices } from '../details/devices';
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

export const entra: Collector = async (g, tid) => {
  const lists: StoredList[] = [];
  const [inventory, risky, noMfa, apps, findings] = await Promise.all([
    userInventory(g, Date.now(), (users, tags) => lists.push(directoryUsers(users, tags))),
    highRiskUsers(g),
    safe(() => g.list<any>('/reports/authenticationMethods/userRegistrationDetails?$filter=isMfaRegistered eq false')),
    safe(() => g.list<any>('/applications?$select=id,displayName,passwordCredentials,keyCredentials&$top=999')),
    measure(tid, 'I02', () => signInClusters(g, tid)),
  ]);
  const creds = (apps ?? []).flatMap((a) => [
    ...(Array.isArray(a.passwordCredentials) ? a.passwordCredentials : []).map((c: any) => ({ appId: a.id, app: String(a.displayName ?? 'Unknown'), type: 'Secret', left: daysLeft(c.endDateTime), end: c.endDateTime })),
    ...(Array.isArray(a.keyCredentials) ? a.keyCredentials : []).map((c: any) => ({ appId: a.id, app: String(a.displayName ?? 'Unknown'), type: 'Certificate', left: daysLeft(c.endDateTime), end: c.endDateTime })),
  ]);
  const expiring = creds.filter((c) => Number.isFinite(c.left) && c.left <= 30).sort((a, b) => a.left - b.left);

  const charts: ServiceChart[] = [];
  if (apps !== null && creds.length > 0) {
    let expired = 0, d7 = 0, d30 = 0, d90 = 0, later = 0;
    for (const c of creds) {
      if (!Number.isFinite(c.left)) continue;
      if (c.left <= 0) expired++;
      else if (c.left <= 7) d7++;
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
        { label: 'Expired', value: expired, tone: expired ? 'danger' : 'muted' },
        { label: '1–7d', value: d7, tone: d7 ? 'danger' : 'muted' },
        { label: '8–30d', value: d30, tone: d30 ? 'warning' : 'muted' },
        { label: '31–90d', value: d90, tone: 'info' },
        { label: '>90d', value: later, tone: 'success' },
      ],
    });
  }

  const totalUsers = Number(inventory.find((k) => k.label === 'Total users')?.value);
  if (Number.isFinite(totalUsers) && totalUsers > 0) {
    const activeKpi = inventory.find((k) => k.label === 'Active users');
    const disabledUsers = Number(inventory.find((k) => k.label === 'Disabled users')?.value);
    const guestUsers = Number(inventory.find((k) => k.label === 'Guest users')?.value);
    const items: Extract<ServiceChart, { kind: 'progress' }>['items'] = [];
    if (activeKpi?.activityCounts) {
      const a30 = activeKpi.activityCounts[30];
      const a90 = activeKpi.activityCounts[90];
      items.push(
        { label: 'Active users (30d)', value: a30, max: totalUsers, valueText: `${a30} / ${totalUsers} (${pct(a30, totalUsers)}%)`, tone: 'success' },
        { label: 'Active users (90d)', value: a90, max: totalUsers, valueText: `${a90} / ${totalUsers} (${pct(a90, totalUsers)}%)`, tone: 'primary' },
      );
    }
    if (noMfa !== null) {
      const mfaRegistered = Math.max(0, totalUsers - noMfa.length);
      const adminMissing = noMfa.filter((u) => u.isAdmin).length;
      items.push({
        label: 'MFA registered',
        value: mfaRegistered,
        max: totalUsers,
        valueText: `${mfaRegistered} / ${totalUsers} (${pct(mfaRegistered, totalUsers)}%)`,
        tone: adminMissing > 0 ? 'danger' : noMfa.length > 0 ? 'warning' : 'success',
        detail: noMfa.length ? `${noMfa.length} missing (${adminMissing} admins)` : 'All evaluated users registered',
      });
    }
    if (Number.isFinite(disabledUsers)) {
      items.push({ label: 'Disabled accounts', value: disabledUsers, max: totalUsers, valueText: `${disabledUsers} (${pct(disabledUsers, totalUsers)}%)`, tone: 'muted' });
    }
    if (Number.isFinite(guestUsers)) {
      items.push({ label: 'Guest accounts', value: guestUsers, max: totalUsers, valueText: `${guestUsers} (${pct(guestUsers, totalUsers)}%)`, tone: 'info' });
    }
    if (items.length) {
      charts.push({
        id: 'entra-directory-breakdown',
        kind: 'progress',
        title: 'Directory & MFA coverage',
        subtitle: `Share of ${totalUsers.toLocaleString()} total Entra ID accounts`,
        items,
      });
    }
  }

  if (risky.list) lists.push(risky.list);
  if (noMfa !== null) lists.push(usersWithoutMfa(noMfa));
  if (apps !== null) lists.push(appCredentials(expiring));
  const riskKpi = risky.total === null
    ? na('High-risk users', 'Needs Entra ID P2 and IdentityRiskyUser.Read.All')
    : kpi('High-risk users', risky.total, level(risky.total, 'cr'), 'Investigate', 'At risk and unresolved');

  return {
    findings,
    charts,
    kpis: [
      ...inventory,
      risky.list ? opens(riskKpi, 'users-high-risk') : riskKpi,
      noMfa === null
        ? na('Users without MFA', 'Needs AuditLog.Read.All')
        : {
            ...kpi('Users without MFA', noMfa.length, level(noMfa.length, 'cr'), `${noMfa.filter((u) => u.isAdmin).length} admins`, 'No MFA method registered'),
            listKey: 'users-without-mfa',
          },
      apps === null
        ? na('App credentials expiring in 30 days', 'Needs Application.Read.All')
        : opens(kpi('App credentials expiring in 30 days', expiring.length, level(expiring.length), 'Review', 'Secrets and certificates, including expired ones'), 'credentials-expiring'),
    ],
    tables: [],
    lists,
  };
};

export const licensing: Collector = async (g) => {
  const skus = (await g.list<any>('/subscribedSkus'))
    .map((s) => ({
      id: s.skuId, name: String(s.skuPartNumber), total: Number(s.prepaidUnits.enabled), used: Number(s.consumedUnits),
      suspended: s.prepaidUnits.suspended, warning: s.prepaidUnits.warning,
    }))
    .filter((s) => s.total > 0 && s.total < 1_000_000);
  const isLow = (s: { total: number; used: number }) => (s.total - s.used) / s.total < 0.05;
  const isOver = (s: { total: number; used: number }) => s.used > s.total;
  const low = skus.filter(isLow);
  const over = skus.filter(isOver);
  const free = skus.reduce((sum, s) => sum + Math.max(0, s.total - s.used), 0);
  return {
    kpis: [
      opens(kpi('SKUs nearly out of seats', low.length, level(low.length), 'Low', 'Fewer than 5% of seats available'), 'skus-low'),
      opens(kpi('Over-assigned SKUs', over.length, level(over.length, 'cr'), over.length ? 'Fix' : 'Healthy', 'Consumed units exceed enabled seats—onboarding and license errors'), 'skus-over'),
      kpi('Unassigned seats', free, 'in', 'Info', `Across ${skus.length} SKUs`),
    ],
    tables: [
      {
        title: 'Licenses by SKU',
        columns: ['SKU', 'Assigned', 'Available'],
        rows: skus.map((s) => [s.name, `${s.used} of ${s.total}`, String(s.total - s.used)]),
        rowStatuses: skus.map((s) => (s.used * 10 > s.total * 9 ? 'cr' : undefined)),
      },
    ],
    lists: [skuList(skus, isLow, isOver)],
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

export const health: Collector = async (g) => {
  const [issues, messages] = await Promise.all([
    g.list<any>('/admin/serviceAnnouncement/issues?$filter=isResolved eq false'),
    safe(() => g.list<any>('/admin/serviceAnnouncement/messages?$top=100', 1)),
  ]);
  const incidents = issues.filter((i) => i.classification === 'incident').length;
  const advisories = issues.length - incidents;
  const workloadOf = (i: any) => WORKLOAD_MAP[String(i.service ?? '').replace(/\s/g, '').toLowerCase()] ?? String(i.service);
  const affectedWorkloads = new Set(issues.map(workloadOf));
  const now = Date.now();
  const isNeeded = (m: any) => Boolean(m.actionRequiredByDateTime) && Date.parse(m.actionRequiredByDateTime) > now;
  const needAction = (messages ?? []).filter(isNeeded).length;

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
      opens(kpi('Workloads with open issues', affectedWorkloads.size, level(affectedWorkloads.size), 'Cross-check Overview', 'Maps to hub service cards when Microsoft names match'), 'health-workloads'),
      opens(kpi('Active advisories', advisories, level(advisories), 'Review', 'Degradations that may affect users'), 'health-advisories'),
      messages === null
        ? na('Message center changes needing action', 'Needs ServiceMessage.Read.All')
        : opens(kpi('Message center changes needing action', needAction, level(needAction), 'Plan', 'Changes with an action-by date ahead (up to 100 recent)'), 'health-changes'),
    ],
    tables: [
      { title: 'Service health', columns: ['Service', 'Issue', 'Type', 'Started'], rows: issueItems.slice(0, 20).map((i) => [i.service, i.title, i.classification, String(i.startDateTime ?? '').slice(0, 10) || '—']) },
      { title: 'Message center', columns: ['Title', 'Category', 'Action by', 'Updated'], rows: messageItems.slice(0, 20).map((m) => [m.title, m.category, String(m.actionRequiredByDateTime ?? '').slice(0, 10) || '—', String(m.lastModifiedDateTime ?? m.startDateTime ?? '').slice(0, 10) || '—']) },
    ],
    healthItems: {
      ...(issues.length > issueItems.length ? { omittedIssues: issues.length - issueItems.length } : {}),
      issues: issueItems,
      messages: messageItems,
    },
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
  { key: 'QUARANTINED', label: 'QUARANTINED emails', hint: 'Emails currently in quarantine from the last 30 days (EmailEvents)' },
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

const MAX_OPEN_ALERTS = 100;

export const defender: Collector = async (g) => {
  const [openIncidents, alertsPage, emailThreats] = await Promise.all([
    safe(() => g.list<any>("/security/incidents?$filter=status eq 'active'&$top=50")),
    safe(() =>
      g.get<{ value: any[]; '@odata.nextLink'?: string }>(
        `/security/alerts_v2?$filter=status eq 'new' or status eq 'inProgress'&$orderby=createdDateTime desc&$top=${MAX_OPEN_ALERTS}`,
      ),
    ),
    safe(() => emailThreatSummary(g)),
  ]);
  const open = openIncidents ?? [];
  const high = open.filter((i) => i.severity === 'high');
  const alerts = alertsPage?.value ?? [];
  const mailAlerts = alerts.filter((a) => a.serviceSource === 'microsoftDefenderForOffice365');

  const lists: StoredList[] = [];
  if (openIncidents !== null) lists.push(incidentList(open));
  if (alertsPage !== null) {
    const partial = alerts.length >= MAX_OPEN_ALERTS || Boolean(alertsPage['@odata.nextLink']);
    lists.push(alertList('mail-alerts', mailAlerts, partial
      ? [{ text: `Only the ${MAX_OPEN_ALERTS} newest open alerts across Defender are read, so older Office 365 alerts are not in this count or list.` }] : []));
  }
  // Senders, recipients and subjects go to this list only, never into the snapshot.
  const quarantined = emailThreats?.totals.QUARANTINED ?? 0;
  const quarantine = quarantined > 0
    ? await safe(async () => quarantineList(await g.hunt<unknown>(QUARANTINE_QUERY), quarantined)) : null;
  if (quarantine) lists.push(quarantine);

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
      title: 'Daily quarantined emails (30 days)',
      subtitle: 'Messages currently in Quarantine by delivery day',
      unit: 'emails',
      series: [{ key: 'QUARANTINED', label: 'Quarantined', tone: 'warning' }],
      points: emailThreats.daily.map(({ day, counts }) => ({
        label: shortDayLabel(day),
        values: { QUARANTINED: counts.QUARANTINED },
      })),
    });
  }

  if (openIncidents !== null || alertsPage !== null) {
    const sevs: { key: string; label: string; tone: ChartTone }[] = [
      { key: 'high', label: 'High', tone: 'danger' },
      { key: 'medium', label: 'Medium', tone: 'warning' },
      { key: 'low', label: 'Low', tone: 'info' },
      { key: 'informational', label: 'Informational', tone: 'muted' },
    ];
    const items = sevs.map(({ key, label, tone }) => {
      const incCount = open.filter((i) => i.severity === key).length;
      const alertCount = mailAlerts.filter((a) => a.severity === key).length;
      return {
        label,
        value: incCount + alertCount,
        tone,
        detail: `${incCount} incidents · ${alertCount} MDO alerts`,
      };
    });
    if (items.some((it) => it.value > 0)) {
      charts.push({
        id: 'defender-severity-breakdown',
        kind: 'bars',
        orientation: 'horizontal',
        title: 'Open incidents & MDO alerts by severity',
        subtitle: 'Active Defender XDR incidents plus Defender for Office 365 alerts',
        items,
      });
    }
  }

  return {
    kpis: [
      openIncidents === null
        ? na('Open incidents', 'Needs SecurityIncident.Read.All')
        : opens(kpi('Open incidents', open.length, high.length ? 'cr' : level(open.length), high.length ? `${high.length} high` : 'Review', 'Active incidents across Defender XDR'), 'incidents-open'),
      openIncidents === null
        ? na('High-severity incidents', 'Needs SecurityIncident.Read.All')
        : opens(kpi('High-severity incidents', high.length, level(high.length, 'cr'), 'Investigate', 'Triage these first'), 'incidents-high'),
      alertsPage === null
        ? na('Open Defender for Office 365 alerts', 'Needs SecurityAlert.Read.All')
        : opens(kpi('Open Defender for Office 365 alerts', mailAlerts.length, level(mailAlerts.length), 'Review',
            `Among the ${alerts.length} most recent open alerts across Defender services`), 'mail-alerts-open'),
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

const MAX_DEVICES = 5000;

export const intune: Collector = async (g, tid) => {
  const [counted, all, apns, devices, findings] = await Promise.all([
    safe(() => g.count("/deviceManagement/managedDevices?$filter=complianceState eq 'noncompliant'")),
    safe(() => g.count('/deviceManagement/managedDevices')),
    safe(() => g.get<any>('/deviceManagement/applePushNotificationCertificate')),
    safe(() => g.sample<any>(`/deviceManagement/managedDevices?$filter=complianceState eq 'noncompliant'&$select=${DEVICE_FIELDS}`, MAX_DEVICES)),
    measure(tid, 'I07', () => compliance(g, tid, true)),
  ]);
  // A complete list is counted directly, so that the KPI and the list cannot differ.
  const bad = devices && !devices.truncated ? devices.rows.length : counted;
  const listed = (k: Kpi, key: 'devices-noncompliant' | 'devices-by-platform') => (devices && bad !== null ? opens(k, key) : k);
  const rawExpiry = typeof apns?.expirationDateTime === 'string' ? apns.expirationDateTime : null;
  const parsedLeft = rawExpiry && !rawExpiry.startsWith('0001-') ? daysLeft(rawExpiry) : NaN;
  const left = Number.isFinite(parsedLeft) ? parsedLeft : null;
  const byOs = new Map<string, number>();
  for (const d of devices?.rows ?? []) {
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
        subtitle: devices?.truncated ? `First ${MAX_DEVICES.toLocaleString('en-US')} non-compliant managed devices` : 'All non-compliant managed devices',
        items: osRows.slice(0, 6).map(([os, n]) => ({ label: os, value: n, tone: 'warning' as ChartTone })),
      }]
    : [];
  return {
    findings,
    charts: intuneCharts,
    kpis: [
      bad === null
        ? na('Non-compliant devices', 'Needs DeviceManagementManagedDevices.Read.All and an Intune license')
        : listed(kpi('Non-compliant devices', bad, level(bad), 'Review', `Of ${all ?? '?'} managed devices`), 'devices-noncompliant'),
      devices === null
        ? na('Non-compliance by OS', 'Needs DeviceManagementManagedDevices.Read.All')
        : listed(kpi('Platforms with non-compliance', osRows.length, level(osRows.length), 'Breakdown', 'Help desk: ask which device OS, then check the compliance by OS chart'), 'devices-by-platform'),
      left === null
        ? na('Apple push certificate', 'Not configured, or DeviceManagementServiceConfig.Read.All is missing')
        : left < 0
          ? kpi('Apple push certificate', `Expired ${Math.abs(left)}d ago`, 'cr', 'Expired', 'iOS and macOS management stops at expiry')
          : kpi('Apple push certificate expires in', `${left} days`, left < 30 ? 'cr' : left < 60 ? 'wn' : 'ok', left < 60 ? 'Renew soon' : 'Healthy', 'iOS and macOS management stops at expiry'),
    ],
    tables: [],
    lists: devices && bad !== null ? [nonCompliantDevices(devices.rows, bad, [])] : [],
  };
};
