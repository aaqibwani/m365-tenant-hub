import { calibrate, KPI_ACTIONS, type Kpi } from '@hub/shared';
import type { StoredList } from '../../details';
import { opens } from '../../details/core';
import { policyDeploymentList } from '../../details/feeds';
import type { Graph } from '../../graph';
import { attempt, kpi, unread } from '../kit';
import { repeatedWarn, SIX_HOURS, storeSnapshot, type Snapshot } from './historyWarn';
import { intuneReportRows } from './intuneReport';

const LABEL = 'Persistent policy deployment errors';
const KIND = 'policy-deployment';

const countField = (row: Record<string, unknown>, name: string) => {
  const key = Object.keys(row).find((k) => k.toLowerCase() === name.toLowerCase());
  const v = key === undefined ? undefined : row[key];
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
};

function affectedDevices(row: Record<string, unknown>) {
  return countField(row, 'NumberOfErrorDevices') + countField(row, 'NumberOfConflictDevices');
}

function snapshotOf(rows: Record<string, unknown>[]): Snapshot {
  const devices = rows.reduce((sum, r) => sum + affectedDevices(r), 0);
  const population = rows.reduce((sum, r) => {
    const compliant = countField(r, 'NumberOfCompliantDevices');
    const nonCompliant = countField(r, 'NumberOfNonCompliantDevices');
    const err = countField(r, 'NumberOfErrorDevices');
    const conflict = countField(r, 'NumberOfConflictDevices');
    const inProgress = countField(r, 'NumberOfInProgressDevices');
    return sum + compliant + nonCompliant + err + conflict + inProgress;
  }, 0);
  return { policies: rows.length, devices, population: Math.max(population, devices) };
}

function warnNow(data: Snapshot) {
  const rate = data.population > 0 ? data.devices / data.population : 0;
  return data.devices >= 10 && rate >= 0.05;
}

export async function persistentPolicyErrors(g: Graph, tid: string, now: number): Promise<{ card: Kpi; list?: StoredList }> {
  const read = await attempt(async () => {
    const body = await g.post<unknown>('/deviceManagement/reports/getConfigurationPolicyNonComplianceSummaryReport', { skip: 0, top: 200 });
    const report = intuneReportRows(body);
    if (!report) throw new Error('Graph incomplete');
    return report.rows;
  });
  if (read.failed === 'denied') {
    return { card: unread(LABEL, read.failed, 'Needs DeviceManagementConfiguration.Read.All and an Intune license') };
  }
  if (read.failed) {
    return { card: kpi(LABEL, 'n/a', 'in', 'No data', 'Intune configuration reports are not available in this tenant. This KPI needs an active Intune subscription.') };
  }
  const rows = read.data.filter((r) => affectedDevices(r) > 0);
  const snap = snapshotOf(read.data);
  const stored = await attempt(() => storeSnapshot(tid, KIND, now, snap, SIX_HOURS));
  const wouldWarn = warnNow(snap) && (stored.data ? repeatedWarn(stored.data, now, SIX_HOURS, warnNow) : false);
  const hint = 'Devices in error or conflict on an assigned policy, compared across collections six hours apart. Settings Catalog and classic profiles share one report.';
  const card = kpi(LABEL, snap.devices, wouldWarn ? 'wn' : 'ok', wouldWarn ? 'Investigate' : snap.devices ? 'Review' : 'Healthy', hint);
  return {
    card: calibrate(opens(snap.devices ? { ...card, action: KPI_ACTIONS.policyDeployment } : card, 'policy-deployment-errors')),
    list: rows.length ? policyDeploymentList(rows) : undefined,
  };
}