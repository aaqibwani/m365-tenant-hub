import { describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';

vi.mock('../src/collectors/exchangeRisk', () => ({
  exchangeRisk: async () => ({
    forwarding: [{ upn: 'b@contoso.com', target: 'me@gmail.com' }],
    rules: [],
    sharedSignIn: ['svc@contoso.com'],
    dkim: [{ domain: 'contoso.com', enabled: false }],
    connectors: [{ name: 'Partner', type: 'Partner' }],
    failed24h: 12,
    pending24h: 3,
  }),
}));

vi.mock('node:dns/promises', () => ({
  resolveTxt: async (name: string) =>
    name === '_dmarc.contoso.com' ? [['v=DMARC1; p=none']] : name === 'contoso.com' ? [['v=spf1 -all']] : [],
}));

import { exchange } from '../src/collectors/usage';

describe('exchange with the worker enabled', () => {
  it('combines worker findings with DNS-based email authentication checks', async () => {
    const domains = [
      { id: 'contoso.com', isVerified: true, supportedServices: ['Email'] },
      { id: 'contoso.onmicrosoft.com', isVerified: true, supportedServices: ['Email'] },
    ];
    const g = { report: async () => [], list: async (p: string) => (p.includes('/domains') ? domains : []) } as unknown as Graph;
    const out = await exchange(g, 't');
    const value = (label: string) => out.kpis.find((k) => k.label === label)?.value;

    expect(value('Domains without DMARC enforcement')).toBe('1');
    expect(value('Domains without SPF')).toBe('0');
    expect(value('Domains without DKIM signing')).toBe('1');
    expect(value('Shared mailboxes with sign-in')).toBe('1');
    expect(value('Inbound connectors to review')).toBe('1');
    expect(value('Failed messages, 24h')).toBe('12');
    expect(out.tables.map((t) => t.title)).toContain('Email authentication by domain');
  });
});
