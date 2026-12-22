import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { cfg } from '../config';
import type { ExchangeSections } from '../posture/exchangeConfig';

const run = promisify(execFile);

export interface ExchangeRisk {
  configuration?: ExchangeSections;
  forwardingUnavailable?: boolean;
  rulesUnavailable?: boolean;
  forwarding: { upn: string; target: string }[];
  rules: { name: string; why: string; changed: string }[];
  // Null means the optional section failed in PowerShell, which is different from zero findings.
  sharedSignIn: string[] | null;
  dkim: { domain: string; enabled: boolean }[] | null;
  connectors: { name: string; type: string }[] | null;
  failed24h: number | null;
  pending24h: number | null;
}

const label = z.string().trim().min(1).max(1024);
const metric = z.number().int().nonnegative();
const workerOutput = z.object({
  acceptedDomains: z.array(label),
  forwarding: z.array(z.object({ UserPrincipalName: label, ForwardingSmtpAddress: label })),
  rules: z.array(z.object({ Name: label, SetSCL: z.union([z.number(), z.string()]).nullish(), WhenChanged: label.nullish() })),
  shared: z.array(label),
  dkim: z.array(z.object({ Domain: label, Enabled: z.boolean() })),
  connectors: z.array(z.object({ Name: label, ConnectorType: z.union([label, z.number()]).transform(String) })),
  trace: z.object({ failed: metric, pending: metric }).nullable(),
  skipped: z.array(label).optional(),
  configuration: z.unknown(),
});

export function parseRisk(input: unknown): ExchangeRisk {
  const raw = workerOutput.parse(input);
  const ours = new Set(raw.acceptedDomains.map((d) => d.toLowerCase()));
  const ok = (section: string) => !(raw.skipped ?? []).includes(section);
  const configuration = z.record(z.unknown()).safeParse(raw.configuration).data;
  if (configuration) {
    for (const section of raw.skipped ?? []) delete configuration[section];
    if (!ok('rules')) delete configuration.transportrule;
    if (!ok('domains')) delete configuration.accepteddomain;
  }
  return {
    configuration: ok('configuration') ? configuration : undefined,
    forwardingUnavailable: !ok('domains') || !ok('forwarding') || !ours.size,
    rulesUnavailable: !ok('rules'),
    forwarding: raw.forwarding
      .map((m) => ({ upn: String(m.UserPrincipalName), target: String(m.ForwardingSmtpAddress).replace(/^smtp:/i, '') }))
      .filter((m) => !ours.has(m.target.split('@').pop()!.toLowerCase())),
    rules: raw.rules.map((r) => ({
      name: String(r.Name),
      why: r.SetSCL === -1 || r.SetSCL === '-1' ? 'Sets SCL -1, skipping spam filtering' : 'Redirects or copies mail',
      changed: String(r.WhenChanged ?? '').slice(0, 10),
    })),
    sharedSignIn: ok('shared') ? raw.shared : null,
    dkim: ok('dkim') ? raw.dkim.map((d) => ({ domain: d.Domain, enabled: d.Enabled })) : null,
    connectors: ok('connectors') ? raw.connectors.map((c) => ({ name: c.Name, type: c.ConnectorType })) : null,
    failed24h: raw.trace?.failed ?? null,
    pending24h: raw.trace?.pending ?? null,
  };
}

// The optional PowerShell worker reads live Exchange settings in a single session.
export async function exchangeRisk(tid: string): Promise<ExchangeRisk | null> {
  if (!cfg.EXO_PFX_PATH) return null;
  const script = resolve(process.cwd(), 'scripts/exchange-risk.ps1');
  const args = ['-NoProfile', '-NonInteractive', '-File', script, '-Tenant', z.string().uuid().parse(tid),
    '-AppId', z.string().uuid().parse(cfg.CLIENT_ID)];
  if (cfg.EXCHANGE_CONFIG_SOURCES[tid.toLowerCase()] === 'worker') args.push('-Configuration');
  const { stdout } = await run('pwsh', args, {
    maxBuffer: 32e6,
    timeout: 300_000,
  });
  return parseRisk(JSON.parse(stdout));
}
