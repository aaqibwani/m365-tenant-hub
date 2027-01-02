import type { InsightEvidence, InsightResult, Kpi, PostureFinding, ServiceSnapshot } from '@hub/shared';
import { na } from '../collectors/kit';
import { cfg } from '../config';

type Id = InsightEvidence['id'];
const titles: Record<Id, string> = {
  I02: 'Interactive sign-in clusters',
  I06: 'SharePoint storage growth',
  I07: 'Device compliance trend',
  I14: 'Mailbox capacity forecast',
  I26: 'Group-connected site ownership',
};

/** KPI cards that each insight owns, main card first. They stay on the page when there is no result. */
export const INSIGHT_KPIS = {
  I02: ['Sign-in failure clusters, last hour', 'Apps with enough sign-ins to detect clusters'],
  I06: ['Sites reaching allocation within 30 days', 'Storage added, 14 days'],
  I07: ['OS versions with compliance drops', 'Non-compliant devices with Conditional Access failures'],
  I14: ['Mailboxes approaching enforced limits'],
  I26: ['Group sites without an owner'],
} as const satisfies Record<Id, readonly string[]>;

const STATE_TEXT: Record<InsightEvidence['state'], string> = {
  ready: 'No data', warming: 'Building history', incomplete: 'Incomplete', delayed: 'Delayed', unavailable: 'Unavailable',
};

/** A missing card could look like "no problem", so say why there is no number instead. */
function withCards(result: InsightResult): InsightResult {
  const { id, state, detail } = result.evidence;
  const kpis = INSIGHT_KPIS[id].map((label) => result.kpis.find((k) => k.label === label) ?? na(label, detail));
  return {
    ...result,
    kpis: kpis.map((k) => (k.value === 'n/a' && k.statusText === 'No data' ? { ...k, statusText: STATE_TEXT[state] } : k)),
  };
}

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
export async function measure(_tid: string, id: Id, run: () => Promise<InsightResult>): Promise<InsightResult[]> {
  try {
    return [await run()];
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    const denied = /^Graph 40[13]/.test(message);
    return [unavailable(id, denied ? 'Verify application consent and licensing.' : 'Check collection and retry.',
      /pagination|continuation|Incomplete Graph|Graph 429|Graph 50[234]|Graph retry deferred/.test(message))];
  }
}

function recent(s: ServiceSnapshot, now: number) {
  const age = now - Date.parse(s.collectedAt);
  return age >= 0 && age <= 2 * cfg.COLLECT_MINUTES * 60_000;
}

export function freshSnapshot(s: ServiceSnapshot, now: number): boolean {
  return !s.error && !s.notImplemented && recent(s, now);
}

// These pages show no Details section; their rows stay available on findings[].tables.
const FINDING_TABLES_NOT_MERGED = new Set<ServiceSnapshot['service']>(['entra', 'intune', 'exchange', 'sharepoint', 'onedrive']);

export const OUT_OF_DATE = 'The last collection is out of date. Refresh the service before acting.';

/** An old count or setting must not look current, and its stored list may be gone. */
export const outOfDate = ({ label, overview }: Kpi): Kpi => ({
  label, value: 'n/a', status: 'in', statusText: 'Out of date',
  hint: OUT_OF_DATE, ...(overview ? { overview } : {}),
});

/** A check that was current once. Its result and details are withheld until the next collection. */
export const delayedFinding = (f: PostureFinding): PostureFinding => ({
  ...f, state: 'delayed', status: 'in', table: undefined, coverage: 'Not current',
  detail: 'The latest configuration check is out of date.', action: 'Refresh the service before acting.',
});

// Re-evaluate age at read time, including when the scheduler is offline.
export function present(s: ServiceSnapshot, _tid: string, now = Date.now()): ServiceSnapshot {
  if (s.posture?.length) {
    // These reads run independently even if the base workload collector failed.
    const current = recent(s, now);
    s = { ...s, posture: s.posture.map(f => current ? f : delayedFinding(f)) };
  }
  if (!recent(s, now)) s = { ...s, outOfDate: true, kpis: s.kpis.map(outOfDate) };
  if (!s.findings?.length) return s;
  const findings = s.findings.map((result): InsightResult => {
    const { evidence } = result;
    if (!evidence.asOf && evidence.status === 'in' && !result.tables.length) return withCards(result);
    const age = now - Date.parse(evidence.asOf ?? '');
    const maxAge = ['I06', 'I14'].includes(evidence.id) ? 7 * 24 * 3600_000 : Math.max(90, 2 * cfg.COLLECT_MINUTES) * 60_000;
    if (freshSnapshot(s, now) && age >= 0 && age <= maxAge) {
      return withCards(result);
    }
    return withCards({
      evidence: { ...evidence, state: 'delayed', status: 'in', confidence: 'unknown',
        deviceContext: undefined, auditContext: undefined,
        detail: 'The latest observation is out of date.', action: 'Check the source refresh before acting.' },
      kpis: [], tables: [], charts: [],
    });
  });
  const findingCharts = findings.flatMap((f) => f.charts ?? []);
  const serviceCharts = s.charts ?? [];
  const mergedCharts =
    s.service === 'sharepoint'
      ? [...serviceCharts, ...findingCharts]
      : [...findingCharts, ...serviceCharts];
  return {
    ...s, findings,
    kpis: [...s.kpis, ...findings.flatMap((f) => f.kpis)],
    tables: FINDING_TABLES_NOT_MERGED.has(s.service) ? s.tables : [...s.tables, ...findings.flatMap((f) => f.tables)],
    ...(mergedCharts.length ? { charts: mergedCharts } : {}),
  };
}
