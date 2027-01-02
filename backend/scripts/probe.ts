// Runs every collector against a real tenant and reports each Graph call, including calls the
// collectors swallow, so endpoint and field-name mistakes show up before users see them.
//   npm run probe -w backend -- <tenant-id>
// With --exchange it runs only the six Exchange configuration reads, and prints status, row count
// and field names.
//   npm run probe -w backend -- <tenant-id> --exchange
// The Phase 3C source probes each have their own flag; see docs/source-probes.md.
import type { ServiceKey } from '@hub/shared';
import { collectors } from '../src/collectors';
import { EXCHANGE_CMDLETS, exchangeFor, type ExchangeTrace } from '../src/exchange/client';
import { graphFor, type Trace } from '../src/graph';
import { collectPosture, collectionGraph } from '../src/posture/run';
import { SOURCE_PROBE_USAGE, sourceProbeFor } from './phase3cProbes';
import { z } from 'zod';

const [tid, mode, ...extra] = process.argv.slice(2);
const sourceProbe = mode === undefined ? undefined : sourceProbeFor([mode, ...extra]);
const baseline = (mode === undefined || mode === '--exchange') && extra.length === 0;
if (!tid || !z.string().uuid().safeParse(tid).success || (!baseline && !sourceProbe)) {
  console.error(`Usage: npm run probe -w backend -- <tenant-id> [--exchange]\nOr one source probe:\n${SOURCE_PROBE_USAGE.map((f) => `  ${f}`).join('\n')}`);
  process.exit(2);
}

if (sourceProbe) process.exit(await sourceProbe(tid) === 'fail' ? 1 : 0);

async function probeExchange(tenantId: string): Promise<number> {
  const trace: ExchangeTrace[] = [];
  const exchange = exchangeFor(tenantId, (t) => trace.push(t));
  console.log('\nexchange configuration');
  try {
    if (!await exchange.hasAppRole()) {
      console.log('  FAIL Not configured: the token has no Exchange.ManageAsApp role. No Exchange calls were made.');
      return 1;
    }
  } catch (e) {
    console.log(`  FAIL ${(e as Error).message}`);
    return 1;
  }
  // One failed command must not hide the others; the trace records each result.
  for (const cmdlet of EXCHANGE_CMDLETS) await exchange.run(cmdlet).catch(() => {});
  for (const t of trace) {
    console.log(`  ${t.error ? 'FAIL' : 'ok  '} ${t.cmdlet}  HTTP ${t.status ?? 'none'}${t.count !== undefined ? `  (${t.count})` : ''}${t.error ? `  ${t.error}` : ''}`);
    // Names come from the response, so control characters are replaced before printing.
    if (t.keys?.length) console.log(`       fields: ${t.keys.map((k) => k.replace(/[^\w@.#-]/g, '?')).join(', ')}`);
  }
  return trace.filter((t) => t.error).length;
}

if (mode === '--exchange') {
  const failed = await probeExchange(tid);
  console.log(failed ? `\n${failed} problem(s).` : '\nAll Exchange calls succeeded.');
  process.exit(failed ? 1 : 0);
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
