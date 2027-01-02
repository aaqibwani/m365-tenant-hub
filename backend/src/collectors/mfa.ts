import { z } from 'zod';
import type { Graph } from '../graph';

/** Read once per collection and shared by the KPI, the chart and the MFA check. */
export const mfaReportPath = '/reports/authenticationMethods/userRegistrationDetails';

// Only the counted fields are checked. Names and methods are for the list.
const registration = z.object({
  isMfaRegistered: z.boolean(), isMfaCapable: z.boolean(), isAdmin: z.boolean(),
}).passthrough();

/**
 * The report covers enabled users, including guests, but not disabled ones. Its own rows are
 * therefore the only valid denominator; the directory total is not. One bad row fails the read,
 * because the counts would otherwise be too low.
 */
export async function mfaReport(g: Pick<Graph, 'list'>) {
  const users = registration.array().parse(await g.list<unknown>(mfaReportPath));
  const missing = users.filter((u) => !u.isMfaRegistered);
  const admins = users.filter((u) => u.isAdmin);
  return {
    users, missing, total: users.length,
    admins: admins.length,
    // Includes admins with a registered method that the tenant does not allow.
    adminsNotCapable: admins.filter((u) => !u.isMfaCapable),
    registered: users.length - missing.length,
    capable: users.filter((u) => u.isMfaCapable).length,
    adminsMissing: missing.filter((u) => u.isAdmin).length,
  };
}
