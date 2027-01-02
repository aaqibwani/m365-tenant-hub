import { z } from 'zod';
import { userActivityPath } from '../collectors/inventory';
import type { PostureCheck } from './types';

const day = 86_400_000;
const date = z.string().datetime({ offset: true }).transform(Date.parse).pipe(z.number().finite());
const text = z.string().trim().min(1);

// Graph pages the outer collection, not nested expansions. Never infer that
// an app is ownerless from an omitted or partially returned relationship.
const ownership = z.object({
  id: z.string().uuid(),
  owners: z.array(z.object({ id: z.string().uuid() })),
  'owners@odata.nextLink': z.string().nullable().optional(),
  'owners@odata.count': z.number().int().nonnegative().optional(),
});

function ownerless(row: z.infer<typeof ownership>, seen: Set<string>) {
  if (typeof row['owners@odata.nextLink'] === 'string') {
    if (row.owners.length === 0) throw new Error('Incomplete Graph owner expansion');
    if (seen.has(row.id)) throw new Error('Incomplete Graph app inventory');
    seen.add(row.id);
    return false;
  }
  const count = row['owners@odata.count'];
  if (count !== undefined && count !== row.owners.length) throw new Error('Incomplete Graph owner expansion');
  if (seen.has(row.id)) throw new Error('Incomplete Graph app inventory');
  seen.add(row.id);
  return row.owners.length === 0;
}

const credential = z.object({ endDateTime: date.nullable(), startDateTime: date.nullish() });
const registration = ownership.extend({
  passwordCredentials: z.array(credential),
  keyCredentials: z.array(credential.extend({
    type: text, customKeyIdentifier: text.nullish(), keyId: text.nullish(),
  })),
  web: z.object({
    implicitGrantSettings: z.object({ enableAccessTokenIssuance: z.boolean().nullable() }).nullable(),
  }).nullable(),
});

const appRegistrations: PostureCheck = {
  id: 'appRegistrations', service: 'entra', title: 'App credentials, implicit grants and ownership',
  refs: ['MT.1057', 'MT.1198', 'MT.1199', 'MT.1289', 'ZTA.21867'], permissions: ['Application.Read.All'],
  async run(g, now) {
    const apps = await g.list<unknown>('/applications?$select=id,passwordCredentials,keyCredentials,web&$expand=owners($select=id)&$top=999');
    const ids = new Set<string>();
    const rows: string[][] = [];
    let secrets = 0, expired = 0, soon = 0, long = 0, implicit = 0, orphaned = 0, unknown = 0;
    for (const raw of apps) {
      const app = registration.parse(raw);
      const issues = new Set<string>();
      function inspect({ startDateTime: start, endDateTime: end }: z.infer<typeof credential>, cert: boolean) {
        if (end === null) { unknown++; issues.add('Unknown expiry'); return; }
        if (typeof start === 'number' && start >= end) throw new Error('Incomplete Graph credential dates');
        if (end <= now) { expired++; issues.add('Expired'); return; }
        if (end <= now + 30 * day) { soon++; issues.add('Expires within 30 days'); }
        if (!cert) return;
        if (typeof start !== 'number') { unknown++; issues.add('Unknown validity'); }
        else if (start <= now && end - start > 365 * day) { long++; issues.add('Long-lived certificate'); }
      }
      if (ownerless(app, ids)) { orphaned++; issues.add('No owner'); }
      const access = app.web?.implicitGrantSettings?.enableAccessTokenIssuance;
      if (access === true) { implicit++; issues.add('Implicit access tokens'); }
      else if (access !== false) { unknown++; issues.add('Unknown grant settings'); }
      secrets += app.passwordCredentials.length;
      if (app.passwordCredentials.length) issues.add('Client secret');
      for (const secret of app.passwordCredentials) inspect(secret, false);

      // Signing and verification entries can represent the same certificate.
      // Thumbprints are case-sensitive Base64. Never merge unrelated nulls.
      const seen = new Map<string, z.infer<typeof credential>>();
      for (const key of app.keyCredentials) {
        const cert = /x509/i.test(key.type);
        const identifier = key.customKeyIdentifier ? `thumb:${key.customKeyIdentifier}` : key.keyId;
        if (cert && identifier) {
          const prior = seen.get(identifier);
          if (prior) {
            if (prior.startDateTime !== key.startDateTime || prior.endDateTime !== key.endDateTime) {
              throw new Error('Incomplete Graph certificate dates');
            }
            continue;
          }
          seen.set(identifier, key);
        }
        inspect(key, cert);
      }
      if (issues.size && rows.length < 8) rows.push([app.id, [...issues].join(', ')]);
    }
    return {
      status: secrets || expired || soon || long || implicit || orphaned ? 'wn' : unknown || !apps.length ? 'in' : 'ok',
      // The KPIs count only credentials that expired or expire within 30 days.
      ...(secrets || long || implicit || orphaned ? { beyondKpi: true as const } : {}),
      detail: `Expired credentials: ${expired}; expiring within 30 days: ${soon}; active certificates valid over 365 days: ${long}. ` +
        `Secrets: ${secrets}; apps allowing implicit access tokens: ${implicit}; ownerless apps: ${orphaned}.`,
      coverage: `${apps.length} registrations; ${unknown} unknown credential dates or grant settings. Counts can overlap.`,
      action: 'Review owners and expiry in App registrations. Rotate expiring credentials, replace secrets with federation and use authorization code with PKCE.',
      table: rows.length ? { title: 'App registrations to review (up to 8)', columns: ['App object ID', 'Review'], rows } : undefined,
    };
  },
};

