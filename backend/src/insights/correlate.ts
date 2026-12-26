import type { CorrelatedInsight, ServiceKey, ServiceSnapshot } from '@hub/shared';
import { freshSnapshot } from './evidence';

function kpiValue(snap: ServiceSnapshot | undefined, label: string): number | undefined {
  const raw = snap?.kpis.find((k) => k.label === label)?.value;
  if (!raw?.trim()) return;
  const n = Number(raw.replace(/,/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

/** Cross-service patterns that help desk and L2 triage before users flood the queue. */
export function correlateInsights(snapshots: ServiceSnapshot[]): CorrelatedInsight[] {
  const now = Date.now();
  const map = new Map(snapshots.filter((s) => !s.pending && freshSnapshot(s, now)).map((s) => [s.service, s]));
  const out: CorrelatedInsight[] = [];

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
      path: '/entra',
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
      path: '/purview',
    });
  }

  return out;
}