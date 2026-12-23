import { z } from 'zod';
import type { PostureCheck } from './types';

const text = z.string().trim().min(1);
const guid = z.string().uuid().toLowerCase();
const timestamp = z.string().datetime({ offset: true }).transform(Date.parse);
const table = (title: string, columns: string[], rows: string[][]) =>
  rows.length ? { title: `${title} (up to 8)`, columns, rows: rows.slice(0, 8) } : undefined;
const ga = '62e90394-69f5-4237-9190-012177145e10';
const pra = 'e8611ab8-c189-46e8-94e1-60213ab1f814';
const roles = new Map([
  [ga, 'Global'], [pra, 'Privileged Role'], ['29232cdf-9323-42fd-ade2-1d097af3e4de', 'Exchange'],
  ['f28a1f50-f6e7-4571-818b-6a12f2af6b6c', 'SharePoint'], ['69091246-20e8-4a56-aa4d-066075b2a7a8', 'Teams'],
  ['194ae4cb-b126-40b2-bd5b-6091b380977d', 'Security'],
]);
const assignment = z.object({ roleDefinitionId: guid, principalId: guid, directoryScopeId: text.nullable() });
const globalAdmins: PostureCheck = {
  id: 'globalAdmins', service: 'entra', title: 'Direct Global Administrator assignments',
  refs: ['MT.1032'], permissions: ['RoleManagement.Read.Directory'],
  async run(g) {
    const all = assignment.array().parse(await g.list('/roleManagement/directory/roleAssignments?$select=roleDefinitionId,principalId,directoryScopeId'));
    const tenant = all.filter(a => a.directoryScopeId === '/');
    const privileged = tenant.filter(a => roles.has(a.roleDefinitionId));
    const ids = new Set(privileged.filter(a => a.roleDefinitionId === ga).map(a => a.principalId));
    return {
      status: !ids.size ? 'in' : ids.size >= 5 || ids.size < 2 ? 'wn' : 'ok',
      detail: `${ids.size} distinct Global Administrator principals; ${privileged.length} active assignments across six administrator roles.`,
      coverage: 'Tenant-wide direct grants, including groups, apps and activations. Not a count of people; no group expansion or emergency exclusions.',
      action: 'Verify effective members and emergency access. Aim for fewer than five people with Global Administrator access.',
      table: table('Global Administrators', ['Principal ID'], Array.from(ids, id => [id])),
    };
  },
};

const schedule = assignment.extend({
  assignmentType: z.enum(['Assigned', 'Activated']), memberType: z.enum(['Direct', 'Group', 'Inherited']),
  startDateTime: timestamp.nullable(), endDateTime: timestamp.nullable(),
});
const standingAdmins: PostureCheck = {
  id: 'standingAdmins', service: 'entra', title: 'Standing administrator assignments',
  refs: ['MT.1031'], permissions: ['RoleAssignmentSchedule.Read.Directory'],
  async run(g, now) {
    const all = schedule.array().parse(await g.list('/roleManagement/directory/roleAssignmentScheduleInstances?$select=roleDefinitionId,principalId,directoryScopeId,assignmentType,memberType,startDateTime,endDateTime'));
    const active = all.filter(a => roles.has(a.roleDefinitionId) && a.directoryScopeId === '/' && a.memberType === 'Direct'
      && (a.startDateTime === null || a.startDateTime <= now) && (a.endDateTime === null || a.endDateTime > now));
    const assigned = active.filter(a => a.assignmentType === 'Assigned');
    const permanent = assigned.filter(a => a.endDateTime === null);
    return {
      status: assigned.length ? 'wn' : active.length ? 'ok' : 'in',
      detail: `${assigned.length} standing (${permanent.length} without expiry), ${active.length - assigned.length} activated; ${assigned.filter(a => a.roleDefinitionId === ga).length} standing Global Administrator grants.`,
      coverage: 'Direct tenant-wide Global, Privileged Role, Security, Exchange, Teams and SharePoint Administrator instances. Not evidence of PIM bypass.',
      action: 'Verify emergency exceptions and move other standing grants to eligible, time-bound activation.',
      table: table('Standing grants', ['Administrator role', 'Principal ID', 'Expires'], assigned.map(a =>
        [roles.get(a.roleDefinitionId)!, a.principalId, a.endDateTime === null ? 'Never' : new Date(a.endDateTime).toISOString()])),
    };
  },
};

