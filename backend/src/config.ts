import { randomUUID } from 'node:crypto';
import { z } from 'zod';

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
    COLLECT_MINUTES: z.coerce.number().default(30),
    REFRESH_COOLDOWN_SECONDS: z.coerce.number().default(60),
    RETENTION_DAYS: z.coerce.number().default(90),
    EXO_PFX_PATH: z.string().optional(),
    // Opt in to the SharePoint admin REST API for the tenant storage quota (needs CLIENT_CERT_PATH).
    SPO_ADMIN_API: z.string().default('false').transform((v) => v === 'true'),
  })
  .parse(process.env);
