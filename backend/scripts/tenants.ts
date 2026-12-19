// Operator tool for the tenant registry.
//   npm run tenants -w backend -- list | activate <tenant-id> | revoke <tenant-id>
import { listTenants, pool, setTenantStatus } from '../src/store';

const [cmd, tid] = process.argv.slice(2);
if (cmd === 'list') {
  console.table(await listTenants());
} else if ((cmd === 'activate' || cmd === 'revoke') && tid) {
  await setTenantStatus(tid, cmd === 'activate' ? 'active' : 'revoked');
  console.log(`${tid}: ${cmd}d`);
} else {
  console.error('Usage: npm run tenants -w backend -- list | activate <tenant-id> | revoke <tenant-id>');
}
await pool.end();
