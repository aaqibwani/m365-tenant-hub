import type { InsightResult } from '@hub/shared';
import { z } from 'zod';
import { kpi, level } from '../collectors/kit';
import { OWNER_FIELDS, SITE_FIELDS, siteRef, type Workspace } from '../collectors/workspaces';
import { opens } from '../details/core';
import type { OwnerlessSite } from '../details/storage';
import type { Graph } from '../graph';
import { INSIGHT_KPIS, unavailable } from './evidence';

const group = z.object({
  id: z.string().uuid(), groupTypes: z.array(z.string()), onPremisesSyncEnabled: z.boolean().nullable(),
  displayName: z.string().nullish().catch(undefined), resourceProvisioningOptions: z.array(z.string()).nullish(),
  visibility: z.string().nullish().catch(undefined),
});
const owner = z.object({
  id: z.string().min(1), '@odata.type': z.enum(['#microsoft.graph.user', '#microsoft.graph.servicePrincipal']),
  accountEnabled: z.unknown(), userType: z.unknown(),
});
const page = z.object({ value: z.array(owner), '@odata.nextLink': z.string().optional() });

/**
 * `onList` gets every site that the KPI counts. Addresses and names are not kept in the snapshot.
 * `onSpaces` gets every group with a site, and the IDs of groups whose site could not be read. It is
 * called even when the KPI itself is incomplete.
 */
export async function siteOwners(
  g: Graph, onList?: (sites: OwnerlessSite[]) => void, onSpaces?: (spaces: Workspace[], unread: string[]) => void,
): Promise<InsightResult> {
  const unified = (await g.list<unknown>("/groups?$filter=groupTypes/any(t:t eq 'Unified')&$select=id,displayName,groupTypes,onPremisesSyncEnabled,resourceProvisioningOptions,visibility"))
    .map((r) => group.parse(r)).filter((r) => r.groupTypes.includes('Unified') && !r.onPremisesSyncEnabled);
  // A team and its site share one group, and the Teams page already reports teams without an owner.
  const groups = unified.filter((r) => !r.resourceProvisioningOptions?.includes('Team'));
  const teams = unified.length - groups.length;
  const missing: OwnerlessSite[] = [];
  const spaces: Workspace[] = [];
  const unread: string[] = [];
  let checked = 0;
  let unmapped = 0;
  for (let i = 0; i < groups.length; i += 20) {
    const chunk = groups.slice(i, i + 20);
    const sites = await g.batch<unknown>(chunk.map(({ id }) => `/groups/${id}/sites/root?$select=${SITE_FIELDS}`));
    if (sites.some((r) => r?.status === 403 || r?.status === 401)) {
      return unavailable('I26', 'Verify Sites.Read.All consent to map group sites.');
    }
    const mapped = chunk.flatMap(({ id, displayName, visibility }, j) => {
      const response = sites[j];
      const ref = response?.status === 200 ? siteRef(response.body) : undefined;
      if (!ref) {
        if (response?.status === 404) unmapped++;
        else unread.push(id.toLowerCase());
        return [];
      }
      const space: Workspace = {
        id: id.toLowerCase(), name: displayName ?? undefined, owners: null, site: ref,
        hidden: visibility === undefined ? null : visibility === 'HiddenMembership',
      };
      spaces.push(space);
      return [{ space, site: { id: ref.id, url: ref.url, group: displayName ?? undefined }, path: `/groups/${id}/owners?$select=${OWNER_FIELDS}` }];
    });
    if (!mapped.length) continue;
    const owners = await g.batch<unknown>(mapped.map((r) => r.path));
    for (const [j, { space, site: found, path }] of mapped.entries()) {
      const response = owners[j];
      if (response?.status !== 200) continue;
      const first = page.safeParse(response.body);
      if (!first.success) continue;
      // For multi-page lists restart at the canonical v1 URL and use the checked pager.
      const all = first.data['@odata.nextLink'] === undefined
        ? first.data.value : z.array(owner).parse(await g.list<unknown>(path));
      checked++;
      space.owners = all;
      if (!all.some((o) => o['@odata.type'] === '#microsoft.graph.user')) missing.push(found);
    }
  }
  onSpaces?.(spaces, unread);
  const coverage = `${checked} of ${groups.length} groups checked · ${unmapped} without a mapped root site${teams ? ` · ${teams} teams reported on the Teams page` : ''}`;
  // No groups apart from teams is a measured zero. No readable site among them is not.
  if ((groups.length && !checked) || checked + unmapped !== groups.length) {
    const result = unavailable('I26', 'Check site mapping, owner permissions and batch responses.', true);
    result.evidence.coverage = coverage;
    return result;
  }
  const title = 'Group sites without a visible user owner';
  const action = 'Review the connected group. This does not establish site admin or service-principal ownership.';
  const status = level(missing.length);
  onList?.(missing);
  return {
    evidence: { id: 'I26', title, status, state: 'ready', asOf: new Date().toISOString(), coverage, confidence: 'medium',
      detail: `${missing.length} mapped sites have no user listed among group owners.`, action },
    kpis: [opens(kpi(INSIGHT_KPIS.I26[0], missing.length, status, missing.length ? 'Review' : 'None found', `Checked ${checked} mapped Microsoft 365 group sites for a user among the group owners. Teams are counted on the Teams page.`), 'sites-ownerless')],
    tables: [],
  };
}
