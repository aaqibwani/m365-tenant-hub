import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { cfg } from './config';

export interface User {
  tid: string;
  name: string;
  hasRole: boolean;
  hasTraceRole?: boolean;
  hasOperatorRole?: boolean;
  /** The user's directory object ID. Names can change, so the change history also records this. */
  oid?: string;
}

export const canTrace = (user: User) =>
  user.hasRole && user.hasTraceRole === true;

/** Hub.Operator adds editing to Hub.Reader and does not replace it. A write must name its actor, so it needs an ID. */
export const canOperate = (user: User) =>
  user.hasRole && user.hasOperatorRole === true && user.oid !== undefined;

const jwks = createRemoteJWKSet(new URL('https://login.microsoftonline.com/common/discovery/v2.0/keys'));
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Multitenant validation: the issuer differs per tenant, so it is checked against the token's own tid.
// Onboarding validates the same signed API token but does not require Hub.Reader.
// All data endpoints continue to require the app role.
export const makeAuthenticator = (keys: JWTVerifyGetKey) => async (header?: string, requireRole = true): Promise<User> => {
  const token = header?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) throw fail(401, 'Missing bearer token');

  const { payload } = await jwtVerify(token, keys, {
    algorithms: ['RS256'],
    audience: [cfg.CLIENT_ID, `api://${cfg.CLIENT_ID}`],
  }).catch((e: { code?: string }) => {
    const code = e?.code ?? '';
    if (code.startsWith('ERR_JWT') || code.startsWith('ERR_JWS') || code.startsWith('ERR_JWKS_NO_MATCHING_KEY') || code === 'ERR_JOSE_NOT_SUPPORTED') {
      throw fail(401, 'Invalid token');
    }
    if (code === 'ERR_JWKS_TIMEOUT' || code === 'ERR_JWKS_MULTIPLE_MATCHING_KEYS' || (e instanceof TypeError)) {
      console.error('JWKS verification unavailable', code || (e as Error).name);
      throw fail(503, 'Authentication service temporarily unavailable');
    }
    throw fail(401, 'Invalid token');
  });

  const rawTid = typeof payload.tid === 'string' ? payload.tid : '';
  if (!UUID_RE.test(rawTid)) throw fail(401, 'Invalid tenant claim');
  const tid = rawTid.toLowerCase();
  const expectedIssuer =
    payload.ver === '1.0'
      ? `https://sts.windows.net/${tid}/`
      : payload.ver === '2.0'
        ? `https://login.microsoftonline.com/${tid}/v2.0`
        : null;

  if (!expectedIssuer || payload.iss?.toLowerCase() !== expectedIssuer) {
    throw fail(401, 'Unexpected issuer');
  }
  if (cfg.ALLOWED_TENANTS.length && !cfg.ALLOWED_TENANTS.includes(tid)) throw fail(403, 'Tenant is not onboarded');

  const roles = Array.isArray(payload.roles) ? payload.roles : [];
  const hasRole = !cfg.REQUIRED_ROLE || roles.includes(cfg.REQUIRED_ROLE);
  if (requireRole && !hasRole) throw fail(403, `Missing app role ${cfg.REQUIRED_ROLE}`);

  // The optional roles count only together with the base role, even if that one is not required to sign in.
  const hasExtra = (role: string) => roles.includes(role) && roles.includes(cfg.REQUIRED_ROLE || 'Hub.Reader');
  const oid = typeof payload.oid === 'string' && UUID_RE.test(payload.oid) ? payload.oid.toLowerCase() : undefined;
  return {
    tid, name: String(payload.preferred_username ?? payload.name ?? ''), hasRole,
    ...(hasExtra('Hub.TraceReader') ? { hasTraceRole: true } : {}),
    ...(hasExtra('Hub.Operator') ? { hasOperatorRole: true } : {}),
    ...(oid ? { oid } : {}),
  };
};

export const authenticate = makeAuthenticator(jwks);
