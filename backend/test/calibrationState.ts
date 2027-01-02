import { KPIS_IN_CALIBRATION } from '@hub/shared';

// Tests cover both states, so they must not depend on which warnings are enabled today.
const list = KPIS_IN_CALIBRATION as Set<string>;

export const CALIBRATED = [
  'License assignment failures', 'Workspaces without resilient ownership', 'Dormant workspaces with guests',
  'Enrollment failure clusters', 'Unassigned upcoming changes', 'SharePoint storage runway',
  'Mail delivery exceptions', 'Pending quarantine release requests', 'Persistent policy deployment errors',
  'Direct Routing failures', 'Degraded audio quality',
];

export const enableWarnings = () => list.clear();
export const calibrateAll = () => CALIBRATED.forEach((label) => list.add(label));
