// Operator tool for the tenant registry.
//   npm run tenants -w backend -- list | activate <tenant-id> | revoke <tenant-id>
import { z } from 'zod';
import { listTenants, pool, setTenantStatus } from '../src/store';

const [cmd, rawTid] = process.argv.slice(2);
if (cmd === 'list') {
  console.table(await listTenants());
} else if ((cmd === 'activate' || cmd === 'revoke') && rawTid) {
  const parsed = z.string().uuid().safeParse(rawTid);
  if (!parsed.success) {
    console.error(`Invalid tenant UUID: ${rawTid}`);
    process.exitCode = 2;
  } else {
    const tid = parsed.data.toLowerCase();
    await setTenantStatus(tid, cmd === 'activate' ? 'active' : 'revoked');
    console.log(`${tid}: ${cmd}d`);
  }
} else {
  console.error('Usage: npm run tenants -w backend -- list | activate <tenant-id> | revoke <tenant-id>');
  process.exitCode = 2;
}
await pool.end();
