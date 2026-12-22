import { describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { policies } from '../src/posture/policies';

const feeds: Record<string, [string, string, string]> = {
  caCoverage: ['list', '/identity/conditionalAccess/policies', 'Policy.Read.All'],
  namedLocations: ['list', '/identity/conditionalAccess/namedLocations', 'Policy.Read.All'],
  securityDefaults: ['get', '/policies/identitySecurityDefaultsEnforcementPolicy', 'Policy.Read.All'],
  authorizationPolicy: ['get', '/policies/authorizationPolicy', 'Policy.Read.All'],
  consentWorkflow: ['get', '/policies/adminConsentRequestPolicy', 'Policy.Read.All'],
  deviceJoin: ['get', '/policies/deviceRegistrationPolicy', 'Policy.Read.DeviceConfiguration'],
  authMethods: ['get', '/policies/authenticationMethodsPolicy', 'Policy.Read.AuthenticationMethod'],
  mfaReadiness: ['list', '/reports/authenticationMethods/userRegistrationDetails', 'AuditLog.Read.All'],
};
async function run(id: string, data: unknown) {
  const [method, path, permission] = feeds[id];
  const check = policies.find(p => p.id === id)!;
  const read = vi.fn(async (_path: string) => data);
  const result = await check.run({ [method]: read } as unknown as Graph, 0);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0][0].split('?')[0]).toBe(path);
  expect(check.permissions).toEqual([permission]);
  expect(JSON.stringify(result)).not.toContain('private.example');
  return result;
}

const users = { includeUsers: ['All'], excludeUsers: [], excludeGroups: [], excludeRoles: [] };
const applications = { includeApplications: ['All'], excludeApplications: [] };
const mfa = { operator: 'OR', builtInControls: ['mfa'] };
const block = { operator: 'OR', builtInControls: ['block'] };
const policy = (conditions = {}, grantControls: unknown = mfa, sessionControls: unknown = null) => ({
  displayName: 'Admin MFA private.example', state: 'enabled', grantControls, sessionControls,
  conditions: { users, applications, clientAppTypes: ['all'], userRiskLevels: [], signInRiskLevels: [], ...conditions },
});

describe('Conditional Access policy patterns', () => {
  it('distinguishes grants, role targeting, risk, legacy clients, device code and session controls', async () => {
    const result = await run('caCoverage', [
      policy({}, { ...mfa, operator: 'AND', builtInControls: ['mfa', 'compliantDevice'] }),
      policy({ users: { ...users, includeUsers: [], includeRoles: ['role'] } }, {
        operator: 'OR', builtInControls: [], authenticationStrength: { requirementsSatisfied: 'mfa' },
      }),
      policy({ clientAppTypes: ['exchangeActiveSync'] }, block),
      policy({ clientAppTypes: ['other'] }, block),
      policy({ authenticationFlows: { transferMethods: 'authenticationTransfer, deviceCodeFlow' } }, block),
      policy({ signInRiskLevels: ['high', 'medium'] }),
      policy({ userRiskLevels: ['high'] }, { operator: 'AND', builtInControls: ['mfa', 'passwordChange'] }),
      policy({}, null, { signInFrequency: { isEnabled: true }, persistentBrowser: { isEnabled: true, mode: 'never' } }),
      { state: 'disabled' }, { state: 'enabledForReportingButNotEnforced' },
    ]);
    expect(result.detail).toContain('8/10 enabled');
    expect(result.table?.rows.map(r => r[1])).toEqual(['1', '1 / 1', '1', '1', '1', '1', '1', '1']);
    expect(result.status).toBe('in');
  });

  it('does not infer broad coverage from names, exclusions, filters, optional grants, or combined risks', async () => {
    const result = await run('caCoverage', [
      policy({ users: { ...users, excludeGroups: ['private.example'] } }),
      policy({ applications: { ...applications, excludeApplications: ['Office365'] } }),
      policy({ applications: { ...applications, includeApplications: [] } }),
      policy({ locations: { excludeLocations: ['AllTrusted'] } }),
      policy({ clientAppTypes: ['browser'] }),
      policy({}, { ...mfa, builtInControls: ['mfa', 'compliantDevice'] }),
      policy({}, { ...mfa, termsOfUse: ['id'] }),
      policy({ signInRiskLevels: ['high'], userRiskLevels: ['high'] }, block),
      policy({ authenticationFlows: { transferMethods: 'deviceCodeFlow' } }),
      policy({ clientAppTypes: ['exchangeActiveSync', 'other'] }),
      policy({}, null, { signInFrequency: { isEnabled: false }, persistentBrowser: { isEnabled: true, mode: 'always' } }),
      { ...policy(), state: 'enabledForReportingButNotEnforced' },
    ]);
    expect(result.status).toBe('wn');
    expect(result.detail).toContain('1 without targets, 2 with user or app exclusions, 2 with optional MFA');
    expect(result.detail).toContain('1 combining risk types');
    expect(result.table?.rows[0]).toEqual(['Broad MFA', '0', '2']);
    expect(result.table?.rows.map(r => r[1])).toEqual(['0', '0 / 0', '0', '0', '0', '0', '0', '0']);
  });

  it('distinguishes unassigned policies from workload and user action targets', async () => {
    const result = await run('caCoverage', [
      policy({ users: { ...users, includeUsers: ['None'] } }),
      policy({ users: null, clientApplications: { includeServicePrincipals: ['All'] } }, block),
      policy({ applications: { ...applications, includeApplications: [], includeUserActions: ['urn:user:registerdevice'] } }),
    ]);
    expect(result.detail).toContain('1 without targets');
    expect(result.table?.rows[0]).toEqual(['Broad MFA', '0', '0']);
  });

  it('counts all configured locations without disclosing networks', async () => {
    const result = await run('namedLocations', [
      ...Array.from({ length: 12 }, () => ({
        '@odata.type': '#microsoft.graph.ipNamedLocation', isTrusted: true, ipRanges: [{ cidrAddress: '192.0.2.0/24' }],
      })),
      { '@odata.type': '#microsoft.graph.countryNamedLocation' },
    ]);
    expect(result.detail).toContain('13 named locations; 12/12');
    expect(JSON.stringify(result)).not.toContain('192.0.2');
  });
});

