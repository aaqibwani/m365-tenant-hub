import { z } from 'zod';
import type { PostureCheck } from './types';

const text = z.string().trim().min(1);
const strings = z.array(text);
const object = z.object({});
const toggle = z.object({ isEnabled: z.boolean() });
const readPolicy = ['Policy.Read.All'];

// Only inspect enabled policies. A workload identity policy may have no users.
const enabledPolicy = z.object({
  conditions: z.object({
    users: z.object({
      includeUsers: strings, includeRoles: strings.optional(), includeGroups: strings.optional(),
      excludeUsers: strings, excludeRoles: strings, excludeGroups: strings,
      excludeGuestsOrExternalUsers: object.nullish(), includeGuestsOrExternalUsers: object.nullish(),
    }).nullish(),
    clientApplications: object.nullish(),
    applications: z.object({
      includeApplications: strings, excludeApplications: strings, applicationFilter: object.nullish(),
      includeUserActions: strings.optional(), includeAuthenticationContextClassReferences: strings.optional(),
    }),
    clientAppTypes: strings.nonempty(), signInRiskLevels: strings, userRiskLevels: strings,
    authenticationFlows: z.object({ transferMethods: text }).nullish(),
    locations: object.nullish(), devices: object.nullish(), platforms: object.nullish(),
    insiderRiskLevels: text.nullish(), servicePrincipalRiskLevels: strings.nullish(),
  }).refine(c => c.users || c.clientApplications),
  grantControls: z.object({
    operator: z.enum(['AND', 'OR']), builtInControls: strings, termsOfUse: strings.optional(),
    customAuthenticationFactors: strings.optional(), authenticationStrength: z.object({ requirementsSatisfied: text.nullish() }).nullish(),
  }).nullable(),
  sessionControls: z.object({
    signInFrequency: toggle.nullish(), persistentBrowser: toggle.extend({ mode: text.nullish() }).nullish(),
  }).nullable(),
});

function inspectPolicy(input: unknown) {
  const { conditions: c, grantControls: grant, sessionControls: session } = enabledPolicy.parse(input);
  const { users, applications: apps, clientAppTypes: clients } = c;
  const noPrincipal = !c.clientApplications && !users?.includeUsers.some(u => u !== 'None') &&
    !users?.includeGroups?.length && !users?.includeRoles?.length && !users?.includeGuestsOrExternalUsers;
  const noResource = !apps.includeApplications.some(a => a !== 'None') && !apps.includeUserActions?.length &&
    !apps.includeAuthenticationContextClassReferences?.length && !apps.applicationFilter;
  const noTarget = noPrincipal || noResource;
  const exclusions = !!(users?.excludeUsers.length || users?.excludeRoles.length || users?.excludeGroups.length ||
    users?.excludeGuestsOrExternalUsers || apps.excludeApplications.length);
  const flows = c.authenticationFlows?.transferMethods.split(',').map(s => s.trim()) ?? [];
  const flow = flows.some(f => f !== 'none');
  const allOnly = (section: unknown, key: string, value: string) => {
    if (!section) return true;
    const obj = section as Record<string, unknown>;
    const inc = Array.isArray(obj[`include${key}`]) ? obj[`include${key}`] as string[] : [];
    const exc = Array.isArray(obj[`exclude${key}`]) ? obj[`exclude${key}`] as string[] : [];
    return inc.length === 1 && inc[0].toLowerCase() === value.toLowerCase() && exc.length === 0;
  };
  const broad = users?.includeUsers.includes('All') && apps.includeApplications.includes('All') &&
    !apps.applicationFilter && allOnly(c.locations, 'Locations', 'All') && !c.devices &&
    allOnly(c.platforms, 'Platforms', 'all') && !c.clientApplications &&
    !c.insiderRiskLevels && !c.servicePrincipalRiskLevels?.length;
  const noRisk = !c.signInRiskLevels.length && !c.userRiskLevels.length;
  const controls = grant?.builtInControls ?? [];
  // OR with a device, custom control or terms of use does not require MFA.
  const hasMfa = controls.includes('mfa') || grant?.authenticationStrength?.requirementsSatisfied === 'mfa';
  const mfa = hasMfa && (grant?.operator === 'AND' || (!grant?.termsOfUse?.length &&
    !grant?.customAuthenticationFactors?.length && controls.every(v => v === 'mfa') &&
    (!grant?.authenticationStrength || grant.authenticationStrength.requirementsSatisfied === 'mfa')));
  const block = controls.length === 1 && controls[0] === 'block';
  const allClients = clients.includes('all');
  const baseline = noRisk && !flow && allClients;
  const legacy = broad && noRisk && !flow && block;
  const risk = broad && allClients && !flow;
  return {
    noTarget, exclusions, optionalMfa: hasMfa && !mfa,
    combinedRisk: c.userRiskLevels.length > 0 && c.signInRiskLevels.length > 0,
    allMfa: broad && baseline && mfa,
    roleMfa: users?.includeRoles?.length && !noTarget && mfa,
    eas: legacy && (clients.includes('exchangeActiveSync') || allClients),
    other: legacy && (clients.includes('other') || allClients),
    deviceCode: broad && noRisk && allClients && block && flows.includes('deviceCodeFlow'),
    signIn: risk && !c.userRiskLevels.length && c.signInRiskLevels.includes('high') && (mfa || block),
    user: risk && !c.signInRiskLevels.length && c.userRiskLevels.includes('high') &&
      (block || (mfa && grant?.operator === 'AND' && controls.some(s => ['passwordChange', 'riskRemediation'].includes(s)))),
    frequency: !noTarget && session?.signInFrequency?.isEnabled,
    nonPersistent: !noTarget && session?.persistentBrowser?.isEnabled && session.persistentBrowser.mode === 'never',
  };
}

