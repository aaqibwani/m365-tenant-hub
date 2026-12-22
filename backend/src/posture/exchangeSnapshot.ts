import type { PostureFinding } from '@hub/shared';
import { z } from 'zod';
import type { Graph } from '../graph';
import { exchangeFindings, snapshotLifetime, sourceUnavailable, type ExchangeSections } from './exchangeConfig';

const root = '/admin/configurationManagement';
const displayName = 'M365 Tenant Hub - Exchange';
const uuid = z.string().uuid().toLowerCase();
const timestamp = z.string().datetime({ offset: true }).transform(Date.parse);
const metadata = z.object({ displayName: z.string(), tenantId: uuid, createdDateTime: timestamp });
const completed = metadata.extend({
  status: z.literal('succeeded'), completedDateTime: timestamp, resourceLocation: z.string(),
  resources: z.array(z.string().toLowerCase()).nonempty(),
});
const baseline = z.object({
  id: uuid, '@odata.nextLink': z.never().optional(), 'resources@odata.nextLink': z.never().optional(),
  resources: z.array(z.object({
    resourceType: z.string().toLowerCase(), properties: z.record(z.unknown()),
    'properties@odata.nextLink': z.never().optional(),
  })),
});
const location = /^https:\/\/graph\.microsoft\.com\/v1\.0\/admin\/configurationManagement\/configurationSnapshots(?:\/([a-f\d-]{36})|\('([a-f\d-]{36})'\))$/i;
const prefix = 'microsoft.exchange.';
const unavailable = (detail: string, delayed = false) => [sourceUnavailable('snapshot', detail,
  'Verify the scheduled M365 Tenant Hub - Exchange snapshot, Graph read consent and access to its v1.0 contents.', delayed)];

// Consume only the newest run. Never substitute an older successful job for a failed or partial one.
export async function exchangeSnapshot(g: Graph, tid: string, now = Date.now()): Promise<PostureFinding[]> {
  try {
    const tenant = uuid.parse(tid);
    const jobs = await g.list<unknown>(`${root}/configurationSnapshotJobs?$select=id,displayName,tenantId,status,resources,createdDateTime,completedDateTime,resourceLocation`);
    const latest = jobs.map(job => ({ job, meta: metadata.parse(job) }))
      .filter(({ meta }) => meta.tenantId === tenant && meta.displayName === displayName)
      .sort((a, b) => b.meta.createdDateTime - a.meta.createdDateTime)[0];
    if (!latest) return unavailable('No matching Exchange snapshot job for this tenant.');
    const parsed = completed.safeParse(latest.job);
    if (!parsed.success) return unavailable('The latest snapshot has not succeeded or lacks required metadata.');
    const job = parsed.data;
    if (job.completedDateTime < job.createdDateTime || job.completedDateTime > now || now - job.createdDateTime > snapshotLifetime) {
      return unavailable('Snapshot timestamps are invalid or more than 24 hours old.', true);
    }
    // resourceLocation is data, not a URL to fetch. Rebuild the GET using only its validated ID.
    const match = location.exec(job.resourceLocation);
    if (!match) return unavailable('The job did not provide a supported Graph v1.0 snapshot reference.');
    const id = uuid.parse(match[1] ?? match[2]);
    const snapshot = baseline.parse(await g.get<unknown>(`${root}/configurationSnapshots/${id}`));
    if (snapshot.id !== id) return unavailable('The snapshot did not match its job reference.');
    const requested = new Set(job.resources.filter(type => type.startsWith(prefix)));
    const sections: ExchangeSections = Object.create(null);
    for (const type of requested) sections[type.slice(prefix.length)] = [];
    for (const { resourceType, properties } of snapshot.resources) {
      if (!requested.has(resourceType) || properties.Ensure === 'Absent') continue;
      if (properties.Ensure !== undefined && properties.Ensure !== 'Present') return unavailable('Unknown snapshot resource state.');
      const rows = sections[resourceType.slice(prefix.length)] as unknown[];
      rows.push(properties);
    }
    // An empty snapshot section does not establish that a tenant has zero transport rules.
    if (Array.isArray(sections.transportrule) && !sections.transportrule.length) sections.transportrule = null;
    const results = exchangeFindings(sections, 'snapshot', new Date(job.createdDateTime).toISOString());
    return results.length ? results : unavailable('No supported Exchange policies were requested in this snapshot.');
  } catch {
    return unavailable('Graph did not return a complete, readable Exchange snapshot.');
  }
}
