import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const urlWithoutSlash = (fallback: string) =>
  z.string().url().default(fallback).transform((u) => u.replace(/\/+$/, ''));

export const cfg = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    CLIENT_ID: z.string().min(1),
    CLIENT_SECRET: z.string().optional(),
    CLIENT_CERT_PATH: z.string().optional(),
    DATABASE_URL: z.string().min(1),
    // Owner role for migrations when DATABASE_URL is a restricted role (row-level security needs one).
    MIGRATE_DATABASE_URL: z.string().optional(),
    FRONTEND_URL: urlWithoutSlash('http://localhost:5173'),
    CORS_ORIGINS: z.string().optional(),
    BACKEND_URL: urlWithoutSlash('http://localhost:3001'),
    // Signs the consent link state. Set it explicitly when running more than one instance.
    STATE_SECRET: z.string().min(16).default(() => randomUUID()),
    // Keys the opaque item references in flyout URLs. Without it, no item lists are stored or shown.
    DETAIL_REF_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(32).optional()),
    ALLOWED_TENANTS: z.string().default('').transform((s) => s.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)),
    REQUIRED_ROLE: z.string().default('Hub.Reader'),
    COLLECT_MINUTES: z.coerce.number().positive().default(30),
    REFRESH_COOLDOWN_SECONDS: z.coerce.number().int().min(0).default(60),
    RETENTION_DAYS: z.coerce.number().int().min(1).default(90),
    // When true, collectors read organization-wide Teams call records for the audio quality KPI.
    ORG_CALL_RECORDS: z.preprocess((v) => v === 'true' || v === '1', z.boolean()).default(false),
  })
  .parse(process.env);

if (!process.env.STATE_SECRET && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  console.warn('STATE_SECRET is not set; using an ephemeral secret. Set STATE_SECRET in production so admin consent links survive restarts.');
}

if (!cfg.DETAIL_REF_SECRET && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  console.warn('DETAIL_REF_SECRET is not set; the lists behind KPI counts are turned off. Set it to at least 32 random characters.');
}
