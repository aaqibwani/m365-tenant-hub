import type { ServiceKey, ServiceSnapshot } from '@hub/shared';
import { cfg } from '../config';
import { graphFor } from '../graph';
import type { StoredList } from '../details';
import { collectPosture, collectionGraph } from '../posture/run';
import { safeError } from '../safeError';
import type { Collector } from './kit';
import { purview } from './purview';
import { teams } from './teams';
import { defender, entra, health, intune, licensing } from './tenant';
import { exchange, onedrive, sharepoint } from './usage';

// A service without an entry here is reported as notImplemented, which the UI shows as "Planned".
export const collectors: Partial<Record<ServiceKey, Collector>> = {
  exchange, sharepoint, onedrive, teams, entra, defender, intune, purview, licensing, health,
};

// Runs one collector and never throws. Failures are logged without their free text and shown to users in short form.
// Lists are returned apart from the snapshot, which is kept for months and sent with every overview.
export async function collect(tid: string, service: ServiceKey): Promise<{ snapshot: ServiceSnapshot; lists: StoredList[] }> {
  const snap: ServiceSnapshot = { service, collectedAt: new Date().toISOString(), kpis: [], tables: [] };
  let lists: StoredList[] = [];
  const run = collectors[service];
  if (!run) return { snapshot: { ...snap, notImplemented: true }, lists };
  const diagnostic = process.env.GRAPH_TRACE === 'true' && ['entra', 'intune', 'purview'].includes(service);
  const graph = collectionGraph(graphFor(tid, diagnostic ? (t) => console.info(`[graph-collector] ${service}`, t) : undefined));
  try {
    const { lists: collected = [], ...result } = await run(graph, tid);
    Object.assign(snap, result);
    // Without the secret a list cannot be opened, so its personal data is not stored.
    if (cfg.DETAIL_REF_SECRET) lists = collected;
  } catch (e) {
    console.error(`collector ${service} failed for ${tid}:`, safeError(e));
    const status = /Graph (\d{3})/.exec((e as Error).message)?.[1];
    snap.error = status ? `Microsoft Graph returned ${status}` : 'Collection failed';
  }
  const posture = await collectPosture(graph, tid, service);
  if (posture.length) snap.posture = posture;
  return { snapshot: snap, lists };
}
