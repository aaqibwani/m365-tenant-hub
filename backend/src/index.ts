import cors from '@fastify/cors';
import Fastify from 'fastify';
import { jwtVerify, SignJWT } from 'jose';
import { SERVICES, type OverviewPayload, type ServiceKey, type ServiceSnapshot } from '@hub/shared';
import { authenticate, canTrace, type User } from './auth';
import { cfg } from './config';
import { detailRoutes } from './detailRoutes';
import { exchangeRoutes } from './exchange/routes';
import { graphFor } from './graph';
import { deliveryInput, lookupDelivery } from './insights/delivery';
import { present } from './insights/evidence';
import { collectAndStore, collectTenant, inflight, refreshWait, startScheduler } from './scheduler';
import { correlateInsights } from './insights/correlate';
import { operatorRoutes, withOperatorKpis } from './operatorRoutes';
import { notFound, requestLogger } from './requestLog';
import { safeError } from './safeError';
import { fetchAuditLogs } from './insights/auditLogs';
import { z } from 'zod';
import { latest, latestAll, migrate, pool, registerTenant, touchTenant, type TenantStatus } from './store';

declare module 'fastify' {
  interface FastifyRequest {
    user: User;
    tenantStatus?: TenantStatus;
  }
}

if (!cfg.CLIENT_SECRET && !cfg.CLIENT_CERT_PATH) {
  throw new Error('Configure CLIENT_SECRET or CLIENT_CERT_PATH before starting the API.');
}

await migrate();
const app = Fastify({ logger: requestLogger });
app.setNotFoundHandler(notFound);
const allowedOrigins = [
  cfg.FRONTEND_URL,
  ...(cfg.CORS_ORIGINS ?? '').split(',').map((value) => value.trim().replace(/\/+$/, '')).filter(Boolean),
];
await app.register(cors, {
  origin: (origin, callback) => {
    callback(null, !origin || allowedOrigins.includes(origin));
  },
});

app.addHook('onSend', async (_req, reply) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
});

app.setErrorHandler((err, req, reply) => {
  const error = err as { status?: number; statusCode?: number; message?: string };
  const status = error?.status ?? error?.statusCode ?? 500;
  if (status >= 500) {
    req.log.error({ err: safeError(err), route: req.routeOptions?.url }, 'Unhandled request error');
    return reply.code(status).send({ error: 'Internal server error' });
  }
  return reply.code(status).send({ error: error?.message ?? 'Request failed' });
});

const secret = new TextEncoder().encode(cfg.STATE_SECRET);
const STATE_ISSUER = 'm365-tenant-hub';
const STATE_AUDIENCE = 'consent-callback';
const uuidSchema = z.string().uuid();

// The signed state proves this consent link was issued by us for that tenant.
const consentUrl = async (rawTid: string) => {
  const tid = uuidSchema.parse(rawTid).toLowerCase();
  const state = await new SignJWT({ tid })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(STATE_ISSUER)
    .setAudience(STATE_AUDIENCE)
    .setExpirationTime('30m')
    .sign(secret);
  const redirect = encodeURIComponent(`${cfg.BACKEND_URL}/api/consent/callback`);
  return `https://login.microsoftonline.com/${tid}/adminconsent?client_id=${cfg.CLIENT_ID}&redirect_uri=${redirect}&state=${state}`;
};

// Entra redirects the admin's browser here after consent; there is no bearer token on this request.
app.get('/api/consent/callback', async (req, reply) => {
  const q = req.query as Record<string, unknown>;
  const state = typeof q.state === 'string' ? q.state : '';
  const tenant = typeof q.tenant === 'string' ? q.tenant.toLowerCase() : '';
  const adminConsent = typeof q.admin_consent === 'string' ? q.admin_consent.toLowerCase() : '';
  const done = (result: string) => reply.redirect(`${cfg.FRONTEND_URL}/?consent=${result}`);
  try {
    const { payload } = await jwtVerify(state, secret, {
      algorithms: ['HS256'],
      issuer: STATE_ISSUER,
      audience: STATE_AUDIENCE,
    });
    const tid = typeof payload.tid === 'string' ? payload.tid.toLowerCase() : '';
    if (!uuidSchema.safeParse(tid).success || tid !== tenant || adminConsent !== 'true') return done('failed');
    const activated = await registerTenant(tid, 'active');
    if (activated) void collectTenant(tid);
    return done(activated ? 'granted' : 'failed');
  } catch (e) {
    req.log.warn({ err: e instanceof Error ? e.name : 'UnknownError' }, 'Consent callback failed');
    return done('failed');
  }
});

