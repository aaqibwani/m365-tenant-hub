import { expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { governance } from '../src/posture/governance';

const now = Date.parse('2026-01-01T00:00:00Z');
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ga = '62e90394-69f5-4237-9190-012177145e10';
const pra = 'e8611ab8-c189-46e8-94e1-60213ab1f814';
const run = (name: string, data: unknown[]) => governance.find(c => c.id === name)!
  .run({ list: async () => data } as unknown as Graph, now);

it('uses distinct Entra opt-ins, relative v1 reads and no healthy empty responses', async () => {
  expect(new Set(governance.map(c => c.id)).size).toBe(governance.length);
  for (const c of governance) {
    expect(c.service).toBe('entra');
    expect(c.permissions.every(p => p.includes('.Read.') && !p.includes('Write'))).toBe(true);
    const list = vi.fn().mockResolvedValue([]);
    expect((await c.run({ list } as unknown as Graph, now)).status).not.toBe('ok');
    expect(list).toHaveBeenCalledWith(expect.stringMatching(/^\/(?!beta|\/)/));
    await expect(run(c.id, [{}])).rejects.toThrow();
    list.mockRejectedValue(new Error('Graph 403'));
    await expect(c.run({ list } as unknown as Graph, now)).rejects.toThrow('Graph 403');
  }
});

const grant = { roleDefinitionId: ga, principalId: id(1), directoryScopeId: '/' };
it('counts distinct direct tenant Global Administrator principals, retaining totals beyond eight', async () => {
  const grants = Array.from({ length: 10 }, (_, i) => ({ ...grant, principalId: id(i) }));
  const result = await run('globalAdmins', [...grants, grant, { ...grant, roleDefinitionId: pra },
    { ...grant, principalId: id(11), directoryScopeId: '/administrativeUnits/example' }]);
  expect(result.status).toBe('wn');
  expect(result.detail).toContain('10 distinct');
  expect(result.table?.rows).toHaveLength(8);
  expect((await run('globalAdmins', grants.slice(0, 4))).status).toBe('ok');
  expect((await run('globalAdmins', grants.slice(0, 5))).status).toBe('wn');
});

it('distinguishes active, permanent, activated, inherited and out-of-window instances', async () => {
  const base = { ...grant, memberType: 'Direct', assignmentType: 'Assigned', startDateTime: null, endDateTime: null };
  const until = '2027-01-01T00:00:00Z';
  const result = await run('standingAdmins', [base, { ...base, roleDefinitionId: pra, endDateTime: until },
    { ...base, startDateTime: until }, { ...base, endDateTime: new Date(now).toISOString() },
    { ...base, memberType: 'Group' }, { ...base, assignmentType: 'Activated', endDateTime: until }]);
  expect(result.detail).toContain('2 standing (1 without expiry), 1 activated; 1 standing Global');
  expect(result.table?.rows).toHaveLength(2);
  await expect(run('standingAdmins', [{ ...base, endDateTime: 'yesterday' }])).rejects.toThrow();
});

const approvers = [{ '@odata.type': '#microsoft.graph.singleUser', userId: id(1) }];
const approve = { id: 'Approval_EndUser_Assignment', setting: { isApprovalRequired: true, approvalStages: [{ primaryApprovers: approvers }] } };
const notify = { id: 'Notification_Admin_EndUser_Assignment', isDefaultRecipientsEnabled: true, notificationRecipients: [], notificationLevel: 'All' };
const pim = (roleDefinitionId: string, rules: unknown[] = [approve, notify]) => ({ roleDefinitionId, policy: { rules } });
it('requires both roles, configured approval stages and admin activation notifications', async () => {
  expect((await run('pimActivation', [pim(ga), pim(pra)])).status).toBe('ok');
  expect((await run('pimActivation', [pim(ga)])).status).toBe('in');
  const off = { ...approve, setting: { isApprovalRequired: false, approvalStages: [] } };
  const result = await run('pimActivation', [
    pim(ga, [off, notify]), pim(pra, [{ ...approve, setting: { ...approve.setting, approvalStages: [] } }, { ...notify, isDefaultRecipientsEnabled: false }]),
  ]);
  expect(result.status).toBe('wn');
  expect(result.table?.rows).toEqual([['Global', 'Off', 'All'], ['Privileged Role', 'No approvers', 'No recipients']]);
  await expect(run('pimActivation', [pim(ga), pim(ga)])).rejects.toThrow();
});

it('recognizes explicit monthly guest and role queries; rejects completed, slow or guest-only role evidence', async () => {
  const range = { type: 'noEnd', startDate: '2025-01-01' };
  const guest = { query: "./members/microsoft.graph.user/?$filter=(userType eq 'Guest')" };
  const scope = { principalScopes: [guest], resourceScopes: [{ query: `/roleManagement/directory/roleDefinitions/${ga}` }] };
  const definition = { status: 'InProgress', scope, settings: { recurrence: { range, pattern: { type: 'weekly', interval: 4 } } } };
  const roles = [ga, pra, '29232cdf-9323-42fd-ade2-1d097af3e4de', 'f28a1f50-f6e7-4571-818b-6a12f2af6b6c',
    '69091246-20e8-4a56-aa4d-066075b2a7a8', '194ae4cb-b126-40b2-bd5b-6091b380977d'];
  const reviews = roles.map(role => ({ ...definition, scope: { query: `/roleManagement/directory/roleDefinitions/${role}` } }));
  expect((await run('accessReviews', [definition, ...reviews])).status).toBe('ok');
  const result = await run('accessReviews', [definition, ...reviews.slice(2), { ...reviews[0], status: 'Completed' },
    { ...reviews[1], settings: { recurrence: { range, pattern: { type: 'absoluteMonthly', interval: 3 } } } }]);
  expect(result.status).toBe('wn');
  expect(result.detail).toContain('Not confirmed: Global, Privileged Role.');
});

it('detects missing policies, approval gaps and elapsed assignment end dates; rejects truncated expansions', async () => {
  const p = { id: id(1), allowedTargetScope: 'allMemberUsers', expiration: { type: 'afterDuration', duration: 'P30D' },
    requestApprovalSettings: { isApprovalRequiredForAdd: true, stages: [{ primaryApprovers: approvers }] } };
  const pkg = { id: id(2), assignmentPolicies: [p] };
  expect((await run('accessPackagePolicies', [pkg])).status).toBe('ok');
  const result = await run('accessPackagePolicies', [{ id: id(3), assignmentPolicies: [] }, { ...pkg, assignmentPolicies: [
    { ...p, expiration: { type: 'afterDateTime', endDateTime: new Date(now).toISOString() },
      requestApprovalSettings: { isApprovalRequiredForAdd: true, stages: [{ primaryApprovers: [] }] } },
  ] }]);
  expect(result.table?.rows.map(r => r[2])).toEqual(['No assignment policy', 'Past end date; Missing approvers']);
  await expect(run('accessPackagePolicies', [{ ...pkg, 'assignmentPolicies@odata.nextLink': 'more' }])).rejects.toThrow();
});

it('bounds catalog reads and only labels unused resources after checking every package', async () => {
  const check = governance.find(c => c.id === 'catalogResources')!;
  const role = { id: id(1) };
  const resource = { id: id(2), roles: [role], originSystem: 'AadGroup', originId: id(3) };
  const get = vi.fn().mockResolvedValue({ resourceRoleScopes: [{ role, scope: { id: id(4) } }] });
  const catalog = (count: number) => [{ id: id(5), accessPackages: Array.from({ length: count }, (_, i) => ({ id: id(i + 6) })) }];
  const list = vi.fn().mockResolvedValueOnce(catalog(40)).mockResolvedValueOnce([resource, { ...resource, id: id(55), roles: [{ id: id(56) }] }])
    .mockResolvedValueOnce([{ id: resource.originId }]);
  const graph = { list, get } as unknown as Graph;
  const partial = await check.run(graph, 0);
  expect(get).toHaveBeenCalledTimes(8);
  expect(partial.status).toBe('in');
  expect(partial.coverage).toContain('8/40');
  expect(partial.table).toBeUndefined();
  list.mockResolvedValueOnce(catalog(1)).mockResolvedValueOnce([resource]).mockResolvedValueOnce([]);
  get.mockResolvedValueOnce({ resourceRoleScopes: [{ role: null, scope: null }] });
  const result = await check.run(graph, 0);
  expect(result.table?.rows.map(r => r[1])).toEqual(['Unresolved role or scope', 'Group not found', 'No package uses this resource']);
});

it('counts public groups and dynamic user/device memberOf rules separately without returning rule text', async () => {
  const group = { id: id(1), groupTypes: ['Unified', 'DynamicMembership'], visibility: 'Public', membershipRule: 'user.memberOf -any ...' };
  const result = await run('groupHygiene', [group, { ...group, id: id(2), visibility: 'Private', membershipRule: 'DEVICE.MEMBEROF -any ...' }]);
  expect(result.detail).toContain('1 public groups; 2 of 2 dynamic');
  expect(JSON.stringify(result)).not.toContain('-any');
  expect((await run('groupHygiene', [{ ...group, membershipRule: null, visibility: 'Private' }])).status).toBe('in');
});

it('distinguishes default creation permissions from malformed and restricted overrides', async () => {
  const setting = (value: string) => [{ displayName: 'Group.Unified', values: [{ name: 'EnableGroupCreation', value }] }];
  expect((await run('groupCreation', [])).status).toBe('wn');
  expect((await run('groupCreation', setting('False'))).status).toBe('ok');
  await expect(run('groupCreation', setting('no'))).rejects.toThrow();
});

it('checks sign-up application conditions without inferring OIDC provider coverage', async () => {
  const flow = (n: number, includeAllApplications: boolean, includeApplications: unknown[]) => ({
    id: id(n), '@odata.type': '#microsoft.graph.externalUsersSelfServiceSignUpEventsFlow',
    conditions: { applications: { includeAllApplications, includeApplications } },
  });
  const result = await run('externalIdFlows', [flow(1, false, []), flow(2, true, []), flow(3, false, [{ appId: id(4) }])]);
  expect(result.detail).toContain('1 of 3');
  expect(result.coverage).toContain('not assessed');
  expect(result.table?.rows).toEqual([[id(1)]]);
  await expect(run('externalIdFlows', [flow(1, false, [{}])])).rejects.toThrow();
});

it('only treats an explicit managed never-expire value as healthy', async () => {
  const domain = { id: 'example.org', authenticationType: 'Managed', isVerified: true, passwordValidityPeriodInDays: 2147483647 };
  expect((await run('passwordExpiry', [domain])).status).toBe('ok');
  expect((await run('passwordExpiry', [{ ...domain, passwordValidityPeriodInDays: null }])).status).toBe('in');
  const expiring = { ...domain, passwordValidityPeriodInDays: 90 };
  const result = await run('passwordExpiry', [expiring, { ...expiring, authenticationType: 'Federated' }, { ...expiring, isVerified: false }]);
  expect(result.status).toBe('wn');
  expect(result.detail).toContain('1 of 1');
  await expect(run('passwordExpiry', [{ ...domain, passwordValidityPeriodInDays: '90' }])).rejects.toThrow();
});
