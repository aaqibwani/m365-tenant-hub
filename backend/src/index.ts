import cors from '@fastify/cors';
import Fastify from 'fastify';
import { jwtVerify, SignJWT } from 'jose';
import { SERVICES, type ServiceKey, type ServiceSnapshot } from '@hub/shared';
import { authenticate, type User } from './auth';
import { cfg } from './config';
import { collectAndStore, collectTenant, inflight, refreshWait, startScheduler } from './scheduler';
import { latest, latestAll, migrate, pool, registerTenant, touchTenant } from './store';

declare module 'fastify' {
  interface FastifyRequest {
    user: User;
  }
}

await migrate();
const app = Fastify({ logger: true });
await app.register(cors, {
  origin: (origin, callback) => {
    const allowed = [
      cfg.FRONTEND_URL,
      ...(cfg.CORS_ORIGINS ?? '').split(',').map((value) => value.trim()).filter(Boolean),
    ];
    callback(null, !origin || allowed.includes(origin));
  },
});

const secret = new TextEncoder().encode(cfg.STATE_SECRET);

// The signed state proves this consent link was issued by us for that tenant.
const consentUrl = async (tid: string) => {
  const state = await new SignJWT({ tid }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('30m').sign(secret);
  const redirect = encodeURIComponent(`${cfg.BACKEND_URL}/api/consent/callback`);
  return `https://login.microsoftonline.com/${tid}/adminconsent?client_id=${cfg.CLIENT_ID}&redirect_uri=${redirect}&state=${state}`;
};

// Entra redirects the admin's browser here after consent; there is no bearer token on this request.
app.get('/api/consent/callback', async (req, reply) => {
  const q = req.query as Record<string, string>;
  const done = (result: string) => reply.redirect(`${cfg.FRONTEND_URL}/?consent=${result}`);
  try {
    const { payload } = await jwtVerify(q.state ?? '', secret);
    if (payload.tid !== q.tenant || String(q.admin_consent).toLowerCase() !== 'true') return done('failed');
    await registerTenant(String(payload.tid), 'active');
    void collectTenant(String(payload.tid));
    return done('granted');
  } catch {
    return done('failed');
  }
});

app.get('/healthz', async () => {
  await pool.query('select 1');
  return { ok: true };
});

app.addHook('preHandler', async (req, reply) => {
  if (!req.url.startsWith('/api/') || req.url.startsWith('/api/consent/')) return;
  const onboarding = req.url.split('?')[0] === '/api/onboarding';
  try {
    req.user = await authenticate(req.headers.authorization, !onboarding);
    const status = await touchTenant(req.user.tid);
    if (status === 'revoked') throw Object.assign(new Error('Access for this tenant has been revoked'), { status: 403 });
    if (!onboarding && status !== 'active') {
      throw Object.assign(new Error('Your organization has not connected M365 Tenant Hub yet. Ask a tenant administrator to complete setup.'), { status: 403 });
    }
  } catch (e) {
    return reply.code((e as { status?: number }).status ?? 500).send({ error: (e as Error).message });
  }
});

// Signed-in users can check setup and obtain the tenant-specific consent link before Hub.Reader is assigned.
// Microsoft itself requires an authorized tenant administrator to approve the permissions.
app.get('/api/onboarding', async (req) => ({
  tenantStatus: await touchTenant(req.user.tid),
  hasRole: req.user.hasRole,
  consentUrl: await consentUrl(req.user.tid),
}));

// Stored snapshot, or an empty placeholder while the first collection runs.
const view = (tid: string, service: ServiceKey, snap?: ServiceSnapshot): ServiceSnapshot => ({
  ...(snap ?? { service, collectedAt: '', kpis: [], tables: [] }),
  pending: !snap || inflight.has(`${tid}:${service}`),
});

app.get('/api/me', async (req) => ({ ...req.user, consentUrl: await consentUrl(req.user.tid) }));

app.get('/api/overview', async (req) => {
  const { tid } = req.user;
  const stored = new Map((await latestAll(tid)).map((s) => [s.service, s]));
  const missing = SERVICES.map((s) => s.key).filter((k) => !stored.has(k));
  if (missing.length) void collectTenant(tid, missing);
  return SERVICES.map((s) => view(tid, s.key, stored.get(s.key)));
});

app.get<{ Params: { key: ServiceKey } }>('/api/services/:key', async (req, reply) => {
  const { tid } = req.user;
  const { key } = req.params;
  if (!SERVICES.some((s) => s.key === key)) return reply.code(404).send({ error: 'Unknown service' });
  const snap = await latest(tid, key);
  if (!snap) void collectAndStore(tid, key);
  return view(tid, key, snap);
});

app.post('/api/refresh', async (req, reply) => {
  const wait = refreshWait(`${req.user.tid}:all`);
  if (wait) return reply.code(429).send({ error: `Refresh is limited, try again in ${wait}s` });
  void collectTenant(req.user.tid);
  return reply.code(202).send({ started: true });
});

app.post<{ Params: { key: ServiceKey } }>('/api/services/:key/refresh', async (req, reply) => {
  const { tid } = req.user;
  const { key } = req.params;
  if (!SERVICES.some((s) => s.key === key)) return reply.code(404).send({ error: 'Unknown service' });
  const wait = refreshWait(`${tid}:${key}`);
  if (wait) return reply.code(429).send({ error: `Refresh is limited, try again in ${wait}s` });
  void collectAndStore(tid, key);
  return reply.code(202).send({ started: true });
});

startScheduler();
await app.listen({ port: cfg.PORT, host: '0.0.0.0' });
