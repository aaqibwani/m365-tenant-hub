import type { InsightResult } from '@hub/shared';
import { z } from 'zod';
import { kpi, level } from '../collectors/kit';
import type { Graph } from '../graph';
import { INSIGHT_KPIS, unavailable } from './evidence';

const group = z.object({ id: z.string().uuid(), groupTypes: z.array(z.string()), onPremisesSyncEnabled: z.boolean().nullable() });
const site = z.object({ id: z.string().min(1), webUrl: z.string().url().startsWith('https://') });
const owner = z.object({ id: z.string().min(1), '@odata.type': z.enum(['#microsoft.graph.user', '#microsoft.graph.servicePrincipal']) });
const page = z.object({ value: z.array(owner), '@odata.nextLink': z.string().optional() });

export async function siteOwners(g: Graph): Promise<InsightResult> {
  const groups = (await g.list<unknown>("/groups?$filter=groupTypes/any(t:t eq 'Unified')&$select=id,groupTypes,onPremisesSyncEnabled"))
    .map((r) => group.parse(r)).filter((r) => r.groupTypes.includes('Unified') && !r.onPremisesSyncEnabled);
  const missing: string[][] = [];
  let checked = 0;
  let unmapped = 0;
  for (let i = 0; i < groups.length; i += 20) {
    const chunk = groups.slice(i, i + 20);
    const sites = await g.batch<unknown>(chunk.map(({ id }) => `/groups/${id}/sites/root?$select=id,webUrl`));
    if (sites.some((r) => r?.status === 403 || r?.status === 401)) {
      return unavailable('I26', 'Verify Sites.Read.All consent to map group sites.');
    }
    const mapped = chunk.flatMap(({ id }, j) => {
      const response = sites[j];
      if (response?.status === 404) unmapped++;
      const parsed = site.safeParse(response?.body);
      return response?.status === 200 && parsed.success
        ? [{ url: parsed.data.webUrl, path: `/groups/${id}/owners?$select=id` }] : [];
    });
    if (!mapped.length) continue;
    const owners = await g.batch<unknown>(mapped.map((r) => r.path));
    for (const [j, { url, path }] of mapped.entries()) {
      const response = owners[j];
      if (response?.status !== 200) continue;
      const first = page.safeParse(response.body);
      if (!first.success) continue;
      // For multi-page lists restart at the canonical v1 URL and use the checked pager.
      const all = first.data['@odata.nextLink'] === undefined
        ? first.data.value : z.array(owner).parse(await g.list<unknown>(path));
      checked++;
      if (!all.some((o) => o['@odata.type'] === '#microsoft.graph.user')) missing.push([url]);
    }
  }
  const coverage = `${checked} of ${groups.length} groups checked · ${unmapped} without a mapped root site`;
  if (!checked || checked + unmapped !== groups.length) {
    const result = unavailable('I26', 'Check site mapping, owner permissions and batch responses.', true);
    result.evidence.coverage = coverage;
    return result;
  }
  const title = 'Group sites without a visible user owner';
  const action = 'Review the connected group. This does not establish site admin or service-principal ownership.';
  const status = level(missing.length);
  return {
    evidence: { id: 'I26', title, status, state: 'ready', asOf: new Date().toISOString(), coverage, confidence: 'medium',
      detail: `${missing.length} mapped sites have no user listed among group owners.`, action },
    kpis: [kpi(INSIGHT_KPIS.I26[0], missing.length, status, missing.length ? 'Review' : 'None found', `Checked ${checked} mapped Microsoft 365 group sites for a user among the group owners.`)],
    tables: missing.length ? [{ title, columns: ['Root site'], rows: missing.slice(0, 50) }] : [],
  };
}
