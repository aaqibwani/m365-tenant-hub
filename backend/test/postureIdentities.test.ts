import { describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { identities } from '../src/posture/identities';

const now = Date.parse('2026-06-10T12:00:00Z');
const at = (days: number) => new Date(now + days * 86_400_000).toISOString();
const guid = (n: number) => `12345678-abcd-4abc-8def-${String(n).padStart(12, '0')}`;
const check = (id: string) => identities.find(c => c.id === id)!;
const run = (id: string, response: unknown) => {
  const read = vi.fn().mockResolvedValue(response);
  const graph = id === 'appManagementPolicy' ? { get: read } : { list: read };
  return check(id).run(graph as unknown as Graph, now).then(result => {
    expect(read).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('private');
    return { ...result, path: decodeURIComponent(read.mock.calls[0][0]) };
  });
};

const owned = { id: guid(1), owners: [{ id: guid(99), displayName: 'private owner' }] };
const app = {
  ...owned, passwordCredentials: [], keyCredentials: [],
  web: { implicitGrantSettings: { enableAccessTokenIssuance: false, enableIdTokenIssuance: true } },
};
const sp = { ...owned, servicePrincipalType: 'Application', accountEnabled: true, appRoleAssignmentRequired: true };
const cert = {
  type: 'AsymmetricX509Cert', customKeyIdentifier: 'privateThumb', keyId: 'privateKeyId',
  startDateTime: at(-336), endDateTime: at(30), key: 'private key data',
};

describe('Entra app posture', () => {
  it('deduplicates by thumbprint within one app, not across apps; excludes future, expired and exactly 365-day certs from lifetime counts', async () => {
    const result = await run('appRegistrations', [
      {
        ...app, owners: [], web: { implicitGrantSettings: { enableAccessTokenIssuance: true } },
        passwordCredentials: [{ endDateTime: at(7), hint: 'private hint' }, { endDateTime: at(0) }],
        keyCredentials: [
          cert, { ...cert, keyId: 'different', usage: 'Sign' },
          { ...cert, customKeyIdentifier: null, keyId: 'a', startDateTime: at(-500), endDateTime: at(-1) },
          { ...cert, customKeyIdentifier: null, keyId: 'b', startDateTime: at(1), endDateTime: at(500) },
          { ...cert, customKeyIdentifier: null, keyId: 'c', startDateTime: at(-335) },
        ],
      },
      { ...app, id: guid(2), keyCredentials: [cert] },
    ]);
    expect(result.path).toMatch(/^\/applications\?.*\$expand=owners\(\$select=id\)/);
    expect(result.status).toBe('wn');
    expect(result.detail).toMatch(/Expired credentials: 2; expiring within 30 days: 4; active certificates valid over 365 days: 2/);
    expect(result.detail).toContain('Secrets: 2; apps allowing implicit access tokens: 1; ownerless apps: 1');
    expect(JSON.stringify(result)).not.toContain(guid(99));
    expect((await run('appRegistrations', [app])).status).toBe('ok');
    expect((await run('appRegistrations', [{ ...app, web: null }])).status).toBe('in');
    expect((await run('appRegistrations', [{ ...app, keyCredentials: [{ ...cert, endDateTime: null }] }])).status).toBe('in');
  });

  it('counts every ownerless app but limits evidence to eight app IDs', async () => {
    for (const [id, item] of [['appRegistrations', app], ['enterpriseApps', sp]] as const) {
      const result = await run(id, Array.from({ length: 12 }, (_, i) => ({ ...item, id: guid(i), owners: [] })));
      expect(result.detail).toMatch(/ownerless .*apps: 12/i);
      expect(result.table?.rows).toHaveLength(8);
    }
  });

  it('separates disabled apps from assignment gaps and excludes managed identities', async () => {
    const result = await run('enterpriseApps', [
      sp, { ...sp, id: guid(2), appRoleAssignmentRequired: false },
      { ...sp, id: guid(3), owners: [], accountEnabled: false, appRoleAssignmentRequired: false },
      { ...sp, id: guid(4), owners: [], servicePrincipalType: 'ManagedIdentity', appRoleAssignmentRequired: false },
    ]);
    expect(result.path).toMatch(/^\/servicePrincipals\?.*\$expand=owners\(\$select=id\)/);
    expect(result.detail).toContain('Ownerless enterprise apps: 1; enabled apps without required assignment: 1');
    expect(result.coverage).toContain('3 application service principals (2 enabled)');
    expect(result.table?.rows).toHaveLength(2);
  });

  it('rejects missing, malformed, truncated and duplicate app evidence', async () => {
    for (const [id, item] of [['appRegistrations', app], ['enterpriseApps', sp]] as const) {
      for (const change of [
        { owners: undefined }, { owners: [null] }, { owners: [{ id: '' }] },
        { owners: [], 'owners@odata.nextLink': 'https://graph.microsoft.com/v1.0/next' },
        { 'owners@odata.count': 2 },
      ]) await expect(run(id, [{ ...item, ...change }])).rejects.toThrow();
      await expect(run(id, [item, item])).rejects.toThrow();
    }
    await expect(run('appRegistrations', [{ ...app, passwordCredentials: [{ endDateTime: 'invalid' }] }])).rejects.toThrow();
    await expect(run('enterpriseApps', [{ ...sp, appRoleAssignmentRequired: 'false' }])).rejects.toThrow();
  });

  it('requires the enabled default policy and a currently enabled credential restriction', async () => {
    const base = { passwordCredentials: [], keyCredentials: [] };
    const policy = { isEnabled: true, applicationRestrictions: base, servicePrincipalRestrictions: base };
    const rule = { restrictionType: 'asymmetricKeyLifetime', state: 'enabled', maxLifetime: 'P365D' };
    const withRule = (change: object) => ({ ...policy, servicePrincipalRestrictions: { ...base, keyCredentials: [{ ...rule, ...change }] } });
    expect(await run('appManagementPolicy', withRule({}))).toMatchObject({ status: 'ok', path: '/policies/defaultAppManagementPolicy' });
    expect((await run('appManagementPolicy', policy)).status).toBe('wn');
    expect((await run('appManagementPolicy', { ...withRule({}), isEnabled: false })).status).toBe('wn');
    expect((await run('appManagementPolicy', withRule({ state: 'disabled' }))).status).toBe('wn');
    expect((await run('appManagementPolicy', withRule({ restrictForAppsCreatedAfterDateTime: at(1) }))).status).toBe('wn');
    expect((await run('appManagementPolicy', withRule({ state: 'unknownFutureValue' }))).status).toBe('in');
    for (const maxLifetime of [null, 'P0D', 'invalid']) {
      await expect(run('appManagementPolicy', withRule({ maxLifetime }))).rejects.toThrow();
    }
  });
});

describe('Entra accounts and observed sign-ins', () => {
  it('uses only successful sign-ins and does not equate missing activity with inactivity', async () => {
    const user = { accountEnabled: true, signInActivity: { lastSuccessfulSignInDateTime: at(-91), lastSignInDateTime: at(-1) } };
    const result = await run('staleAccounts', [
      user, { ...user, accountEnabled: false }, { accountEnabled: true },
      { ...user, signInActivity: { lastSuccessfulSignInDateTime: at(-90) } },
    ]);
    expect(result.path).toMatch(/^\/users\?.*signInActivity.*\$top=500/);
    expect(result.detail).toContain('1 of 3 enabled accounts. Unknown activity: 1');
    expect((await run('staleAccounts', [{ ...user, signInActivity: null }])).status).toBe('in');
    await expect(run('staleAccounts', [{ ...user, signInActivity: { lastSuccessfulSignInDateTime: 'invalid' } }])).rejects.toThrow();
  });

  it('uses the invitation state change first and reports estimates and unknown ages separately', async () => {
    const guest = { userType: 'Guest', externalUserState: 'PendingAcceptance', externalUserStateChangeDateTime: at(-31), createdDateTime: at(-90) };
    const result = await run('guestInvites', [
      guest, { ...guest, externalUserState: 'Accepted' }, { ...guest, externalUserStateChangeDateTime: at(-30) },
      { ...guest, externalUserStateChangeDateTime: null }, { ...guest, externalUserStateChangeDateTime: null, createdDateTime: null },
    ]);
    expect(result.path).not.toContain('signInActivity');
    expect(result.detail).toContain('2 of 4 pending');
    expect(result.coverage).toContain('Estimated from account creation: 1; unknown: 1');
  });

  const event = { createdDateTime: at(-0.5), status: { errorCode: 0 }, clientAppUsed: 'Browser', deviceDetail: { isManaged: true }, userId: 'private' };
  it('counts only successes, separates unknown devices and respects the v1.0 sign-in query options', async () => {
    const result = await run('signInExposure', [
      event, { ...event, clientAppUsed: 'IMAP', deviceDetail: { isManaged: false } },
      { ...event, clientAppUsed: 'SMTP', status: { errorCode: 50076 }, deviceDetail: { isManaged: false } },
      { ...event, clientAppUsed: 'Other clients', deviceDetail: null },
    ]);
    expect(result.path).toContain(`/auditLogs/signIns?$filter=createdDateTime ge ${at(-1)} and createdDateTime le ${at(0)} and status/errorCode eq 0`);
    expect(result.path).not.toContain('$select');
    expect(result.detail).toContain('24 hours: 3. Via legacy clients: 2; from unmanaged devices: 1');
    expect(result.coverage).toContain('unknown management state: 1');
    expect((await run('signInExposure', [event])).status).toBe('ok');
    for (const rows of [[], [{ ...event, deviceDetail: {} }], [{ ...event, clientAppUsed: 'new-client' }]]) {
      expect((await run('signInExposure', rows)).status).toBe('in');
    }
    await expect(run('signInExposure', [{ ...event, createdDateTime: at(-2) }])).rejects.toThrow();
    await expect(run('signInExposure', [{ ...event, status: { errorCode: '0' } }])).rejects.toThrow();
  });
});

describe('Entra ID Protection', () => {
  const record = { id: 'private', userPrincipalName: 'private', riskLevel: 'high', riskState: 'atRisk', isDeleted: false };
  it.each(['riskyUsers', 'riskyServicePrincipals', 'riskDetections', 'servicePrincipalRiskDetections'])(
    'keeps %s independent and aggregate-only, counting confirmed compromise even with hidden severity', async id => {
      const result = await run(id, [
        { ...record, riskLevel: 'hidden', riskState: 'confirmedCompromised' }, { ...record, riskLevel: 'medium' },
        ...['none', 'dismissed', 'confirmedSafe', 'remediated'].map(riskState => ({ ...record, riskState })),
      ]);
      expect(result.path).toBe(`/identityProtection/${id}?$select=riskLevel,riskState${id === 'riskyUsers' ? ',isDeleted' : ''}`);
      expect(result.status).toBe('cr');
      expect(result.detail).toMatch(/2 unresolved: 0 high, 1 medium.*1 confirmed compromised/);
      expect((await run(id, [{ ...record, riskState: 'unknownFutureValue' }])).status).toBe('in');
      expect((await run(id, [{ ...record, riskLevel: 'medium' }])).status).toBe('wn');
      expect((await run(id, [record])).status).toBe('cr');
      expect((await run(id, [])).status).toBe('ok');
    },
  );

  it('excludes deleted users without requiring a nonexistent deletion field on workloads', async () => {
    expect((await run('riskyUsers', [{ ...record, isDeleted: true }])).status).toBe('ok');
    const workload = { riskState: 'atRisk', riskLevel: 'high', isEnabled: false };
    expect((await run('riskyServicePrincipals', [workload])).status).toBe('cr');
    await expect(run('riskyUsers', [workload])).rejects.toThrow();
  });
});

it('exposes unique read-only Entra opt-ins and propagates malformed or unavailable feeds', async () => {
  expect(new Set(identities.map(c => c.id)).size).toBe(10);
  for (const item of identities) {
    expect(item.service).toBe('entra');
    expect(item.id).toMatch(/^[a-z][a-zA-Z]+$/);
    expect(item.permissions.every(p => p.endsWith('.Read.All'))).toBe(true);
    await expect(run(item.id, [{}])).rejects.toThrow();
    const read = vi.fn().mockRejectedValue(new Error('Graph 403'));
    await expect(item.run({ list: read, get: read } as unknown as Graph, now)).rejects.toThrow('Graph 403');
  }
});