const principal = ownership.extend({
  servicePrincipalType: text, accountEnabled: z.boolean(), appRoleAssignmentRequired: z.boolean(),
});

const enterpriseApps: PostureCheck = {
  id: 'enterpriseApps', service: 'entra', title: 'Enterprise app owners and explicit assignment',
  refs: ['ZTA.21867', 'MT.1075'], permissions: ['Application.Read.All'],
  async run(g) {
    const principals = await g.list<unknown>('/servicePrincipals?$select=id,servicePrincipalType,accountEnabled,appRoleAssignmentRequired&$expand=owners($select=id)&$top=100');
    const apps = new Set<string>();
    const rows: string[][] = [];
    let enabled = 0, orphaned = 0, optional = 0;
    for (const raw of principals) {
      const app = principal.parse(raw);
      if (app.servicePrincipalType !== 'Application') continue;
      const noOwner = ownerless(app, apps);
      const noAssignment = app.accountEnabled && !app.appRoleAssignmentRequired;
      if (noOwner) orphaned++;
      if (app.accountEnabled) enabled++;
      if (noAssignment) optional++;
      if ((noOwner || noAssignment) && rows.length < 8) {
        rows.push([app.id, noOwner ? 'None' : 'Present', !app.accountEnabled ? 'App disabled' : noAssignment ? 'Optional' : 'Required']);
      }
    }
    return {
      status: orphaned || optional ? 'wn' : apps.size ? 'ok' : 'in',
      detail: `Ownerless enterprise apps: ${orphaned}; enabled apps without required assignment: ${optional}.`,
      coverage: `${apps.size} application service principals (${enabled} enabled), including first-party apps. Assignment is not effective access.`,
      action: 'Assign accountable owners. Review third-party apps first and assign required users or groups before enforcing assignment.',
      table: rows.length ? { title: 'Enterprise apps to review (up to 8)', columns: ['Service principal ID', 'Owners', 'Assignment'], rows } : undefined,
    };
  },
};

const rule = z.object({
  restrictionType: text, state: z.enum(['enabled', 'disabled', 'unknownFutureValue']).nullish(),
  restrictForAppsCreatedAfterDateTime: date.nullish(), maxLifetime: z.string().duration().nullish(),
});
const restrictions = z.object({ passwordCredentials: z.array(rule), keyCredentials: z.array(rule) });
const policy = z.object({
  isEnabled: z.boolean(), applicationRestrictions: restrictions, servicePrincipalRestrictions: restrictions,
});
const passwordRules = ['passwordAddition', 'passwordLifetime', 'symmetricKeyAddition', 'symmetricKeyLifetime', 'customPasswordAddition'];

const appManagementPolicy: PostureCheck = {
  id: 'appManagementPolicy', service: 'entra', title: 'Default app credential restrictions',
  refs: ['MT.1002'], permissions: ['Policy.Read.All'],
  async run(g, now) {
    const p = policy.parse(await g.get('/policies/defaultAppManagementPolicy'));
    let active = 0, unknown = 0;
    for (const scope of [p.applicationRestrictions, p.servicePrincipalRestrictions]) {
      for (const kind of ['passwordCredentials', 'keyCredentials'] as const) {
        const types = kind === 'passwordCredentials' ? passwordRules : ['asymmetricKeyLifetime'];
        for (const r of scope[kind]) {
          if (!p.isEnabled || r.state === 'disabled' || (r.restrictForAppsCreatedAfterDateTime ?? 0) > now) continue;
          if (r.state !== 'enabled' || !types.includes(r.restrictionType)) { unknown++; continue; }
          if (r.restrictionType.endsWith('Lifetime') && (!r.maxLifetime || !/[1-9]/.test(r.maxLifetime))) {
            throw new Error('Incomplete Graph credential lifetime');
          }
          active++;
        }
      }
    }
    return {
      status: active ? 'ok' : unknown ? 'in' : 'wn',
      detail: `Default policy ${p.isEnabled ? 'enabled' : 'disabled'}; ${active} active credential restrictions, ${unknown} unknown.`,
      coverage: 'Default password and certificate rules only. Creation cutoffs, exemptions and custom policies can limit enforcement.',
      action: 'Enable credential restrictions for applications and service principals. Review lifetime limits and creation cutoffs.',
    };
  },
};

