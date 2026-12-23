import { describe, expect, it } from 'vitest';
import type { Graph } from '../src/graph';
import { entraCaPosture, entraSignInAggregates } from '../src/collectors/entraExtended';

const kpiOf = (out: { kpis: { label: string; value: string; status: string }[] }, label: string) =>
  out.kpis.find((k) => k.label === label)!;

describe('entraSignInAggregates', () => {
  it('sums all CA policy blocks, not only the top 5 slice', async () => {
    const policies = Array.from({ length: 7 }, (_, i) => ({
      displayName: `Policy ${i + 1}`,
      result: 'failure',
    }));
    const rows = policies.map((p, i) => ({
      status: { errorCode: 53003 },
      appliedConditionalAccessPolicies: i === 0 ? [p, { displayName: 'Policy 1', result: 'failure' }] : [p],
    }));
    const g = {
      get: async () => ({ value: [...rows, { status: { errorCode: 0 } }] }),
    } as unknown as Graph;

    const out = await entraSignInAggregates(g, 't');
    expect(kpiOf(out, 'Sign-in failures, 24h').value).toBe('7');
    expect(kpiOf(out, 'CA policy blocks, 24h').value).toBe('8');
    expect(out.tables[1].rows).toHaveLength(5);
    expect(out.tables[1].rows[0]).toEqual(['Policy 1', '2']);
  });

  it('returns n/a when sign-in logs are denied', async () => {
    const g = { get: async () => { throw new Error('Graph 403'); } } as unknown as Graph;
    const out = await entraSignInAggregates(g, 't');
    expect(kpiOf(out, 'Sign-in failures, 24h').value).toBe('n/a');
  });
});

describe('entraCaPosture', () => {
  it('does not treat name-only MFA or unassigned legacy blocks as effective', async () => {
    const g = {
      list: async () => [
        {
          displayName: 'Admin MFA Policy',
          state: 'enabled',
          conditions: { users: { includeUsers: ['None'] }, clientAppTypes: ['exchangeActiveSync'] },
          grantControls: { operator: 'OR', builtInControls: ['mfa', 'compliantDevice'] },
        },
        {
          displayName: 'Block Legacy Unassigned',
          state: 'enabled',
          conditions: { users: { includeUsers: ['None'] }, clientAppTypes: ['exchangeActiveSync'] },
          grantControls: { operator: 'OR', builtInControls: ['block'] },
        },
      ],
    } as unknown as Graph;

    const out = await entraCaPosture(g, 't');
    expect(kpiOf(out, 'CA policies enabled').value).toBe('2');
    expect(kpiOf(out, 'CA requires MFA (any policy)').value).toBe('No');
    expect(kpiOf(out, 'CA blocks legacy Exchange ActiveSync').value).toBe('No');
    expect(out.tables[0].rows[0][0]).toContain('No enabled policy clearly requiring MFA for admin roles');
  });

  it('recognizes role-targeted MFA and clientAppTypes all legacy blocks', async () => {
    const g = {
      list: async () => [
        {
          displayName: 'Baseline Role Policy',
          state: 'enabled',
          conditions: { users: { includeUsers: [], includeRoles: ['62e90394-69f5-4237-9190-012177145e10'] } },
          grantControls: { operator: 'AND', builtInControls: ['mfa'] },
        },
        {
          displayName: 'Block All Clients for Risk',
          state: 'enabled',
          conditions: { users: { includeUsers: ['All'] }, clientAppTypes: ['all'] },
          grantControls: { operator: 'OR', builtInControls: ['block'] },
        },
      ],
    } as unknown as Graph;

    const out = await entraCaPosture(g, 't');
    expect(kpiOf(out, 'CA requires MFA (any policy)').value).toBe('Yes');
    expect(kpiOf(out, 'CA blocks legacy Exchange ActiveSync').value).toBe('Yes');
    expect(out.tables).toEqual([]);
  });
});
