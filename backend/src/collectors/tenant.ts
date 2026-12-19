import { daysLeft, kpi, level, na, safe, type Collector } from './kit';

export const entra: Collector = async (g) => {
  const [risky, noMfa, apps] = await Promise.all([
    safe(() => g.count("/identityProtection/riskyUsers?$filter=riskLevel eq 'high' and riskState eq 'atRisk'")),
    safe(() => g.list<any>('/reports/authenticationMethods/userRegistrationDetails?$filter=isMfaRegistered eq false')),
    safe(() => g.list<any>('/applications?$select=displayName,passwordCredentials,keyCredentials&$top=999')),
  ]);
  const creds = (apps ?? []).flatMap((a) => [
    ...a.passwordCredentials.map((c: any) => ({ app: a.displayName, type: 'Secret', left: daysLeft(c.endDateTime) })),
    ...a.keyCredentials.map((c: any) => ({ app: a.displayName, type: 'Certificate', left: daysLeft(c.endDateTime) })),
  ]);
  const expiring = creds.filter((c) => c.left <= 30).sort((a, b) => a.left - b.left);
  return {
    kpis: [
      risky === null
        ? na('High-risk users', 'Needs Entra ID P2 and IdentityRiskyUser.Read.All')
        : kpi('High-risk users', risky, level(risky, 'cr'), 'Investigate', 'At risk and unresolved'),
      noMfa === null
        ? na('Users without MFA', 'Needs AuditLog.Read.All')
        : kpi('Users without MFA', noMfa.length, level(noMfa.length, 'cr'), `${noMfa.filter((u) => u.isAdmin).length} admins`, 'No MFA method registered'),
      apps === null
        ? na('App credentials expiring in 30 days', 'Needs Application.Read.All')
        : kpi('App credentials expiring in 30 days', expiring.length, level(expiring.length), 'Review', 'Secrets and certificates, including expired ones'),
    ],
    tables: [
      { title: 'Apps with expiring credentials', columns: ['App', 'Type', 'Days left'], rows: expiring.slice(0, 8).map((c) => [c.app, c.type, String(c.left)]) },
    ],
  };
};

export const licensing: Collector = async (g) => {
  const skus = (await g.list<any>('/subscribedSkus'))
    .map((s) => ({ name: String(s.skuPartNumber), total: Number(s.prepaidUnits.enabled), used: Number(s.consumedUnits) }))
    .filter((s) => s.total > 0 && s.total < 1_000_000);
  const low = skus.filter((s) => (s.total - s.used) / s.total < 0.05);
  const free = skus.reduce((sum, s) => sum + s.total - s.used, 0);
  return {
    kpis: [
      kpi('SKUs nearly out of seats', low.length, level(low.length), 'Low', 'Fewer than 5% of seats available'),
      kpi('Unassigned seats', free, 'in', 'Info', `Across ${skus.length} SKUs`),
    ],
    tables: [
      { title: 'Licenses by SKU', columns: ['SKU', 'Assigned', 'Available'], rows: skus.map((s) => [s.name, `${s.used} of ${s.total}`, String(s.total - s.used)]) },
    ],
  };
};

export const health: Collector = async (g) => {
  const issues = await g.list<any>('/admin/serviceAnnouncement/issues?$filter=isResolved eq false');
  const messages = await safe(() => g.list<any>('/admin/serviceAnnouncement/messages?$top=100'));
  const incidents = issues.filter((i) => i.classification === 'incident').length;
  const advisories = issues.length - incidents;
  const needAction = (messages ?? []).filter((m) => m.actionRequiredByDateTime && Date.parse(m.actionRequiredByDateTime) > Date.now()).length;
  return {
    kpis: [
      kpi('Active incidents', incidents, level(incidents, 'cr'), incidents ? 'Action needed' : 'Healthy', 'Tenant-impacting service incidents'),
      kpi('Active advisories', advisories, level(advisories), 'Review', 'Degradations that may affect users'),
      messages === null
        ? na('Message center changes needing action', 'Needs ServiceMessage.Read.All')
        : kpi('Message center changes needing action', needAction, level(needAction), 'Plan', 'Changes with an action-by date ahead'),
    ],
    tables: [
      { title: 'Active issues', columns: ['Service', 'Issue', 'Type', 'Started'], rows: issues.slice(0, 8).map((i) => [i.service, i.title, i.classification, String(i.startDateTime).slice(0, 10)]) },
    ],
  };
};

export const defender: Collector = async (g) => {
  const open = await g.list<any>("/security/incidents?$filter=status eq 'active'&$top=50");
  const high = open.filter((i) => i.severity === 'high');
  const rank = (s: string) => ['high', 'medium', 'low', 'informational'].indexOf(s);
  return {
    kpis: [
      kpi('Open incidents', open.length, high.length ? 'cr' : level(open.length), high.length ? `${high.length} high` : 'Review', 'Active incidents across Defender XDR'),
      kpi('High-severity incidents', high.length, level(high.length, 'cr'), 'Investigate', 'Triage these first'),
    ],
    tables: [
      {
        title: 'Open incidents',
        columns: ['Incident', 'Severity', 'Created'],
        rows: [...open].sort((a, b) => rank(a.severity) - rank(b.severity)).slice(0, 8).map((i) => [i.displayName, i.severity, String(i.createdDateTime).slice(0, 10)]),
      },
    ],
  };
};

export const intune: Collector = async (g) => {
  const [bad, all, apns] = await Promise.all([
    safe(() => g.count("/deviceManagement/managedDevices?$filter=complianceState eq 'noncompliant'")),
    safe(() => g.count('/deviceManagement/managedDevices')),
    safe(() => g.get<any>('/deviceManagement/applePushNotificationCertificate')),
  ]);
  const left = apns ? daysLeft(apns.expirationDateTime) : null;
  return {
    kpis: [
      bad === null
        ? na('Non-compliant devices', 'Needs DeviceManagementManagedDevices.Read.All and an Intune license')
        : kpi('Non-compliant devices', bad, level(bad), 'Review', `Of ${all ?? '?'} managed devices`),
      left === null
        ? na('Apple push certificate', 'Not configured, or DeviceManagementServiceConfig.Read.All is missing')
        : kpi('Apple push certificate expires in', `${left} days`, left < 30 ? 'cr' : left < 60 ? 'wn' : 'ok', left < 60 ? 'Renew soon' : 'Healthy', 'iOS and macOS management stops at expiry'),
    ],
    tables: [],
  };
};