const account = z.object({
  accountEnabled: z.boolean(), signInActivity: z.object({ lastSuccessfulSignInDateTime: date.nullable() }).nullish(),
});

const staleAccounts: PostureCheck = {
  id: 'staleAccounts', service: 'entra', title: 'Inactive enabled accounts',
  refs: ['MP.NIS2.1003'], permissions: ['User.Read.All', 'AuditLog.Read.All'],
  async run(g, now) {
    const users = await g.list<unknown>(userActivityPath);
    let enabled = 0, stale = 0, unknown = 0;
    for (const raw of users) {
      const user = account.parse(raw);
      if (!user.accountEnabled) continue;
      enabled++;
      const last = user.signInActivity?.lastSuccessfulSignInDateTime;
      // This timestamp is not backfilled. Attempts (even recent ones) are not successes.
      if (typeof last !== 'number' || last > now) unknown++;
      else if (last < now - 90 * day) stale++;
    }
    return {
      status: stale ? 'wn' : unknown || !enabled ? 'in' : 'ok',
      detail: `Last successful sign-in over 90 days ago: ${stale} of ${enabled} enabled accounts. Unknown activity: ${unknown}.`,
      coverage: `${enabled} enabled accounts; successful interactive and non-interactive sign-ins. Missing history does not prove inactivity.`,
      action: 'Confirm business need and automation dependencies with account owners before disabling inactive accounts.',
    };
  },
};

const guest = z.object({
  userType: z.literal('Guest'), externalUserState: z.enum(['PendingAcceptance', 'Accepted']).nullable(),
  externalUserStateChangeDateTime: date.nullable(), createdDateTime: date.nullable(),
});

const guestInvites: PostureCheck = {
  id: 'guestInvites', service: 'entra', title: 'Aged guest invitations',
  refs: ['MT.1282'], permissions: ['User.Read.All'],
  async run(g, now) {
    const users = await g.list<unknown>("/users?$filter=userType eq 'Guest'&$select=userType,externalUserState,externalUserStateChangeDateTime,createdDateTime&$top=999");
    let pending = 0, aged = 0, unknown = 0, estimated = 0;
    for (const raw of users) {
      const user = guest.parse(raw);
      if (user.externalUserState !== 'PendingAcceptance') continue;
      pending++;
      const from = user.externalUserStateChangeDateTime ?? user.createdDateTime;
      if (from === null || from > now) { unknown++; continue; }
      if (user.externalUserStateChangeDateTime === null) estimated++;
      if (from < now - 30 * day) aged++;
    }
    return {
      status: aged ? 'wn' : unknown ? 'in' : 'ok',
      detail: `${aged} of ${pending} pending guest invitations appear older than 30 days.`,
      coverage: `Based on the latest invitation state change. Estimated from account creation: ${estimated}; unknown: ${unknown}.`,
      action: 'Confirm access with sponsors, then resend needed invitations or remove obsolete guest accounts.',
    };
  },
};

const risk = z.object({ riskState: text, riskLevel: text.nullable(), isDeleted: z.boolean().optional() });
const resolved = new Set(['none', 'confirmedSafe', 'remediated', 'dismissed']);

