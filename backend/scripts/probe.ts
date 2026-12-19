// Runs every collector against a real tenant and reports each Graph call, including calls the
// collectors swallow, so endpoint and field-name mistakes show up before users see them.
//   npm run probe -w backend -- <tenant-id>
import { collectors } from '../src/collectors';
import { graphFor, type Trace } from '../src/graph';

const tid = process.argv[2];
if (!tid) {
  console.error('Usage: npm run probe -w backend -- <tenant-id>');
  process.exit(2);
}

// Fields the collectors read from each usage report.
const EXPECT: Record<string, string[]> = {
  getMailboxUsageDetail: ['userPrincipalName', 'storageUsedInBytes', 'prohibitSendReceiveQuotaInBytes', 'lastActivityDate', 'isDeleted'],
  getSharePointSiteUsageDetail: ['siteUrl', 'ownerPrincipalName', 'storageUsedInBytes', 'storageAllocatedInBytes', 'lastActivityDate', 'isDeleted'],
  getOneDriveUsageAccountDetail: ['ownerPrincipalName', 'storageUsedInBytes', 'storageAllocatedInBytes', 'lastActivityDate', 'isDeleted'],
  getTeamsTeamActivityDetail: ['teamId', 'teamName', 'teamType', 'lastActivityDate', 'guests', 'activeUsers'],
};

let failures = 0;
for (const [service, collect] of Object.entries(collectors)) {
  if (!collect) continue;
  const trace: Trace[] = [];
  const started = Date.now();
  let crash = '';
  try {
    await collect(graphFor(tid, (t) => trace.push(t)), tid);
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
console.log(failures ? `\n${failures} problem(s). A failed v1.0 Teams report followed by a working beta call is expected.` : '\nAll calls succeeded.');
process.exit(failures ? 1 : 0);