app.get('/healthz', async () => {
  await pool.query('select 1');
  return { ok: true, features: { exchangeConfiguration: true } };
});

app.addHook('preHandler', async (req, reply) => {
  const routeUrl = req.routeOptions?.url ?? '';
  if (!routeUrl.startsWith('/api/') || routeUrl.startsWith('/api/consent/')) return;
  reply.header('Cache-Control', 'private, no-store');
  const onboarding = routeUrl === '/api/onboarding';
  try {
    req.user = await authenticate(req.headers.authorization, !onboarding);
    const status = await touchTenant(req.user.tid);
    req.tenantStatus = status;
    if (status === 'revoked') throw Object.assign(new Error('Access for this tenant has been revoked'), { status: 403 });
    if (!onboarding && status !== 'active') {
      throw Object.assign(new Error('Your organization has not connected M365 Tenant Hub yet. Ask a tenant administrator to complete setup.'), { status: 403 });
    }
  } catch (e) {
    const status = (e as { status?: number }).status ?? 500;
    if (status >= 500) {
      req.log.error({ err: safeError(e), route: routeUrl }, 'Auth/tenant preHandler failed');
      return reply.code(status).send({ error: status === 503 ? (e as Error).message : 'Internal server error' });
    }
    return reply.code(status).send({ error: (e as Error).message });
  }
});

// Cached Entra organization display name per tenant (24h TTL, bounded).
const MAX_TENANT_NAME_CACHE = 500;
const tenantNameCache = new Map<string, { name?: string; expiresAt: number }>();
async function getTenantName(tid: string): Promise<string | undefined> {
  const cached = tenantNameCache.get(tid);
  if (cached && cached.expiresAt > Date.now()) return cached.name;
  const setCached = (name: string | undefined, ttlMs: number) => {
    if (tenantNameCache.size >= MAX_TENANT_NAME_CACHE) {
      const oldest = tenantNameCache.keys().next().value;
      if (oldest !== undefined) tenantNameCache.delete(oldest);
    }
    tenantNameCache.set(tid, { name, expiresAt: Date.now() + ttlMs });
  };
  try {
    const res = await graphFor(tid).get<{ value?: { displayName?: string }[] }>('/organization?$select=displayName');
    const name = res?.value?.[0]?.displayName?.trim() || undefined;
    setCached(name, 24 * 60 * 60_000);
    return name;
  } catch {
    setCached(undefined, 10 * 60_000);
    return undefined;
  }
}

// Signed-in users can check setup and obtain the tenant-specific consent link before Hub.Reader is assigned.
// Microsoft itself requires an authorized tenant administrator to approve the permissions.
app.get('/api/onboarding', async (req) => {
  const tenantStatus = req.tenantStatus ?? await touchTenant(req.user.tid);
  const [consent, tenantName] = await Promise.all([
    consentUrl(req.user.tid),
    tenantStatus === 'active' ? getTenantName(req.user.tid) : Promise.resolve(undefined),
  ]);
  return {
    tenantStatus,
    hasRole: req.user.hasRole,
    consentUrl: consent,
    tenantName,
  };
});

// Stored snapshot, or an empty placeholder while the first collection runs.
const view = (tid: string, service: ServiceKey, snap?: ServiceSnapshot): ServiceSnapshot => ({
  ...(snap ? present(snap, tid) : { service, collectedAt: '', kpis: [], tables: [] }),
  pending: !snap || inflight.has(`${tid}:${service}`),
});

app.get('/api/me', async (req) => ({
  ...req.user,
  consentUrl: await consentUrl(req.user.tid),
  tenantName: await getTenantName(req.user.tid),
}));

