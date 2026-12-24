import type { ServiceSnapshot } from '@hub/shared';
import { worst } from '../components';

export function serviceStatus(snapshot: ServiceSnapshot) {
  const status = worst([...snapshot.kpis, ...(snapshot.posture ?? [])]);
  return status === 'ok' && snapshot.posture?.some((row) => row.state !== 'ready') ? 'in' : status;
}
