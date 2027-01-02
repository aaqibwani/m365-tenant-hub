import { z } from 'zod';
import { buildList, day, text, words, yesNo, type StoredItem, type StoredList } from './core';
import { hasMore, names, type LiveKind, type LiveSection } from './live';

const byTitle = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title);

export function person(name: unknown, upn: unknown): { title: string; subtitle?: string } {
  const address = text(upn);
  const title = text(name) || address || 'Unnamed account';
  return { title, ...(address && address !== title ? { subtitle: address } : {}) };
}

/**
 * Builds both MFA lists from the same rows that produce the KPI counts. An admin can be on the
 * second list only: registered, but not with a method that the tenant allows.
 */
export function usersWithoutMfa(unregistered: any[], adminsNotCapable?: any[]): StoredList {
  const missing = new Set(unregistered);
  const admins = new Set(adminsNotCapable);
  const items = [...new Set([...missing, ...admins])]
    .map((u, i): StoredItem & { admin: boolean } => {
      const admin = Boolean(u.isAdmin);
      const id = text(u.id);
      const methods = Array.isArray(u.methodsRegistered) ? u.methodsRegistered.filter((m: unknown) => text(m)).map(words) : [];
      return {
        admin,
        id: id || `row-${i}`,
        ...(id ? { live: id } : {}),
        ...person(u.userDisplayName, u.userPrincipalName),
        cells: [admin ? 'Yes' : 'No'],
        tags: [...(missing.has(u) ? ['all'] : []), ...(admins.has(u) ? ['admins'] : [])],
        sections: [{
          title: 'MFA registration',
          state: 'ready',
          fields: [
            { label: 'Admin role', value: admin ? 'Yes' : 'No' },
            { label: 'User type', value: words(u.userType) },
            { label: 'MFA capable', value: yesNo(u.isMfaCapable) },
            { label: 'Registered methods', value: methods.join(', ') || 'None' },
            { label: 'Password reset enabled', value: yesNo(u.isSsprEnabled) },
            { label: 'Password reset registered', value: yesNo(u.isSsprRegistered) },
            { label: 'Report updated', value: day(u.lastUpdatedDateTime) },
          ],
        }],
      };
    })
    .sort((a, b) => Number(b.admin) - Number(a.admin) || byTitle(a, b))
    .map(({ admin: _admin, ...item }) => item);
  return buildList('users-without-mfa', items, ['all', ...(adminsNotCapable ? ['admins'] : [])]);
}

export interface DirectoryUser {
  id: string; name?: unknown; upn?: unknown; type: string | null; enabled: boolean; lastSignIn?: number; tags: string[];
}

export function directoryUsers(users: DirectoryUser[], tags: string[]): StoredList {
  const items = users.map((u): StoredItem => {
    const last = u.lastSignIn === undefined ? 'Unknown' : new Date(u.lastSignIn).toISOString().slice(0, 10);
    return {
      id: u.id, live: u.id, ...person(u.name, u.upn), tags: u.tags,
      cells: [u.type ?? 'Unknown', last],
      sections: [{
        title: 'Directory record', state: 'ready', fields: [
          { label: 'User type', value: u.type ?? 'Unknown' },
          { label: 'Sign-in', value: u.enabled ? 'Enabled' : 'Blocked' },
          { label: 'Last successful sign-in', value: last },
        ],
      }],
    };
  });
  return buildList('users', items.sort(byTitle), tags);
}

export function riskyUsers(rows: any[], total: number, notes: StoredList['notes']): StoredList {
  const items = rows.map((u, i): StoredItem => {
    const id = text(u.id);
    return {
      id: id || `row-${i}`, ...(id ? { live: id } : {}), ...person(u.userDisplayName, u.userPrincipalName), tags: ['all'],
      cells: [day(u.riskLastUpdatedDateTime)],
      sections: [{
        title: 'Risk', state: 'ready', fields: [
          { label: 'Risk level', value: words(u.riskLevel) },
          { label: 'Risk state', value: words(u.riskState) },
          { label: 'Risk detail', value: text(u.riskDetail) && u.riskDetail !== 'none' ? words(u.riskDetail) : 'None' },
          { label: 'Risk updated', value: day(u.riskLastUpdatedDateTime) },
        ],
      }],
    };
  });
  return buildList('risky-users', items.sort((a, b) => b.cells[0].localeCompare(a.cells[0]) || byTitle(a, b)), ['all'], { totals: { all: total }, notes });
}

export interface AppCredential { appId?: unknown; app: string; type: string; left: number; end?: unknown }

/** One item per credential, like the KPI. Key IDs and hints are never stored. */
export function appCredentials(expiring: AppCredential[]): StoredList {
  return buildList('credentials', expiring.map((c, i): StoredItem => {
    const appId = text(c.appId);
    return {
      id: `${appId || `row-${i}`}:${c.type}:${day(c.end)}`, ...(appId ? { live: appId } : {}),
      title: text(c.app) || 'Unnamed app', tags: [c.left <= 0 ? 'expired' : 'expiring'],
      cells: [c.type, day(c.end)],
      sections: [{
        title: 'Credential', state: 'ready', fields: [
          { label: 'Type', value: c.type },
          { label: 'Expires', value: day(c.end) },
          { label: 'Status', value: c.left <= 0 ? 'Expired' : `${c.left} ${c.left === 1 ? 'day' : 'days'} left` },
        ],
      }],
    };
  }), ['expired', 'expiring']);
}

