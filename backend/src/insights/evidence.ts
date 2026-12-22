import type { InsightEvidence, InsightResult, ServiceSnapshot } from '@hub/shared';
import { cfg, enabled } from '../config';
import { snapshotLifetime } from '../posture/exchangeConfig';

type Id = InsightEvidence['id'];
const titles: Record<Id, string> = {
  I02: 'Interactive sign-in clusters',
  I06: 'SharePoint storage growth',
  I07: 'Device compliance trend',
  I14: 'Mailbox capacity forecast',
  I26: 'Group-connected site ownership',
};

export function unavailable(id: Id, action: string, incomplete = false): InsightResult {
  return {
    evidence: {
      id, title: titles[id], asOf: undefined, coverage: 'Not measured', confidence: 'unknown',
      state: incomplete ? 'incomplete' : 'unavailable', status: 'in', action,
      detail: incomplete ? 'Graph did not return a complete data set.' : 'No reliable observations available.',
    },
    kpis: [], tables: [],
  };
}

// Optional feeds must not take down the existing service snapshot or each other.
export async function measure(tid: string, id: Id, run: () => Promise<InsightResult>): Promise<InsightResult[]> {
  if (!enabled(tid, id)) return [];
  try {
    return [await run()];
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    const denied = /^Graph 40[13]/.test(message);
    return [unavailable(id, denied ? 'Verify application consent and licensing.' : 'Check collection and retry.',
      /pagination|continuation|Incomplete Graph|Graph 429|Graph 503/.test(message))];
  }
}

function recent(s: ServiceSnapshot, now: number) {
  const age = now - Date.parse(s.collectedAt);
  return age >= 0 && age <= 2 * cfg.COLLECT_MINUTES * 60_000;
}

export function freshSnapshot(s: ServiceSnapshot, now: number): boolean {
  return !s.error && !s.notImplemented && recent(s, now);
}

// Re-evaluate age and tenant opt-in at read time, including when the scheduler is offline.
export function present(s: ServiceSnapshot, tid: string, now = Date.now()): ServiceSnapshot {
  if (s.posture?.length) {
    // These reads run independently even if the base workload collector failed.
    const current = recent(s, now);
    const source = cfg.EXCHANGE_CONFIG_SOURCES[tid.toLowerCase()];
    const visible = s.posture.filter(f => f.source
      ? s.service === 'exchange' && f.source === source : enabled(tid, f.id));
    s = { ...s, posture: visible.map(f => {
      const age = now - Date.parse(f.observedAt ?? '');
      if (current && (f.source !== 'snapshot' || f.id === 'exchangeConfiguration' || (age >= 0 && age <= snapshotLifetime))) return f;
      return {
        ...f, state: 'delayed', status: 'in', table: undefined, coverage: 'Not current',
        detail: 'The latest configuration check is out of date.', action: f.source === 'snapshot'
          ? 'Verify the external snapshot schedule and refresh the service.' : 'Refresh the service before acting.',
      };
    }) };
  }
  if (!s.findings?.length) return s;
  const findings = s.findings.filter(({ evidence }) => enabled(tid, evidence.id)).map((result): InsightResult => {
    const { evidence } = result;
    if (!evidence.asOf && evidence.status === 'in' && !result.tables.length) return result;
    const age = now - Date.parse(evidence.asOf ?? '');
    const maxAge = ['I06', 'I14'].includes(evidence.id) ? 72 * 3600_000 : Math.max(90, 2 * cfg.COLLECT_MINUTES) * 60_000;
    if (freshSnapshot(s, now) && age >= 0 && age <= maxAge) {
      if (evidence.id !== 'I07') return result;
      return { ...result, evidence: {
        ...evidence,
        deviceContext: enabled(tid, 'I02') ? evidence.deviceContext : undefined,
        auditContext: enabled(tid, 'intuneAudit') ? evidence.auditContext : undefined,
      } };
    }
    return {
      evidence: { ...evidence, state: 'delayed', status: 'in', confidence: 'unknown',
        deviceContext: undefined, auditContext: undefined,
        detail: 'The latest observation is out of date.', action: 'Check the source refresh before acting.' },
      kpis: [], tables: [],
    };
  });
  return {
    ...s, findings,
    kpis: [...s.kpis, ...findings.flatMap((f) => f.kpis)],
    tables: [...s.tables, ...findings.flatMap((f) => f.tables)],
  };
}
