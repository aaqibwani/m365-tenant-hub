import type { Kpi } from './index';

/** KPIs whose warning needs a review of false positives with the service owner first. */
type CalibratedKpi =
  | 'License assignment failures'
  | 'Workspaces without resilient ownership'
  | 'Dormant workspaces with guests'
  | 'Enrollment failure clusters'
  | 'Unassigned upcoming changes'
  | 'SharePoint storage runway'
  | 'Mail delivery exceptions'
  | 'Pending quarantine release requests'
  | 'Persistent policy deployment errors'
  | 'Direct Routing failures'
  | 'Degraded audio quality';

/**
 * KPIs in calibration: they show their value and list, but do not warn. To enable a warning, finish the
 * review in docs/graph-insights.md#calibration and remove the line. Time alone never enables it. While a
 * KPI is listed, the older card that it replaces keeps its own warning.
 */
export const KPIS_IN_CALIBRATION: ReadonlySet<CalibratedKpi> = new Set<CalibratedKpi>([
  'License assignment failures',
  'Workspaces without resilient ownership',
  'Dormant workspaces with guests',
  'Enrollment failure clusters',
  'Unassigned upcoming changes',
  'SharePoint storage runway',
  'Mail delivery exceptions',
  'Pending quarantine release requests',
  'Persistent policy deployment errors',
  'Direct Routing failures',
  'Degraded audio quality',
]);

export const inCalibration = (label: string): boolean => (KPIS_IN_CALIBRATION as ReadonlySet<string>).has(label);

/** What the card would say after calibration. Undefined when it would not warn. */
export const calibrationNote = (kpi: Kpi | undefined): string | undefined => kpi?.calibrating
  && `Calibrating: this does not warn yet. It would be ${kpi.calibrating.status === 'cr' ? 'critical' : 'a warning'} (${kpi.calibrating.statusText}).`;

/** Holds back the warning of a KPI in calibration. An n/a card keeps its reason on the chip. */
export function calibrate(kpi: Kpi): Kpi {
  const { status, statusText } = kpi;
  if ((status !== 'wn' && status !== 'cr') || !inCalibration(kpi.label)) return kpi;
  const held: Kpi = { ...kpi, status: 'in', statusText: kpi.value === 'n/a' ? statusText : 'Calibrating', calibrating: { status, statusText } };
  return { ...held, hint: `${kpi.hint}\n${calibrationNote(held)}` };
}
