import { describe, expect, it } from 'vitest';
import { dmarcPolicy } from '../src/collectors/exchangeAuth';
import { parseRisk } from '../src/collectors/exchangeRisk';

const raw = {
  acceptedDomains: ['Contoso.com'],
  forwarding: [
    { UserPrincipalName: 'a@contoso.com', ForwardingSmtpAddress: 'smtp:boss@contoso.com' },
    { UserPrincipalName: 'b@contoso.com', ForwardingSmtpAddress: 'smtp:me@gmail.com' },
  ],
  rules: [
    { Name: 'Allow Partner', SetSCL: -1, WhenChanged: '2026-11-01T10:00:00' },
    { Name: 'Copy to archive', SetSCL: null, WhenChanged: '2026-10-01T10:00:00' },
  ],
  shared: ['svc@contoso.com'],
  dkim: [{ Domain: 'contoso.com', Enabled: true }],
  connectors: [],
  trace: { failed: 4, pending: 1 } as { failed: number; pending: number } | null,
  skipped: [] as string[],
};

describe('parseRisk', () => {
  it('keeps only forwarding that leaves the organization and explains each rule', () => {
    const r = parseRisk(raw);
    expect(r.forwarding).toEqual([{ upn: 'b@contoso.com', target: 'me@gmail.com' }]);
    expect(r.rules.map((x) => x.why)).toEqual(['Sets SCL -1, skipping spam filtering', 'Redirects or copies mail']);
    expect(r).toMatchObject({ sharedSignIn: ['svc@contoso.com'], failed24h: 4, pending24h: 1 });
  });

  it('reports sections that failed in PowerShell as unknown, not as zero', () => {
    const r = parseRisk({ ...raw, shared: [], connectors: [], trace: null, skipped: ['shared', 'connectors'] });
    expect(r).toMatchObject({ sharedSignIn: null, connectors: null, failed24h: null });
  });
});

describe('dmarcPolicy', () => {
  it('reads the policy tag and treats anything else as missing', () => {
    expect(dmarcPolicy('v=DMARC1; p=Reject; rua=mailto:x@y.z')).toBe('reject');
    expect(dmarcPolicy('v=DMARC1;p=none')).toBe('none');
    expect(dmarcPolicy('v=DMARC1; sp=reject')).toBe('missing');
    expect(dmarcPolicy(undefined)).toBe('missing');
  });
});
