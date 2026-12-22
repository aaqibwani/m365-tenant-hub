import type { CorrelatedInsight, ServiceKey, ServiceSnapshot } from '@hub/shared';
import { freshSnapshot } from './evidence';

function kpiValue(snap: ServiceSnapshot | undefined, label: string): number | undefined {
  const raw = snap?.kpis.find((k) => k.label === label)?.value;
  if (!raw?.trim()) return;
  const n = Number(raw.replace(/,/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

function hasHealthService(snapshots: Map<ServiceKey, ServiceSnapshot>, needle: string) {
  const health = snapshots.get('health');
  if (!health) return false;
  return health.tables.some((t) =>
    t.title === 'Active issues' && t.rows.some((r) => String(r[0]).toLowerCase().includes(needle)),
  );
}

/** Cross-service patterns that help desk and L2 triage before users flood the queue. */
export function correlateInsights(snapshots: ServiceSnapshot[]): CorrelatedInsight[] {
  const now = Date.now();
  const map = new Map(snapshots.filter((s) => !s.pending && freshSnapshot(s, now)).map((s) => [s.service, s]));
  const out: CorrelatedInsight[] = [];

  const failedMail = kpiValue(map.get('exchange'), 'Failed messages, 24h');
  if (hasHealthService(map, 'exchange') && failedMail !== undefined && failedMail > 10) {
    out.push({
      id: 'health-exchange-mail',
      severity: 'cr',
      title: 'Exchange incident with elevated failed mail',
      detail: `Microsoft reports an active Exchange issue and this tenant has ${failedMail} failed messages in 24h. Compare the incident scope and timing with the failures.`,
      services: ['health', 'exchange'],
    });
  }

  const forwards = kpiValue(map.get('exchange'), 'External auto-forwarding');
  const noDmarc = kpiValue(map.get('exchange'), 'Domains without DMARC enforcement');
  if (forwards !== undefined && forwards > 0 && noDmarc !== undefined && noDmarc > 0) {
    out.push({
      id: 'bec-dmarc-forward',
      severity: 'cr',
      title: 'External forwarding with weak DMARC',
      detail: `${forwards} external forwarders and ${noDmarc} domains without enforced DMARC—prioritize BEC review.`,
      services: ['exchange'],
    });
  }

  const riskyUsers = kpiValue(map.get('entra'), 'High-risk users');
  const cluster = map.get('entra')?.findings?.find(({ evidence: e }) =>
    e.id === 'I02' && e.state === 'ready' && e.status === 'wn' && e.asOf &&
    Date.parse(e.asOf) <= now && now - Date.parse(e.asOf) <= 90 * 60_000);
  if (riskyUsers !== undefined && riskyUsers > 0 && cluster) {
    out.push({
      id: 'entra-risk-signins',
      severity: 'wn',
      title: 'Identity risk with sign-in failure spike',
      detail: `${riskyUsers} high-risk users and a sustained interactive failure cluster. Check Entra logs before linking the two.`,
      services: ['entra'],
    });
  }

  const staleDlp = kpiValue(map.get('purview'), 'DLP alerts open over 3 days');
  if (staleDlp !== undefined && staleDlp > 5) {
    out.push({
      id: 'purview-dlp-backlog',
      severity: 'wn',
      title: 'DLP alert backlog',
      detail: `${staleDlp} DLP alerts open more than 3 days—users may be blocked repeatedly until triaged.`,
      services: ['purview'],
    });
  }

  return out;
}