describe('Entra policy observations', () => {
  it('treats disabled defaults as context, and checks consent routing independently', async () => {
    expect((await run('securityDefaults', { isEnabled: false })).status).toBe('in');
    expect((await run('consentWorkflow', { isEnabled: true, reviewers: [] })).status).toBe('wn');
    expect((await run('consentWorkflow', {
      isEnabled: true, reviewers: [{ query: '/users/private.example' }], notifyReviewers: true,
    })).status).toBe('ok');
  });

  it('reports creation rights and does not assume unknown guest roles are restricted', async () => {
    const rights = { allowedToCreateApps: false, allowedToCreateSecurityGroups: false, allowedToCreateTenants: false };
    const result = await run('authorizationPolicy', {
      guestUserRoleId: 'a0b1b346-4d3e-4e8b-98f8-753987be4970', defaultUserRolePermissions: { ...rights, allowedToCreateTenants: true },
    });
    expect(result.detail).toContain('tenants. Guest visibility: member-level');
    expect((await run('authorizationPolicy', {
      guestUserRoleId: '00000000-0000-0000-0000-000000000000', defaultUserRolePermissions: rights,
    })).status).toBe('in');
  });

  it('distinguishes join rights from automatic local admin assignments', async () => {
    const result = await run('deviceJoin', { azureADJoin: {
      allowedToJoin: { '@odata.type': '#microsoft.graph.enumeratedDeviceRegistrationMembership' },
      localAdmins: { registeringUsers: { '@odata.type': '#microsoft.graph.allDeviceRegistrationMembership' }, enableGlobalAdmins: false },
    } });
    expect(result.status).toBe('wn');
    expect(result.detail).toContain('selected. Joining users added as local admins: all');
  });

  it('distinguishes unknown method state from disabled and ignores external method names', async () => {
    const methods = [{ id: 'Fido2', state: 'enabled' }, { id: 'private.example', state: 'enabled' }];
    expect((await run('authMethods', { authenticationMethodConfigurations: methods })).status).toBe('in');
    methods.push({ id: 'Sms', state: 'enabled' });
    expect((await run('authMethods', { authenticationMethodConfigurations: methods })).status).toBe('wn');
  });

  it('counts registered but not capable separately from unregistered users', async () => {
    const result = await run('mfaReadiness', [
      { isAdmin: true, isMfaRegistered: true, isMfaCapable: false, userPrincipalName: 'a@private.example' },
      { isAdmin: false, isMfaRegistered: false, isMfaCapable: false },
      { isAdmin: false, isMfaRegistered: true, isMfaCapable: true },
    ]);
    expect(result.status).toBe('cr');
    expect(result.detail).toContain('1/3 MFA capable; 2 registered, 1 registered but not capable');
    expect((await run('mfaReadiness', [])).status).toBe('in');
  });

  it.each([
    ['caCoverage', [policy(), policy({ userRiskLevels: null })]],
    ['namedLocations', [{ '@odata.type': '#microsoft.graph.ipNamedLocation' }]],
    ['securityDefaults', { isEnabled: 'false' }],
    ['authorizationPolicy', { defaultUserRolePermissions: {} }],
    ['consentWorkflow', { isEnabled: true, reviewers: [{}] }],
    ['deviceJoin', { azureADJoin: {} }],
    ['authMethods', { authenticationMethodConfigurations: [{ id: 'Sms', state: false }] }],
    ['mfaReadiness', [{ isAdmin: false, isMfaRegistered: true, isMfaCapable: null }]],
  ] as const)('rejects malformed %s data', async (id, data) => {
    await expect(run(id, data)).rejects.toThrow();
  });
});
