import { describe, expect, it, vi } from 'vitest';
import { graphPages, type Graph } from '../src/graph';
import { defender } from '../src/posture/defender';

// Exercise graphPages with a fixture loader only; no tenant configuration is needed.
vi.mock('../src/config', () => ({ cfg: {} }));

const now = Date.parse('2026-06-10T12:00:00Z');
const yesterday = '2026-06-09T12:00:00Z';
const run = (id: string, mock: object) => defender.find(c => c.id === id)!.run(mock as Graph, now);
const list = (values: unknown[]) => ({ list: vi.fn().mockResolvedValue(values) });

describe('Defender posture feeds', () => {
  it('gates each source separately and attributes only outbound mail to Exchange', () => {
    expect(defender.map(c => [c.id, c.service, ...c.refs, ...c.permissions])).toEqual([
      ['defenderAlerts', 'defender', 'ZTA.41121', 'SecurityAlert.Read.All'],
      ['defenderIncidents', 'defender', 'ZTA.41061', 'SecurityIncident.Read.All'],
      ['dlpAlerts', 'purview', 'SecurityAlert.Read.All'],
      ['secureScoreBacklog', 'defender', 'MT.1264', 'SecurityEvents.Read.All'],
      ['attackSimulation', 'defender', 'ZTA.41036', 'AttackSimulation.Read.All'],
      ['identityHealth', 'defender', 'MT.1059', 'SecurityIdentitiesHealth.Read.All'],
      ['defaultDomainOutbound', 'exchange', 'MT.1074', 'ThreatHunting.Read.All'],
    ]);
  });

  const item = {
    id: 'private-id', title: 'private title', displayName: 'private name', assignedTo: 'private@example.org',
    severity: 'medium', status: 'inProgress', createdDateTime: yesterday,
  };
  it.each([
    ['defenderAlerts', 'alerts_v2', 'new', 'cr'],
    // Unassigned incidents are critical from four hours, like their KPI.
    ['defenderIncidents', 'incidents', 'active', 'wn'],
  ])('counts every page of %s without including owners or titles', async (id, collection, status, expected) => {
    const next = `https://graph.microsoft.com/v1.0/security/${collection}?$skip=100`;
    const load = vi.fn().mockResolvedValueOnce({
      value: Array.from({ length: 100 }, (_, i) => ({ ...item, id: String(i) })), '@odata.nextLink': next,
    }).mockResolvedValueOnce({
      value: [{ ...item, status, severity: 'high', assignedTo: null, createdDateTime: '2026-06-10T11:30:00Z' }],
    });
    const result = await run(id, { list: (path: string) => graphPages(path, load) });
    expect(load.mock.calls[0][0]).toMatch(`/security/${collection}?$filter=status ne 'resolved'`);
    expect(load.mock.calls[0][0]).not.toMatch(/serviceSource|createdDateTime/);
    expect(load).toHaveBeenLastCalledWith(next);
    expect(result.status).toBe(expected);
    expect(result.detail).toContain('101; 1 unassigned; 100 at least 24h old');
    expect(result.table?.rows[1]).toEqual(['medium', '100', '0', '100', '24h']);
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('includes incidents awaiting action, even with whitespace for the owner', async () => {
    const result = await run('defenderIncidents', list([{ ...item, assignedTo: ' ', status: 'awaitingAction' }]));
    expect(result.status).toBe('wn');
    expect(result.detail).toContain('1 unassigned');
    expect((await run('defenderAlerts', list([]))).status).toBe('ok');
  });

  it('rejects unknown, incomplete, duplicate or future queue evidence', async () => {
    for (const changes of [
      { status: 'unknownFutureValue' }, { severity: 'unknown' }, { assignedTo: undefined },
      { createdDateTime: 'tomorrow' }, { createdDateTime: '2027-01-01T00:00:00Z' },
    ]) {
      await expect(run('defenderAlerts', list([{ ...item, ...changes }]))).rejects.toThrow();
    }
    await expect(run('defenderIncidents', list([item, item]))).rejects.toThrow();
    await expect(run('defenderIncidents', { list: vi.fn().mockRejectedValue(new Error('Graph 403')) }))
      .rejects.toThrow('Graph 403');
  });
});

describe('Secure Score', () => {
  const control = { controlName: 'AdminMFA', score: 2, description: 'private description' };
  const profile = { id: 'AdminMFA', maxScore: 2, deprecated: false };
  function graph(controlScores: unknown[], profiles: unknown[], currentScore = 2, maxScore = 2) {
    const get = vi.fn().mockResolvedValue({ value: [{ createdDateTime: yesterday, currentScore, maxScore, controlScores }] });
    return { get, ...list(profiles) };
  }

  it('joins the latest snapshot to profiles, sorts by gap, and limits only displayed rows', async () => {
    const controls = Array.from({ length: 10 }, (_, i) => ({ ...control, controlName: `Control${i}`, score: 0.5 }));
    const g = graph([...controls, control], [
      ...controls.map(({ controlName }, i) => ({ ...profile, id: controlName.toLowerCase(), maxScore: i + 1 })),
      profile, { ...profile, id: 'NotScored' },
    ], 7, 57);
    const result = await run('secureScoreBacklog', g);
    expect(g.get).toHaveBeenCalledWith('/security/secureScores?$top=1');
    expect(g.list).toHaveBeenCalledWith('/security/secureScoreControlProfiles');
    expect(result.status).toBe('wn');
    expect(result.detail).toContain('10 of 11');
    expect(result.table?.rows).toHaveLength(8);
    expect(result.table?.rows[0]).toEqual(['Control9', '0.5', '10']);
    expect(JSON.stringify(result)).not.toMatch(/private|NotScored/);
  });

  it('does not pass unsupported controls or count a documented exception as completed', async () => {
    const update = { state: 'Reviewed', updatedDateTime: yesterday, comment: 'private' };
    for (const p of [
      { id: 'Unmatched' }, { deprecated: true }, { maxScore: null }, { maxScore: 0 },
      { controlStateUpdates: [update] },
    ]) {
      const result = await run('secureScoreBacklog', graph([control], [{ ...profile, ...p }]));
      expect(result.status).toBe('in');
      expect(result.detail).toContain('1 excluded');
    }
    const controlStateUpdates = [
      { ...update, state: 'Planned' }, { ...update, updatedDateTime: '2026-06-08T00:00:00Z' },
    ];
    const g = graph([control], [{ ...profile, maxScore: 3, controlStateUpdates }], 2, 3);
    expect((await run('secureScoreBacklog', g)).status).toBe('wn');
  });

  it('does not infer completion from missing or inconsistent scores', async () => {
    expect((await run('secureScoreBacklog', graph([control], [profile]))).status).toBe('ok');
    expect((await run('secureScoreBacklog', graph([control], [profile], 2, 3))).status).toBe('in');
    for (const g of [
      graph([], [profile]), graph([control], []), graph([control, control], [profile]),
      { ...graph([control], [profile]), get: async () => ({ value: [{ createdDateTime: '2026-05-01T00:00:00Z',
        currentScore: 2, maxScore: 2, controlScores: [control] }] }) },
      graph([control], [profile], 3, 2),
      graph([{ ...control, score: 3 }], [profile]), graph([{ ...control, score: null }], [profile]),
    ]) await expect(run('secureScoreBacklog', g)).rejects.toThrow();
  });
});

describe('Simulation and identity evidence', () => {
  it('uses the latest successful completion, not a scheduled or failed campaign', async () => {
    const old = { status: 'succeeded', completionDateTime: '2025-06-10T11:59:59Z' };
    const recent = { status: 'succeeded', completionDateTime: yesterday };
    const campaigns = [old, { ...recent, status: 'failed' }, { status: 'scheduled', completionDateTime: null }, { status: 'cancelled' }];
    expect((await run('attackSimulation', list(campaigns))).status).toBe('wn');
    expect((await run('attackSimulation', list([]))).status).toBe('wn');
    const result = await run('attackSimulation', list([recent, ...campaigns]));
    expect(result.status).toBe('ok');
    expect(result.detail).toContain('2026-06-09');
    for (const completionDateTime of [null, 'invalid', '2026-07-01T00:00:00Z']) {
      await expect(run('attackSimulation', list([{ ...recent, completionDateTime }]))).rejects.toThrow();
    }
    await expect(run('attackSimulation', list([{ status: 'unknown' }]))).rejects.toThrow();
  });

  it('separates open from suppressed or closed issues without exposing sensor details', async () => {
    const issue = { id: 'private-id', severity: 'high', status: 'open', sensorDNSNames: ['private.example.org'] };
    const inactive = [{ ...issue, id: '2', status: 'suppressed' }, { ...issue, id: '3', status: 'closed' }];
    const g = list([...inactive, issue]);
    const result = await run('identityHealth', g);
    expect(g.list).toHaveBeenCalledWith('/security/identities/healthIssues?$select=id,status,severity');
    expect(result.status).toBe('cr');
    expect(result.detail).toContain('Open issues: 1 (1 high severity); 1 suppressed');
    expect(JSON.stringify(result)).not.toContain('private');
    expect((await run('identityHealth', list(inactive))).status).toBe('in');
    expect((await run('identityHealth', list([]))).status).toBe('in');
    await expect(run('identityHealth', list([{ ...issue, status: 'unknownFutureValue' }]))).rejects.toThrow();
  });
});

describe('Default-domain outbound mail', () => {
  const days = Array.from({ length: 7 }, (_, i) => ({
    Day: `2026-06-0${9 - i}`, Events: 200, Outbound: 150, DefaultDomain: 99, Unknown: 0,
  }));

  it('requests only fixed daily aggregates and warns at 100 events per envelope domain', async () => {
    const hunt = vi.fn().mockResolvedValueOnce(days)
      .mockResolvedValueOnce([...days.slice(0, 6), { ...days[6], DefaultDomain: 100 }]);
    expect((await run('defaultDomainOutbound', { hunt })).status).toBe('ok');
    const result = await run('defaultDomainOutbound', { hunt });
    expect(result.status).toBe('wn');
    expect(result.detail).toContain('1 of 7 days');
    expect(result.table?.rows).toHaveLength(7);
    const query = hunt.mock.calls[0][0];
    expect(query).toContain('Timestamp >= startofday(ago(7d)) and Timestamp < startofday(now())');
    expect(query).toContain('SenderMailFromDomain endswith ".onmicrosoft.com"');
    expect(query).toContain('DefaultDomain = max(iff(isnotempty(Domain), Sent, 0)) by Day');
    expect(query).toMatch(/^EmailEvents\n.*\n\| summarize/);
    expect(query).not.toMatch(/Subject|Address|MessageId|project|take|join|union/i);
    expect(hunt.mock.calls[1][0]).toBe(query);
  });

  it('never assumes missing, duplicate, out-of-window or invalid daily aggregates are zero', async () => {
    for (const rows of [
      [], days.slice(1), [...days.slice(1), days[6]],
      ...[{ Day: '2026-06-10' }, { Unknown: 1 }, { DefaultDomain: -1 }, { DefaultDomain: 151 }, { Events: null }]
        .map(change => [{ ...days[0], ...change }, ...days.slice(1)]),
    ]) {
      await expect(run('defaultDomainOutbound', { hunt: vi.fn().mockResolvedValue(rows) })).rejects.toThrow();
    }
  });
});
