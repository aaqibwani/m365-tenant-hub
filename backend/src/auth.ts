import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { cfg, enabled } from './config';

export interface User {
  tid: string;
  name: string;
  hasRole: boolean;
  hasTraceRole?: boolean;
}

export const canTrace = (user: User) =>
  user.hasRole && user.hasTraceRole === true && enabled(user.tid, 'I15') && enabled(user.tid, 'defenderDelivery');

const jwks = createRemoteJWKSet(new URL('https://login.microsoftonline.com/common/discovery/v2.0/keys'));
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

// Multitenant validation: the issuer differs per tenant, so it is checked against the token's own tid.
// Onboarding validates the same signed API token but does not require Hub.Reader.
// All data endpoints continue to require the app role.
export const makeAuthenticator = (keys: JWTVerifyGetKey) => async (header?: string, requireRole = true): Promise<User> => {
  const token = header?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) throw fail(401, 'Missing bearer token');

  const { payload } = await jwtVerify(token, keys, {
    audience: [cfg.CLIENT_ID, `api://${cfg.CLIENT_ID}`],
  }).catch(() => {
    throw fail(401, 'Invalid token');
  });

  const tid = String(payload.tid);
  const expectedIssuer =
    payload.ver === '1.0'
      ? `https://sts.windows.net/${tid}/`
      : payload.ver === '2.0'
        ? `https://login.microsoftonline.com/${tid}/v2.0`
        : null;

  if (!expectedIssuer || payload.iss !== expectedIssuer) {
    throw fail(401, 'Unexpected issuer');
  }
  if (cfg.ALLOWED_TENANTS.length && !cfg.ALLOWED_TENANTS.includes(tid)) throw fail(403, 'Tenant is not onboarded');

  const roles = Array.isArray(payload.roles) ? payload.roles : [];
  const hasRole = !cfg.REQUIRED_ROLE || roles.includes(cfg.REQUIRED_ROLE);
  if (requireRole && !hasRole) throw fail(403, `Missing app role ${cfg.REQUIRED_ROLE}`);

  return {
    tid, name: String(payload.preferred_username ?? payload.name ?? ''), hasRole,
    ...(roles.includes('Hub.TraceReader') && roles.includes('Hub.Reader') ? { hasTraceRole: true } : {}),
  };
};

export const authenticate = makeAuthenticator(jwks);
