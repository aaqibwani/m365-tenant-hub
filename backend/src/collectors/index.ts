import type { ServiceKey, ServiceSnapshot } from '@hub/shared';
import { graphFor } from '../graph';
import { collectPosture, collectionGraph } from '../posture/run';
import type { Collector } from './kit';
import { purview } from './purview';
import { teams } from './teams';
import { defender, entra, health, intune, licensing } from './tenant';
import { exchange, onedrive, sharepoint } from './usage';

// A service without an entry here is reported as notImplemented, which the UI shows as "Planned".
export const collectors: Partial<Record<ServiceKey, Collector>> = {
  exchange, sharepoint, onedrive, teams, entra, defender, intune, purview, licensing, health,
};

// Runs one collector and never throws. Failures are logged in full and shown to users in short form.
export async function collect(tid: string, service: ServiceKey): Promise<ServiceSnapshot> {
  const snap: ServiceSnapshot = { service, collectedAt: new Date().toISOString(), kpis: [], tables: [] };
  const run = collectors[service];
  if (!run) return { ...snap, notImplemented: true };
  const diagnostic = process.env.GRAPH_TRACE === 'true' && ['entra', 'intune', 'purview'].includes(service);
  const graph = collectionGraph(graphFor(tid, diagnostic ? (t) => console.info(`[graph-collector] ${service}`, t) : undefined));
  try {
    Object.assign(snap, await run(graph, tid));
  } catch (e) {
    console.error(`collector ${service} failed for ${tid}:`, e);
    const status = /Graph (\d{3})/.exec((e as Error).message)?.[1];
    snap.error = status ? `Microsoft Graph returned ${status}` : 'Collection failed';
  }
  const posture = await collectPosture(graph, tid, service);
  if (posture.length) snap.posture = posture;
  return snap;
}