export interface ExpiringApp { appId?: unknown; app?: unknown; type: string; end: number; left: number }

/** One item per app, by the credential that keeps it working the longest. */
export function expiringApps(apps: ExpiringApp[]): StoredList {
  return buildList('expiring-apps', apps.map((a, i): StoredItem => {
    const appId = text(a.appId);
    const end = new Date(a.end).toISOString();
    return {
      id: appId || `row-${i}`, ...(appId ? { live: appId } : {}),
      title: text(a.app) || 'Unnamed app', tags: ['all'], cells: [a.type, day(end)],
      sections: [{
        title: 'Last valid credential', state: 'ready', fields: [
          { label: 'Type', value: a.type },
          { label: 'Expires (UTC)', value: end.slice(0, 16).replace('T', ' ') },
          { label: 'Status', value: `${a.left} ${a.left === 1 ? 'day' : 'days'} left` },
        ],
      }],
    };
  }), ['all']);
}

const METHOD_NAMES: Record<string, string> = {
  '#microsoft.graph.emailAuthenticationMethod': 'Email (password reset only)',
  '#microsoft.graph.externalAuthenticationMethod': 'External provider',
  '#microsoft.graph.fido2AuthenticationMethod': 'Passkey or security key (FIDO2)',
  '#microsoft.graph.microsoftAuthenticatorAuthenticationMethod': 'Microsoft Authenticator',
  '#microsoft.graph.passwordAuthenticationMethod': 'Password',
  '#microsoft.graph.phoneAuthenticationMethod': 'Phone',
  '#microsoft.graph.platformCredentialAuthenticationMethod': 'Platform credential',
  '#microsoft.graph.qrCodePinAuthenticationMethod': 'QR code and PIN',
  '#microsoft.graph.softwareOathAuthenticationMethod': 'Authenticator app code (OATH)',
  '#microsoft.graph.temporaryAccessPassAuthenticationMethod': 'Temporary Access Pass',
  '#microsoft.graph.windowsHelloForBusinessAuthenticationMethod': 'Windows Hello for Business',
};

const account = z.object({
  accountEnabled: z.boolean().nullish(), department: z.string().nullish(), jobTitle: z.string().nullish(),
  createdDateTime: z.string().nullish(), onPremisesSyncEnabled: z.boolean().nullish(),
});
const collection = z.object({ value: z.array(z.object({
  '@odata.type': z.string().optional(), displayName: z.string().nullish(), userPrincipalName: z.string().nullish(),
})) });

export const accountSection: LiveSection = {
  title: 'Account',
  permission: 'User.Read.All',
  path: '?$select=accountEnabled,department,jobTitle,createdDateTime,onPremisesSyncEnabled',
  read(body) {
    const u = account.parse(body);
    return {
      fields: [
        { label: 'Sign-in', value: u.accountEnabled === true ? 'Enabled' : u.accountEnabled === false ? 'Blocked' : 'Unknown' },
        { label: 'Department', value: text(u.department) || 'Not set' },
        { label: 'Job title', value: text(u.jobTitle) || 'Not set' },
        { label: 'Created', value: day(u.createdDateTime) },
        { label: 'Synced from on-premises', value: u.onPremisesSyncEnabled ? 'Yes' : 'No' },
      ],
    };
  },
};

export const ownersSection = (permission: string): LiveSection => ({
  title: 'Owners',
  permission,
  path: '/owners?$select=id,displayName,userPrincipalName',
  read(body) {
    const { value } = collection.parse(body);
    if (!value.length) return { note: 'No owners are assigned.' };
    const labels = value.map((o) => [text(o.displayName), text(o.userPrincipalName)].filter(Boolean).join(' · '));
    if (!labels.some(Boolean)) return { note: `${value.length} owners, but Graph did not return their names. Check User.Read.All.` };
    return names(labels, value.length, hasMore(body));
  },
});

export const userKind: LiveKind = {
  id: z.string().uuid(),
  base: '/users',
  gone: 'This account no longer exists in Entra ID.',
  sections: [
    accountSection,
    {
      // Method types only. Numbers, addresses, device names and key IDs are dropped here.
      title: 'Authentication methods',
      permission: 'UserAuthenticationMethod.Read.All',
      path: '/authentication/methods',
      read(body) {
        const types = collection.parse(body).value.map((m) => {
          const type = m['@odata.type'] ?? '';
          return Object.hasOwn(METHOD_NAMES, type) ? METHOD_NAMES[type] : 'Other method';
        });
        return types.length ? { values: [...new Set(types)] } : { note: 'No methods are registered.' };
      },
    },
    {
      title: 'Groups and roles',
      permission: 'User.Read.All and Group.Read.All',
      path: '/transitiveMemberOf',
      read(body) {
        const { value } = collection.parse(body);
        const labels = value.map((m) => text(m.displayName));
        if (!value.length) return { note: 'No group or role memberships.' };
        if (!labels.some(Boolean)) {
          return { note: `${value.length}${hasMore(body) ? ' or more' : ''} memberships, but Graph did not return their names. Check Group.Read.All.` };
        }
        return names(labels, value.length, hasMore(body));
      },
    },
  ],
};

export const credentialKind: LiveKind = {
  id: z.string().uuid(),
  base: '/applications',
  gone: 'This app registration no longer exists.',
  sections: [ownersSection('Application.Read.All')],
};