const caCoverage: PostureCheck = {
  id: 'caCoverage', service: 'entra', title: 'Conditional Access scope and grants',
  refs: ['MT.1006', 'MT.1007', 'MT.1010', 'MT.1049', 'MT.1052', 'MT.1184', 'CIS.M365.5.2.2.6', 'CIS.M365.5.2.2.7'],
  permissions: readPolicy,
  async run(g) {
    const all = await g.list<unknown>('/identity/conditionalAccess/policies?$select=state,conditions,grantControls,sessionControls');
    const state = z.object({ state: z.enum(['enabled', 'disabled', 'enabledForReportingButNotEnforced']) });
    const enabled = all.filter(p => state.parse(p).state === 'enabled').map(inspectPolicy);
    type Signal = keyof ReturnType<typeof inspectPolicy>;
    const count = (key: Signal, excluded?: boolean) =>
      enabled.filter(p => p[key] && (excluded === undefined || p.exclusions === excluded)).length;
    const row = (label: string, key: Signal) => [label, String(count(key, false)), String(count(key, true))];
    const patterns: Signal[] = ['allMfa', 'eas', 'other', 'deviceCode', 'signIn', 'user'];
    const missing = patterns.filter(k => !count(k)).length;
    return {
      status: missing || count('noTarget') || count('combinedRisk') ? 'wn' : 'in',
      detail: `${enabled.length}/${all.length} enabled; ${count('noTarget')} without targets, ${count('exclusions')} with user or app exclusions, ` +
        `${count('optionalMfa')} with optional MFA, ${count('combinedRisk')} combining risk types. ${missing}/${patterns.length} broad patterns absent even allowing exclusions.`,
      action: 'Use What If to verify admin coverage, emergency exclusions and split policies. Check security defaults if CA is absent.',
      coverage: 'Broad = all users and apps selected, no extra filters. User and app exclusions shown separately. Not effective access.',
      table: {
        title: 'Enabled policy counts', columns: ['Pattern', 'No exclusions', 'With exclusions'],
        rows: [
          row('Broad MFA', 'allMfa'),
          ['Broad legacy block: ActiveSync / other', ...[false, true].map(e => `${count('eas', e)} / ${count('other', e)}`)],
          row('Broad device code block', 'deviceCode'),
          row('Broad high sign-in risk: MFA or block', 'signIn'),
          row('Broad high user risk: remediation or block', 'user'),
          row('Explicit role MFA (any scope)', 'roleMfa'),
          row('Sign-in frequency (any scope)', 'frequency'),
          row('Never persist browser (any scope)', 'nonPersistent'),
        ],
      },
    };
  },
};

