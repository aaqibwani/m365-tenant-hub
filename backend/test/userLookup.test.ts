import type { ServiceSnapshot } from '@hub/shared';
import { describe, expect, it } from 'vitest';
import { lookupUser } from '../src/insights/userLookup';

const snap = (partial: Partial<ServiceSnapshot> & { service: ServiceSnapshot['service'] }): ServiceSnapshot => ({
  collectedAt: '2026-12-20T00:00:00Z',
  kpis: [],
  tables: [],
  ...partial,
});

describe('lookupUser', () => {
  it('matches rows and KPIs case-insensitively across services', () => {
    const snapshots = [
      snap({
        service: 'exchange',
        tables: [{ title: 'Mailboxes nearest quota', columns: ['Owner', 'Usage'], rows: [['Alice@Contoso.com', '95%'], ['bob@contoso.com', '10%']] }],
        kpis: [{ label: 'Top owner', value: 'alice@contoso.com', status: 'in', statusText: 'Info', hint: 'Highest usage' }],
      }),
      snap({
        service: 'entra',
        tables: [{ title: 'Users without MFA', columns: ['User', 'Admin'], rows: [['alice@contoso.com', 'Yes']] }],
      }),
    ];
    const hits = lookupUser('ALICE@contoso.com', snapshots);
    expect(hits).toHaveLength(3);
    expect(hits.map((h) => h.service)).toEqual(['exchange', 'exchange', 'entra']);
  });

  it('caps returned hits at 40 and returns empty for non-matching queries', () => {
    const rows = Array.from({ length: 50 }, (_, i) => [`user${i}@contoso.com`, '90%']);
    const snapshots = [snap({ service: 'sharepoint', tables: [{ title: 'Sites', columns: ['Owner', 'Usage'], rows }] })];
    expect(lookupUser('@contoso.com', snapshots)).toHaveLength(40);
    expect(lookupUser('nobody@example.org', snapshots)).toEqual([]);
  });
});
