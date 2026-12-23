// Runs every collector against a real tenant and reports each Graph call, including calls the
// collectors swallow, so endpoint and field-name mistakes show up before users see them.
//   npm run probe -w backend -- <tenant-id>
import type { ServiceKey } from '@hub/shared';
import { collectors } from '../src/collectors';
import { graphFor, type Trace } from '../src/graph';
import { cfg } from '../src/config';
import { collectPosture, collectionGraph } from '../src/posture/run';
import { z } from 'zod';

const tid = process.argv[2];
if (!tid || !z.string().uuid().safeParse(tid).success) {
  console.error('Usage: npm run probe -w backend -- <tenant-id>');
  process.exit(2);
}
if (cfg.GRAPH_INSIGHTS[tid.toLowerCase()]?.length) {
  console.error('Set GRAPH_INSIGHTS={} for this probe process to avoid writing operational history.');
  process.exit(2);
}

// Fields the collectors read from each usage report.
const EXPECT: Record<string, string[]> = {
  getMailboxUsageMailboxCounts: ['reportRefreshDate', 'reportDate', 'total'],
  getMailboxUsageDetail: ['reportRefreshDate', 'userPrincipalName', 'createdDate', 'storageUsedInBytes', 'issueWarningQuotaInBytes', 'prohibitSendQuotaInBytes', 'prohibitSendReceiveQuotaInBytes', 'lastActivityDate', 'isDeleted'],
  getSharePointSiteUsageDetail: ['reportRefreshDate', 'siteId', 'siteUrl', 'storageUsedInBytes', 'storageAllocatedInBytes', 'lastActivityDate', 'isDeleted'],
  getOneDriveUsageAccountDetail: ['ownerPrincipalName', 'storageUsedInBytes', 'storageAllocatedInBytes', 'lastActivityDate', 'isDeleted'],
  getTeamsTeamActivityDetail: ['reportRefreshDate', 'teamId', 'teamName', 'teamType', 'lastActivityDate', 'guests', 'activeUsers', 'activeSharedChannels'],
};

let failures = 0;
for (const [service, collect] of Object.entries(collectors)) {
  if (!collect) continue;
  const trace: Trace[] = [];
  const started = Date.now();
  const graph = collectionGraph(graphFor(tid, (t) => trace.push(t)));
  let crash = '';
  try {
    await collect(graph, tid);
    await collectPosture(graph, tid, service as ServiceKey);
  } catch (e) {
    crash = (e as Error).message;
  }
  console.log(`\n${service} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  for (const t of trace) {
    const missing = Object.entries(EXPECT).flatMap(([report, fields]) =>
      t.path.includes(report) && t.keys ? fields.filter((f) => !t.keys!.includes(f)) : [],
    );
    const bad = Boolean(t.error) || missing.length > 0;
    if (bad) failures++;
    const rows = t.count !== undefined ? `  (${t.count})` : '';
    console.log(`  ${bad ? 'FAIL' : 'ok  '} ${t.path.split('?')[0]}${rows}${t.error ? `  ${t.error}` : ''}${missing.length ? `  missing fields: ${missing.join(', ')}` : ''}`);
  }
  if (crash) {
    failures++;
    console.log(`  CRASH ${crash}`);
  }
}
console.log(failures ? `\n${failures} problem(s).` : '\nAll calls succeeded.');
process.exit(failures ? 1 : 0);