const guestRoles = new Map([
  ['a0b1b346-4d3e-4e8b-98f8-753987be4970', 'member-level'],
  ['10dae51f-b6af-4016-8d66-8c2a99b929b3', 'limited'],
  ['2af84b1e-32c8-42b7-82bc-daa82404023b', 'restricted'],
]);
const membership = z.object({ '@odata.type': text }).transform(m => {
  switch (m['@odata.type']) {
    case '#microsoft.graph.allDeviceRegistrationMembership': return 'all';
    case '#microsoft.graph.noDeviceRegistrationMembership': return 'none';
    case '#microsoft.graph.enumeratedDeviceRegistrationMembership': return 'selected';
    default: return 'unknown';
  }
});

export const policies: PostureCheck[] = [
  caCoverage,
  {
    id: 'namedLocations', service: 'entra', title: 'Conditional Access named locations',
    refs: ['CIS.M365.5.2.2.14'], permissions: readPolicy,
    async run(g) {
      const locations = await g.list<unknown>('/identity/conditionalAccess/namedLocations');
      let trusted = 0, ip = 0, unknown = 0;
      for (const item of locations) {
        const type = z.object({ '@odata.type': text }).parse(item)['@odata.type'];
        if (type === '#microsoft.graph.ipNamedLocation') {
          ip++;
          const location = z.object({ isTrusted: z.boolean(), ipRanges: z.array(z.object({ cidrAddress: text })).nonempty() }).parse(item);
          if (location.isTrusted) trusted++;
        } else if (type !== '#microsoft.graph.countryNamedLocation') unknown++;
      }
      return {
        status: 'in',
        detail: `${locations.length} named locations; ${trusted}/${ip} IP locations marked trusted, ${unknown} unrecognized.`,
        action: 'Confirm trusted ranges still belong to controlled networks and review policies that exclude them.',
        coverage: 'Location inventory only; no verification of ownership or policy use.',
      };
    },
  },
  {
    id: 'securityDefaults', service: 'entra', title: 'Security defaults',
    refs: ['MT.1021'], permissions: readPolicy,
    async run(g) {
      const { isEnabled } = toggle.parse(await g.get('/policies/identitySecurityDefaultsEnforcementPolicy'));
      return {
        status: isEnabled ? 'ok' : 'in',
        detail: `Security defaults are ${isEnabled ? 'enabled' : 'disabled'}.`,
        action: isEnabled ? 'Confirm user readiness for MFA registration.' : 'Verify that Conditional Access covers MFA and legacy authentication.',
        coverage: 'Tenant switch only. Conditional Access can replace security defaults.',
      };
    },
  },
  {
    id: 'authorizationPolicy', service: 'entra', title: 'Default user rights and guest visibility',
    refs: ['CIS.M365.5.1.2.2', 'MT.1068', 'CIS.M365.5.1.6.2'], permissions: readPolicy,
    async run(g) {
      const { guestUserRoleId, defaultUserRolePermissions: rights } = z.object({
        guestUserRoleId: text.uuid(),
        defaultUserRolePermissions: z.object({
          allowedToCreateApps: z.boolean(), allowedToCreateTenants: z.boolean(), allowedToCreateSecurityGroups: z.boolean(),
        }),
      }).parse(await g.get('/policies/authorizationPolicy'));
      const visibility = guestRoles.get(guestUserRoleId.toLowerCase());
      const allowed = [rights.allowedToCreateApps && 'apps', rights.allowedToCreateTenants && 'tenants',
        rights.allowedToCreateSecurityGroups && 'security groups'].filter(Boolean);
      return {
        status: allowed.length || visibility === 'member-level' ? 'wn' : visibility ? 'ok' : 'in',
        detail: `Creation allowed by default: ${allowed.join(', ') || 'none of the three'}. Guest visibility: ${visibility ?? 'unknown'}.`,
        action: 'Review creation rights against delegated roles and limit guest visibility to what collaboration requires.',
        coverage: 'Default role only: apps, tenants and security groups. Excludes Microsoft 365 group controls and role assignments.',
      };
    },
  },
  {
    id: 'consentWorkflow', service: 'entra', title: 'Admin consent requests',
    refs: ['CIS.M365.5.1.5.2', 'CISA.MS.AAD.5.3'], permissions: readPolicy,
    async run(g) {
      const { isEnabled, reviewers, notifyReviewers } = toggle.extend({
        reviewers: z.array(z.object({ query: text })).optional(), notifyReviewers: z.boolean().optional(),
      }).parse(await g.get('/policies/adminConsentRequestPolicy'));
      return {
        status: !isEnabled || reviewers?.length === 0 || notifyReviewers === false ? 'wn' : reviewers && notifyReviewers ? 'ok' : 'in',
        detail: isEnabled ? `Enabled; ${reviewers?.length ?? 'unknown'} reviewer assignments. Notifications: ${notifyReviewers === undefined ? 'unknown' : notifyReviewers ? 'on' : 'off'}.`
          : 'Users cannot request admin consent through the built-in workflow.',
        action: 'Confirm the approval route, reviewer roles and notification delivery.',
        coverage: 'Request settings only; reviewer eligibility and pending requests not checked.',
      };
    },
  },
  {
    id: 'deviceJoin', service: 'entra', title: 'Device join and local administrators',
    refs: ['MT.1070', 'CIS.M365.5.1.4.3', 'CIS.M365.5.1.4.4'], permissions: ['Policy.Read.DeviceConfiguration'],
    async run(g) {
      const { azureADJoin: { allowedToJoin: join, localAdmins: { registeringUsers: local, enableGlobalAdmins: global } } } =
        z.object({ azureADJoin: z.object({
          allowedToJoin: membership, localAdmins: z.object({ registeringUsers: membership, enableGlobalAdmins: z.boolean() }),
        }) }).parse(await g.get('/policies/deviceRegistrationPolicy'));
      return {
        status: join === 'all' || local === 'all' || global ? 'wn' : join === 'unknown' || local === 'unknown' ? 'in' : 'ok',
        detail: `Join scope: ${join}. Joining users added as local admins: ${local}. Global admins added: ${global ? 'yes' : 'no'}.`,
        action: 'Confirm who needs join rights and local administration before provisioning new devices.',
        coverage: 'Entra join policy for new devices, not existing local group membership.',
      };
    },
  },
  {
    id: 'authMethods', service: 'entra', title: 'Authentication method availability',
    refs: ['EIDSCA.AF01', 'CIS.M365.5.2.3.5'], permissions: ['Policy.Read.AuthenticationMethod'],
    async run(g) {
      const { authenticationMethodConfigurations: methods } = z.object({
        authenticationMethodConfigurations: z.array(z.object({ id: text, state: z.enum(['enabled', 'disabled']) })),
      }).parse(await g.get('/policies/authenticationMethodsPolicy'));
      const states = new Map(methods.map(m => [m.id.toLowerCase(), m.state]));
      if (states.size !== methods.length) throw new Error('Duplicate authentication method');
      const sms = states.get('sms'), voice = states.get('voice'), fido = states.get('fido2');
      return {
        status: sms === 'enabled' || voice === 'enabled' || fido === 'disabled' ? 'wn' : sms && voice && fido ? 'ok' : 'in',
        detail: `SMS: ${sms ?? 'unknown'}. Voice: ${voice ?? 'unknown'}. FIDO2: ${fido ?? 'unknown'}.`,
        action: 'Check passkey eligibility and recovery options before narrowing SMS or voice access.',
        coverage: 'Method switches only; target groups, registration and actual use can differ.',
      };
    },
  },
  {
    id: 'mfaReadiness', service: 'entra', title: 'MFA registration and capability',
    refs: ['CIS.M365.5.2.3.4'], permissions: ['AuditLog.Read.All'],
    async run(g) {
      const users = await g.list<unknown>('/reports/authenticationMethods/userRegistrationDetails');
      const registration = z.object({ isMfaRegistered: z.boolean(), isMfaCapable: z.boolean(), isAdmin: z.boolean() });
      let capable = 0, registered = 0, adminsMissing = 0;
      for (const item of users) {
        const user = registration.parse(item);
        if (user.isMfaCapable && !user.isMfaRegistered) throw new Error('Inconsistent MFA report');
        if (user.isMfaRegistered) registered++;
        if (user.isMfaCapable) capable++;
        else if (user.isAdmin) adminsMissing++;
      }
      return {
        status: !users.length ? 'in' : adminsMissing ? 'cr' : capable < users.length ? 'wn' : 'ok',
        detail: users.length ? `${capable}/${users.length} MFA capable; ${registered} registered, ${registered - capable} registered but not capable. ${adminsMissing} admins not capable.`
          : 'No registration records returned.',
        action: 'Prioritize admins, then compare registered methods with allowed methods and check guest home-tenant MFA.',
        coverage: 'Registration report including guests; excludes disabled users. Capability is not MFA enforcement.',
      };
    },
  },
];