app.get('/api/overview', async (req) => {
  const { tid } = req.user;
  const stored = new Map((await withOperatorKpis(tid, await latestAll(tid))).map((s) => [s.service, s]));
  const missing = SERVICES.map((s) => s.key).filter((k) => !stored.has(k));
  if (missing.length) void collectTenant(tid, missing);
  const services = SERVICES.map((s) => view(tid, s.key, stored.get(s.key)));
  const payload: OverviewPayload = {
    services,
    insights: correlateInsights(services),
  };
  return payload;
});

app.post('/api/delivery', { bodyLimit: 2048 }, async (req, reply) => {
  if (!canTrace(req.user)) return reply.code(403).send({ error: 'Delivery lookup is not authorized.' });
  const parsed = deliveryInput.safeParse(req.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: 'Use an exact Internet Message-ID, recipient and up to 24 hours within the past 30 days.' });
  }
  const { tid } = req.user;
  const wait = refreshWait(`${tid}:delivery`);
  if (wait) return reply.header('Retry-After', String(wait)).code(429).send({ error: `Retry lookup in ${wait}s.` });
  return lookupDelivery(graphFor(tid), parsed.data);
});

const auditQueryParams = z.object({
  hours: z.coerce.number().refine((v): v is 24 | 72 | 168 => v === 24 || v === 72 || v === 168).default(24),
  refresh: z.enum(['true', 'false']).optional(),
});

app.get('/api/audit-logs', async (req, reply) => {
  const parsed = auditQueryParams.safeParse(req.query);
  if (!parsed.success) {
    return reply.code(400).send({ error: 'Invalid audit log parameters. Use hours=24, 72, or 168.' });
  }
  const { tid } = req.user;
  const forceRefresh = parsed.data.refresh === 'true';
  if (forceRefresh) {
    const wait = refreshWait(`${tid}:audit`);
    if (wait) return reply.header('Retry-After', String(wait)).code(429).send({ error: `Refresh is limited, try again in ${wait}s` });
  }
  return fetchAuditLogs(graphFor(tid), tid, parsed.data.hours, forceRefresh);
});

await app.register(detailRoutes);
await app.register(exchangeRoutes);
await app.register(operatorRoutes);

app.get<{ Params: { key: string } }>('/api/services/:key', async (req, reply) => {
  const { tid } = req.user;
  const key = req.params.key as ServiceKey;
  if (!SERVICES.some((s) => s.key === key)) return reply.code(404).send({ error: 'Unknown service' });
  const snap = await latest(tid, key);
  if (!snap) void collectAndStore(tid, key);
  const [shown] = snap ? await withOperatorKpis(tid, [snap]) : [];
  return { ...view(tid, key, shown), deliveryLookup: key === 'defender' && canTrace(req.user) };
});

app.post('/api/refresh', async (req, reply) => {
  const wait = refreshWait(`${req.user.tid}:all`);
  if (wait) return reply.header('Retry-After', String(wait)).code(429).send({ error: `Refresh is limited, try again in ${wait}s` });
  void collectTenant(req.user.tid);
  return reply.code(202).send({ started: true });
});

app.post<{ Params: { key: string } }>('/api/services/:key/refresh', async (req, reply) => {
  const { tid } = req.user;
  const key = req.params.key as ServiceKey;
  if (!SERVICES.some((s) => s.key === key)) return reply.code(404).send({ error: 'Unknown service' });
  const wait = refreshWait(`${tid}:${key}`);
  if (wait) return reply.header('Retry-After', String(wait)).code(429).send({ error: `Refresh is limited, try again in ${wait}s` });
  void collectAndStore(tid, key);
  return reply.code(202).send({ started: true });
});

await app.listen({ port: cfg.PORT, host: '0.0.0.0' });
const stopScheduler = startScheduler();

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down gracefully');
    try {
      await stopScheduler();
      await app.close();
      await pool.end();
      process.exit(0);
    } catch (e) {
      app.log.error({ err: safeError(e) }, 'Shutdown error');
      process.exit(1);
    }
  });
}