function riskCheck(feed: string, title: string, refs: string[], permission: string): PostureCheck {
  const user = feed === 'riskyUsers';
  const selection = user ? 'riskLevel,riskState,isDeleted' : 'riskLevel,riskState';
  return {
    id: feed, service: 'entra', title, refs, permissions: [permission],
    async run(g) {
      const rows = await g.list<unknown>(`/identityProtection/${feed}?$select=${selection}`);
      let open = 0, high = 0, medium = 0, compromised = 0, unknown = 0, deleted = 0;
      for (const raw of rows) {
        const r = risk.parse(raw);
        if (user && r.isDeleted === undefined) throw new Error('Incomplete Graph user deletion status');
        if (r.isDeleted) { deleted++; continue; }
        if (resolved.has(r.riskState)) continue;
        if (r.riskState !== 'atRisk' && r.riskState !== 'confirmedCompromised') { unknown++; continue; }
        open++;
        if (r.riskState === 'confirmedCompromised') compromised++;
        if (r.riskLevel === 'high') high++;
        if (r.riskLevel === 'medium') medium++;
      }
      return {
        status: high || compromised ? 'cr' : open ? 'wn' : unknown ? 'in' : 'ok',
        // The KPI counts high-risk users in the at-risk state only.
        ...(user && (compromised || open > high) ? { beyondKpi: true as const } : {}),
        detail: `${open} unresolved: ${high} high, ${medium} medium, ${open - high - medium} other or hidden. ${compromised} confirmed compromised.`,
        coverage: `${rows.length} ID Protection records; ${unknown} unknown states. ` +
          (user ? `${deleted} deleted users excluded.` : 'Deletion status not supplied by this feed.'),
        action: 'Investigate confirmed compromises and high risk first in Entra ID Protection. Contain affected identities before dismissing risk.',
      };
    },
  };
}

const legacy = new Set([
  'exchange activesync', 'exchange activesync clients', 'imap', 'imap4', 'mapi', 'mapi over http',
  'smtp', 'authenticated smtp', 'pop', 'pop3', 'other clients', 'exchange web services',
  'exchange online powershell', 'autodiscover', 'offline address book', 'outlook anywhere', 'reporting web services',
]);
const modern = new Set(['browser', 'modern clients', 'mobile apps and desktop clients']);
const signIn = z.object({
  createdDateTime: date, status: z.object({ errorCode: z.number().int().nonnegative() }),
  clientAppUsed: z.string().nullish(), deviceDetail: z.object({ isManaged: z.boolean().nullish() }).nullish(),
});

const signInExposure: PostureCheck = {
  id: 'signInExposure', service: 'entra', title: 'Legacy clients and unmanaged device sign-ins',
  refs: ['ZTA.21795', 'ZTA.21892'], permissions: ['AuditLog.Read.All'],
  async run(g, now) {
    const start = now - day;
    const filter = `createdDateTime ge ${new Date(start).toISOString()} and createdDateTime le ${new Date(now).toISOString()} and status/errorCode eq 0`;
    // v1.0 signIns supports $filter and $top, not $select. Keep only aggregate counts.
    const rows = await g.list<unknown>(`/auditLogs/signIns?$filter=${encodeURIComponent(filter)}&$top=1000`);
    let successes = 0, old = 0, unmanaged = 0, unknownClient = 0, unknownDevice = 0;
    for (const raw of rows) {
      const event = signIn.parse(raw);
      if (event.createdDateTime < start || event.createdDateTime > now) throw new Error('Incomplete Graph sign-in window');
      if (event.status.errorCode !== 0) continue;
      successes++;
      const client = event.clientAppUsed?.trim().toLowerCase() ?? '';
      if (legacy.has(client)) old++;
      else if (!modern.has(client)) unknownClient++;
      if (event.deviceDetail?.isManaged === false) unmanaged++;
      else if (event.deviceDetail?.isManaged !== true) unknownDevice++;
    }
    return {
      status: old || unmanaged ? 'wn' : !successes || unknownClient || unknownDevice ? 'in' : 'ok',
      detail: `Successful sign-ins in 24 hours: ${successes}. Via legacy clients: ${old}; from unmanaged devices: ${unmanaged}. Counts can overlap.`,
      coverage: `Observed events only, not policy enforcement. Unknown client: ${unknownClient}; unknown management state: ${unknownDevice}.`,
      action: 'Review sign-in logs by client and device. Migrate legacy clients and test device access requirements in report-only mode.',
    };
  },
};

export const identities: PostureCheck[] = [
  appRegistrations, enterpriseApps, appManagementPolicy, staleAccounts, guestInvites,
  riskCheck('riskyUsers', 'Unresolved risky users', ['MT.1260', 'MT.1261'], 'IdentityRiskyUser.Read.All'),
  riskCheck('riskyServicePrincipals', 'Unresolved risky service principals', ['MT.1262', 'MT.1263'], 'IdentityRiskyServicePrincipal.Read.All'),
  riskCheck('riskDetections', 'Unresolved user risk detections', ['MT.1273'], 'IdentityRiskEvent.Read.All'),
  riskCheck('servicePrincipalRiskDetections', 'Unresolved workload risk detections', ['MT.1274'], 'IdentityRiskEvent.Read.All'),
  signInExposure,
];
