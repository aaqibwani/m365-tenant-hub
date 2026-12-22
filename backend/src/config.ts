import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { checks } from './posture/catalog';

const feature = z.enum(['I14', 'I06', 'I02', 'I07', 'I26', 'I15', 'intuneAudit', 'defenderDelivery', ...checks.map(c => c.id)]);
const validatedFeatures = z.string().default('{}').transform((value, ctx) => {
  try {
    return z.record(z.string().uuid().toLowerCase(), z.array(feature)).parse(JSON.parse(value || '{}'));
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Expected a JSON map of tenant UUIDs to validated Graph feature IDs' });
    return z.NEVER;
  }
});

const exchangeSources = z.string().default('{}').transform((value, ctx) => {
  try {
    return z.record(z.string().uuid().toLowerCase(), z.enum(['worker', 'snapshot'])).parse(JSON.parse(value || '{}'));
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Expected a JSON map of tenant UUIDs to worker or snapshot' });
    return z.NEVER;
  }
});

export const cfg = z
  .object({
    PORT: z.coerce.number().default(3001),
    CLIENT_ID: z.string().min(1),
    CLIENT_SECRET: z.string().optional(),
    CLIENT_CERT_PATH: z.string().optional(),
    DATABASE_URL: z.string().min(1),
    // Owner role for migrations when DATABASE_URL is a restricted role (row-level security needs one).
    MIGRATE_DATABASE_URL: z.string().optional(),
    FRONTEND_URL: z.string().default('http://localhost:5173'),
    CORS_ORIGINS: z.string().optional(),
    BACKEND_URL: z.string().default('http://localhost:3001'),
    // Signs the consent link state. Set it explicitly when running more than one instance.
    STATE_SECRET: z.string().min(16).default(() => randomUUID()),
    ALLOWED_TENANTS: z.string().default('').transform((s) => s.split(',').map((t) => t.trim()).filter(Boolean)),
    REQUIRED_ROLE: z.string().default('Hub.Reader'),
    GRAPH_INSIGHTS: validatedFeatures,
    COLLECT_MINUTES: z.coerce.number().positive().default(30),
    REFRESH_COOLDOWN_SECONDS: z.coerce.number().default(60),
    RETENTION_DAYS: z.coerce.number().default(90),
    EXO_PFX_PATH: z.string().optional(),
    EXCHANGE_CONFIG_SOURCES: exchangeSources,
    // Opt in to the SharePoint admin REST API for the tenant storage quota (needs CLIENT_CERT_PATH).
    SPO_ADMIN_API: z.string().default('false').transform((v) => v === 'true'),
  })
  .parse(process.env);

export const enabled = (tid: string, id: z.infer<typeof feature>) =>
  cfg.GRAPH_INSIGHTS[tid.toLowerCase()]?.includes(id) ?? false;
