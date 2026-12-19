import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { cfg } from '../config';

const run = promisify(execFile);

export interface ExchangeRisk {
  forwarding: { upn: string; target: string }[];
  rules: { name: string; why: string; changed: string }[];
  // Null means the optional section failed in PowerShell, which is different from zero findings.
  sharedSignIn: string[] | null;
  dkim: { domain: string; enabled: boolean }[] | null;
  connectors: { name: string; type: string }[] | null;
  failed24h: number | null;
  pending24h: number | null;
}

interface RawRisk {
  acceptedDomains: string[];
  forwarding: { UserPrincipalName: string; ForwardingSmtpAddress: string }[];
  rules: { Name: string; SetSCL?: number | null; WhenChanged?: string }[];
  shared: string[];
  dkim: { Domain: string; Enabled: boolean }[];
  connectors: { Name: string; ConnectorType: string }[];
  trace: { failed: number; pending: number } | null;
  skipped?: string[];
}

export function parseRisk(raw: RawRisk): ExchangeRisk {
  const ours = new Set(raw.acceptedDomains.map((d) => d.toLowerCase()));
  const ok = (section: string) => !(raw.skipped ?? []).includes(section);
  return {
    forwarding: raw.forwarding
      .map((m) => ({ upn: String(m.UserPrincipalName), target: String(m.ForwardingSmtpAddress).replace(/^smtp:/i, '') }))
      .filter((m) => !ours.has(m.target.split('@').pop()!.toLowerCase())),
    rules: raw.rules.map((r) => ({
      name: String(r.Name),
      why: r.SetSCL === -1 ? 'Sets SCL -1, skipping spam filtering' : 'Redirects or copies mail',
      changed: String(r.WhenChanged ?? '').slice(0, 10),
    })),
    sharedSignIn: ok('shared') ? raw.shared : null,
    dkim: ok('dkim') ? raw.dkim.map((d) => ({ domain: d.Domain, enabled: d.Enabled })) : null,
    connectors: ok('connectors') ? raw.connectors.map((c) => ({ name: c.Name, type: c.ConnectorType })) : null,
    failed24h: raw.trace?.failed ?? null,
    pending24h: raw.trace?.pending ?? null,
  };
}

// Graph has no API for mailbox forwarding, transport rules or connectors, so a PowerShell 7 worker reads them.
export async function exchangeRisk(tid: string): Promise<ExchangeRisk | null> {
  if (!cfg.EXO_PFX_PATH) return null;
  const script = resolve(process.cwd(), 'scripts/exchange-risk.ps1');
  const { stdout } = await run('pwsh', ['-NoProfile', '-File', script, '-Tenant', tid, '-AppId', cfg.CLIENT_ID], {
    maxBuffer: 32e6,
    timeout: 300_000,
  });
  return parseRisk(JSON.parse(stdout));
}