const stage = z.object({ primaryApprovers: z.array(z.union([
  z.object({ '@odata.type': text.regex(/^#?microsoft\.graph\.singleUser$/), userId: guid }),
  z.object({ '@odata.type': text.regex(/^#?microsoft\.graph\.groupMembers$/), groupId: guid }),
  z.object({ '@odata.type': text.regex(/^#?microsoft\.graph\.(requestorManager|internalSponsors|externalSponsors|targetUserSponsors)$/) }),
])) });
const policy = z.object({
  roleDefinitionId: guid,
  policy: z.object({ rules: z.array(z.object({ id: text }).passthrough()), 'rules@odata.nextLink': z.null().optional() }),
});
const approval = z.object({ setting: z.object({ isApprovalRequired: z.boolean(), approvalStages: stage.array() }) });
const notify = z.object({
  notificationLevel: z.enum(['None', 'Critical', 'All']), isDefaultRecipientsEnabled: z.boolean(),
  notificationRecipients: z.array(z.string().email()),
});
const pimActivation: PostureCheck = {
  id: 'pimActivation', service: 'entra', title: 'PIM activation approval and admin notifications',
  refs: ['CIS.M365.5.3.4', 'CIS.M365.5.3.5'], permissions: ['RoleManagementPolicy.Read.Directory'],
  async run(g) {
    const policies = policy.array().parse(await g.list("/policies/roleManagementPolicyAssignments?$filter=scopeId eq '/' and scopeType eq 'DirectoryRole'&$expand=policy($expand=rules)"));
    let gaps = 0, missing = 0;
    const rows = [ga, pra].map(id => {
      const matches = policies.filter(p => p.roleDefinitionId === id);
      const rules = matches[0]?.policy.rules ?? [];
      if (matches.length > 1 || new Set(rules.map(r => r.id)).size !== rules.length) throw new Error('Ambiguous PIM policy');
      const a = rules.find(r => r.id === 'Approval_EndUser_Assignment');
      const n = rules.find(r => r.id === 'Notification_Admin_EndUser_Assignment');
      const settings = a && approval.parse(a).setting;
      const mail = n && notify.parse(n);
      const approved = !settings ? 'Unknown' : !settings.isApprovalRequired ? 'Off'
        : settings.approvalStages.length && settings.approvalStages.every(s => s.primaryApprovers.length) ? 'Required' : 'No approvers';
      const alerts = !mail ? 'Unknown' : mail.isDefaultRecipientsEnabled || mail.notificationRecipients.length ? mail.notificationLevel : 'No recipients';
      if (!a || !n) missing++;
      if ((a && approved !== 'Required') || (n && alerts !== 'All')) gaps++;
      return [roles.get(id)!, approved, alerts];
    });
    return {
      status: gaps ? 'wn' : missing ? 'in' : 'ok',
      detail: `${gaps} of 2 roles have activation gaps; ${missing} with incomplete policy evidence.`,
      coverage: 'Global and Privileged Role Administrator activation rules only. Approver availability and message delivery not verified.',
      action: 'Require approval with designated approvers and send all activation notifications to administrators.',
      table: table('PIM activation', ['Administrator role', 'Approval', 'Admin alerts'], rows),
    };
  },
};

const query = z.object({ query: text.toLowerCase() });
const review = z.object({
  status: text,
  scope: z.union([query, z.object({ principalScopes: query.array(), resourceScopes: query.array() })]),
  settings: z.object({ recurrence: z.object({
    pattern: z.object({ type: text, interval: z.number().int().positive() }),
    range: z.object({ type: text, startDate: z.string().date() }),
  }).nullable() }),
});
const accessReviews: PostureCheck = {
  id: 'accessReviews', service: 'entra', title: 'Guest and privileged access review cadence',
  refs: ['CIS.M365.5.3.2', 'CIS.M365.5.3.3'], permissions: ['AccessReview.Read.All'],
  async run(g, now) {
    const definitions = review.array().parse(await g.list('/identityGovernance/accessReviews/definitions'));
    const covered = new Set<string>();
    let monthly = 0;
    for (const { scope, status, settings } of definitions) {
      const r = settings.recurrence;
      if (!r || r.range.type !== 'noEnd' || r.range.startDate > new Date(now).toISOString().slice(0, 10)
        || !['InProgress', 'Starting', 'AutoReviewing', 'Completing'].includes(status)) continue;
      const { type, interval } = r.pattern;
      if (!(type === 'weekly' && interval <= 4 || type === 'absoluteMonthly' && interval === 1)) continue;
      monthly++;
      const queries = 'query' in scope ? [scope] : [...scope.principalScopes, ...scope.resourceScopes];
      const guestOnly = queries.some(({ query }) => /\busertype\s+eq\s+'guest'/.test(query));
      if (guestOnly) covered.add('Guests');
      for (const { query: q } of queries) {
        if (guestOnly || q.includes('microsoft.graph.serviceprincipal') || !q.startsWith('/rolemanagement/directory/')) continue;
        const id = q.match(/(?:roledefinitions\/|roledefinitionid\s+eq\s+')([\da-f-]{36})\b/)?.[1];
        if (id && roles.has(id)) covered.add(roles.get(id)!);
      }
    }
    const missing = ['Guests', ...roles.values()].filter(name => !covered.has(name));
    return {
      status: !definitions.length ? 'in' : missing.length ? 'wn' : 'ok',
      detail: `${monthly} of ${definitions.length} definitions show an active, ongoing monthly or faster review. ${missing.length ? `Not confirmed: ${missing.join(', ')}.` : 'All seven scope signals found.'}`,
      coverage: 'Explicit guest and role queries only; scope matches do not prove all memberships, decisions or completed reviews.',
      action: 'Verify licensing, scopes and results. Schedule ongoing guest and administrator reviews monthly or every 1–4 weeks.',
    };
  },
};

const entitlement = '/identityGovernance/entitlementManagement';
const packagePolicy = z.object({
  id: guid, allowedTargetScope: text,
  expiration: z.discriminatedUnion('type', [
    z.object({ type: z.literal('afterDateTime'), endDateTime: timestamp }),
    z.object({ type: z.literal('afterDuration'), duration: text.duration().regex(/[1-9]/) }),
    z.object({ type: z.literal('noExpiration') }), z.object({ type: z.literal('notSpecified') }),
  ]),
  requestApprovalSettings: z.object({ isApprovalRequiredForAdd: z.boolean(), stages: stage.array() }),
});
const accessPackagePolicies: PostureCheck = {
  id: 'accessPackagePolicies', service: 'entra', title: 'Access package expiry and approvals',
  refs: ['MT.1108', 'MT.1109'], permissions: ['EntitlementManagement.Read.All'],
  async run(g, now) {
    const packages = z.array(z.object({
      id: guid, assignmentPolicies: packagePolicy.array(), 'assignmentPolicies@odata.nextLink': z.null().optional(),
    })).parse(await g.list(`${entitlement}/accessPackages?$expand=assignmentPolicies`));
    const rows: string[][] = [];
    let count = 0;
    for (const p of packages) {
      if (!p.assignmentPolicies.length) rows.push([p.id, '—', 'No assignment policy']);
      for (const { id, expiration: e, requestApprovalSettings: a, allowedTargetScope } of p.assignmentPolicies) {
        count++;
        const issues = [];
        if (['notSpecified', 'unknownFutureValue'].includes(allowedTargetScope)) issues.push('Check target scope');
        if (e.type === 'afterDateTime' && e.endDateTime <= now) issues.push('Past end date');
        if (e.type === 'noExpiration' || e.type === 'notSpecified') issues.push('No explicit expiry');
        if (a.isApprovalRequiredForAdd && (!a.stages.length || a.stages.some(s => !s.primaryApprovers.length))) issues.push('Missing approvers');
        if (issues.length) rows.push([p.id, id, issues.join('; ')]);
      }
    }
    return {
      status: rows.length ? 'wn' : count ? 'ok' : 'in',
      detail: `${packages.length} packages, ${count} assignment policies; ${rows.length} package or policy findings.`,
      coverage: 'Assignment expiry and required approval configuration only; approver identities and actual assignments not verified.',
      action: 'Review missing policies, target scopes, assignment lifetimes and primary approvers for each stage.',
      table: table('Access package findings', ['Package ID', 'Policy ID', 'Review'], rows),
    };
  },
};

const entity = z.object({ id: guid });
const catalog = entity.extend({ accessPackages: entity.array(), 'accessPackages@odata.nextLink': z.null().optional() });
const resource = entity.extend({ originSystem: text, originId: text, roles: entity.array(), 'roles@odata.nextLink': z.null().optional() });
const packageRoles = z.object({
  resourceRoleScopes: z.array(z.object({ role: entity.nullable(), scope: entity.nullable() })),
  'resourceRoleScopes@odata.nextLink': z.null().optional(),
});
const catalogResources: PostureCheck = {
  id: 'catalogResources', service: 'entra', title: 'Access package catalog resource links',
  refs: ['MT.1106', 'MT.1107', 'MT.1110'], permissions: ['EntitlementManagement.Read.All', 'GroupMember.Read.All'],
  async run(g, now) {
    // v1.0 exposes roles per catalog and role scopes per package. Rotate a bounded sample.
    const catalogs = catalog.array().parse(await g.list(`${entitlement}/catalogs?$expand=accessPackages`)).sort((a, b) => a.id.localeCompare(b.id));
    const hour = Math.floor(now / 3600_000);
    const selected = catalogs.length ? catalogs[hour % catalogs.length] : undefined;
    const resources = selected ? resource.array().parse(await g.list(`${entitlement}/catalogs/${selected.id}/resources?$expand=roles`)) : [];
    const groups = resources.some(r => r.originSystem === 'AadGroup')
      ? new Set(entity.array().parse(await g.list('/groups?$select=id')).map(g => g.id)) : undefined;
    const packages = (selected?.accessPackages ?? []).sort((a, b) => a.id.localeCompare(b.id));
    const start = packages.length ? Math.floor(hour / catalogs.length) % Math.ceil(packages.length / 8) * 8 : 0;
    const sample = packages.slice(start, start + 8);
    const used = new Set<string>(), known = new Set(resources.flatMap(r => r.roles.map(role => role.id)));
    const rows: string[][] = [];
    for (const p of sample) {
      const data = packageRoles.parse(await g.get(`${entitlement}/accessPackages/${p.id}?$expand=resourceRoleScopes($expand=role,scope)`));
      if (!data.resourceRoleScopes.length) rows.push([p.id, 'Package has no resource roles']);
      for (const { role, scope } of data.resourceRoleScopes) {
        if (!role || !scope || !known.has(role.id)) rows.push([p.id, 'Unresolved role or scope']);
        if (role) used.add(role.id);
      }
    }
    for (const r of resources) {
      if (r.originSystem === 'AadGroup') {
        const parsedId = guid.safeParse(r.originId);
        if (!parsedId.success || !groups?.has(parsedId.data)) rows.push([r.id, 'Group not found']);
      }
      if (!r.roles.length) rows.push([r.id, 'No catalog roles']);
      else if (sample.length === packages.length && !r.roles.some(role => used.has(role.id))) rows.push([r.id, 'No package uses this resource']);
    }
    return {
      status: rows.length ? 'wn' : resources.length && catalogs.length === 1 && sample.length === packages.length ? 'ok' : 'in',
      detail: `${resources.length} resources checked; ${rows.length} link findings.`,
      coverage: `${selected?.id ?? 'No catalog'} · ${catalogs.length} catalogs · ${sample.length}/${packages.length} packages in hourly slice. No live app-role or site validation.`,
      action: 'Verify unresolved groups and roles against source systems. Check package dependencies before removing unused resources.',
      table: table('Catalog findings', ['Resource or package ID', 'Review'], rows),
    };
  },
};

const group = entity.extend({
  groupTypes: text.array(), visibility: z.enum(['Public', 'Private', 'HiddenMembership']).nullable(),
  membershipRule: text.nullable(),
});
const groupHygiene: PostureCheck = {
  id: 'groupHygiene', service: 'entra', title: 'Public groups and dynamic memberOf rules',
  refs: ['CIS.M365.1.2.1', 'MT.1197'], permissions: ['Group.Read.All'],
  async run(g) {
    const groups = group.array().parse(await g.list('/groups?$select=id,groupTypes,visibility,membershipRule'));
    const rows: string[][] = [];
    let visible = 0, dynamic = 0, memberOf = 0, unknown = 0;
    for (const item of groups) {
      const isDynamic = item.groupTypes.includes('DynamicMembership');
      const isPublic = item.visibility === 'Public';
      const usesMemberOf = isDynamic && /\b(?:user|device)\.memberOf\b/i.test(item.membershipRule ?? '');
      if (isPublic) visible++;
      if (isDynamic) dynamic++;
      if (usesMemberOf) memberOf++;
      if (isDynamic && !item.membershipRule || item.groupTypes.includes('Unified') && !item.visibility) unknown++;
      if (isPublic || usesMemberOf) rows.push([item.id, isPublic ? 'Public' : '—', usesMemberOf ? 'memberOf' : '—']);
    }
    return {
      status: rows.length ? 'wn' : unknown || !groups.length ? 'in' : 'ok',
      detail: `${visible} public groups; ${memberOf} of ${dynamic} dynamic groups use memberOf. ${unknown} incomplete groups.`,
      coverage: `${groups.length} groups; visibility and rule text only, not approval status or effective membership.`,
      action: 'Confirm public groups are approved. Migrate memberOf rules to supported attributes or assigned membership.',
      table: table('Groups to review', ['Group ID', 'Visibility', 'Dynamic rule'], rows),
    };
  },
};

const groupCreation: PostureCheck = {
  id: 'groupCreation', service: 'entra', title: 'Microsoft 365 group creation',
  refs: ['MT.1055'], permissions: ['GroupSettings.Read.All'],
  async run(g) {
    const settings = z.array(z.object({ displayName: text, values: z.array(z.object({ name: text, value: z.string().nullable() })) }))
      .parse(await g.list('/groupSettings?$select=displayName,values')).filter(s => s.displayName === 'Group.Unified');
    const flags = settings[0]?.values.filter(v => v.name === 'EnableGroupCreation') ?? [];
    if (settings.length > 1 || settings.length && flags.length !== 1) throw new Error('Incomplete group settings');
    const enabled = !settings.length || z.enum(['true', 'false']).parse(flags[0].value?.toLowerCase()) === 'true';
    return {
      status: enabled ? 'wn' : 'ok',
      detail: enabled ? `Non-admin group creation is enabled${settings.length ? '' : ' by default (no Group.Unified override)'}.` : 'General non-admin group creation is restricted.',
      coverage: 'Tenant Group.Unified setting only; exempt roles and allowed group membership not evaluated.',
      action: 'Review the approved creator group and restrict Microsoft 365 group and Team creation where appropriate.',
    };
  },
};

const signUp = z.object({
  conditions: z.object({ applications: z.object({
    includeAllApplications: z.boolean(), includeApplications: z.array(z.object({ appId: guid })),
    'includeApplications@odata.nextLink': z.null().optional(),
  }) }),
});
const externalIdFlows: PostureCheck = {
  id: 'externalIdFlows', service: 'entra', title: 'External ID sign-up flow application links',
  refs: ['MT.1277', 'MT.1278', 'MT.1279'], permissions: ['EventListener.Read.All'],
  async run(g) {
    const records = entity.extend({ '@odata.type': text }).passthrough().array().parse(await g.list('/identity/authenticationEventsFlows'));
    const flows = records.filter(f => f['@odata.type'] === '#microsoft.graph.externalUsersSelfServiceSignUpEventsFlow');
    const unlinked = flows.filter(f => {
      const apps = signUp.parse(f).conditions.applications;
      return !apps.includeAllApplications && !apps.includeApplications.length;
    });
    return {
      status: unlinked.length ? 'wn' : flows.length ? 'ok' : 'in',
      detail: flows.length ? `${unlinked.length} of ${flows.length} sign-up flows have no application link.` : 'No External ID sign-up flows found; applicability unknown.',
      coverage: 'Sign-up flow conditions only. App existence and orphaned custom OIDC providers (MT.1279) are not assessed in v1.0.',
      action: 'If External ID is used, verify required flows, link applications and review unused custom providers in Entra.',
      table: table('Unlinked sign-up flows', ['Flow ID'], unlinked.map(f => [f.id])),
    };
  },
};

const passwordExpiry: PostureCheck = {
  id: 'passwordExpiry', service: 'entra', title: 'Managed domain password expiry',
  refs: ['CIS.M365.1.3.1'], permissions: ['Domain.Read.All'],
  async run(g) {
    const domains = z.array(z.object({
      id: text, isVerified: z.boolean(), authenticationType: z.enum(['Managed', 'Federated']),
      passwordValidityPeriodInDays: z.number().int().positive().max(2147483647).nullable(),
    })).parse(await g.list('/domains?$select=id,isVerified,authenticationType,passwordValidityPeriodInDays'));
    const managed = domains.filter(d => d.isVerified && d.authenticationType === 'Managed');
    const finite = managed.filter(d => d.passwordValidityPeriodInDays !== null && d.passwordValidityPeriodInDays !== 2147483647);
    const unknown = managed.filter(d => d.passwordValidityPeriodInDays === null);
    return {
      status: finite.length ? 'wn' : unknown.length || !managed.length ? 'in' : 'ok',
      detail: `${finite.length} of ${managed.length} verified managed domains have finite password lifetimes; ${unknown.length} unspecified.`,
      coverage: `${domains.length} domains returned. Federated, unverified and per-user settings excluded.`,
      action: 'Confirm unspecified defaults and review periodic expiration against the never-expire recommendation for cloud passwords.',
      table: table('Password lifetime', ['Domain', 'Days'], [...finite, ...unknown].map(d => [d.id, String(d.passwordValidityPeriodInDays ?? 'Unspecified')])),
    };
  },
};

export const governance: PostureCheck[] = [
  globalAdmins, standingAdmins, pimActivation, accessReviews, accessPackagePolicies,
  catalogResources, groupHygiene, groupCreation, externalIdFlows, passwordExpiry,
];
