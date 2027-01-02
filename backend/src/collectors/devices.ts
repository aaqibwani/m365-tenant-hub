import { DETAIL_MAX_ITEMS, type Status } from '@hub/shared';
import type { Graph } from '../graph';
import { safe } from './kit';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * The single managed device read for cards, lists, insights and checks. Serial number, IMEI,
 * phone number and activation lock code are never requested.
 */
export const deviceInventoryPath = '/deviceManagement/managedDevices?$select='
  + 'id,deviceName,operatingSystem,osVersion,complianceState,lastSyncDateTime,azureADDeviceId,userDisplayName,userPrincipalName,complianceGracePeriodExpirationDateTime';

export interface ManagedDevice {
  id?: string;
  deviceName?: string;
  operatingSystem?: string;
  osVersion?: string;
  complianceState?: string;
  lastSyncDateTime?: string;
  azureADDeviceId?: string;
  userDisplayName?: string;
  userPrincipalName?: string;
  complianceGracePeriodExpirationDateTime?: string;
}

/**
 * The device population of the compliance card, its list, the Conditional Access match and the
 * device check: each managed device once, with a known compliance result, whenever it last synced.
 * Grace period, conflict and error are reported separately. Only the trend and OS charts use a
 * smaller group (synced in the last 24 hours), and they say so.
 */
export function compliancePopulation<T extends ManagedDevice>(devices: T[]) {
  const seen = new Set<string>();
  const compliant: T[] = [];
  const noncompliant: T[] = [];
  for (const device of devices) {
    const id = typeof device?.id === 'string' ? device.id.trim().toLowerCase() : '';
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    const state = String(device?.complianceState ?? '').toLowerCase();
    if (state === 'compliant') compliant.push(device);
    else if (state === 'noncompliant') noncompliant.push(device);
  }
  return { compliant, noncompliant, known: compliant.length + noncompliant.length };
}

export const GRACE = { window: 48 * HOUR, urgent: 12 * HOUR, syncedWithin: 7 * DAY, devices: 5 } as const;

export interface GraceDevices {
  /** Recently synced, not retired, and the grace period ends within 48 hours or has ended. Soonest first. */
  due: { device: ManagedDevice; expiry: number }[];
  /** Devices that synced within 7 days and have a known compliance state, whatever it is. */
  recent: number;
  /** In a grace period, but left out because of their last sync or a retire or wipe. */
  stale: number;
  retired: number;
  /** In a grace period, but the sync time, end time or retirement could not be read. */
  unknown: number;
}

// The v1.0 device has no management state. Its recorded remote actions are the only sign of a
// retire or wipe. Intune uses the second name of each pair in some responses.
const RETIRE_ACTIONS = new Set(['retire', 'removecompanydata', 'wipe', 'factoryreset', 'delete']);
const ENDED_ACTIONS = new Set(['failed', 'canceled', 'notsupported', 'none']);
const DEVICE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * A device that synced after a completed action is still managed: a Windows wipe can keep the
 * enrollment. Null means that the time of a completed action could not be read.
 */
function isRetired(actions: unknown, lastSync: number): boolean | null {
  let retired: boolean | null = false;
  for (const a of Array.isArray(actions) ? actions : []) {
    const state = String(a?.actionState ?? '').toLowerCase();
    if (!RETIRE_ACTIONS.has(String(a?.actionName ?? '').toLowerCase()) || ENDED_ACTIONS.has(state)) continue;
    if (state !== 'done') return true;
    const completed = Date.parse(String(a?.lastUpdatedDateTime ?? ''));
    if (!Number.isFinite(completed) || completed < 0) retired = null;
    else if (lastSync <= completed) return true;
  }
  return retired;
}

/**
 * Remote actions are read only for the devices that would count, and never kept: a passcode reset
 * or remote lock can carry a PIN. Null means that the state is unknown.
 */
async function retiredStates(g: Graph, devices: { id: string; sync: number }[]): Promise<(boolean | null)[]> {
  const pages = await safe(() => g.batch<{ deviceActionResults?: unknown }>(
    devices.map(({ id }) => `/deviceManagement/managedDevices/${encodeURIComponent(id)}?$select=id,deviceActionResults`)));
  return devices.map(({ sync }, i) => {
    const page = pages?.[i];
    if (page?.status === 404) return true; // Removed from Intune since the inventory was read.
    return page?.status === 200 && page.body ? isRetired(page.body.deviceActionResults, sync) : null;
  });
}

export async function graceDevices(g: Graph, devices: ManagedDevice[], now: number): Promise<GraceDevices> {
  const out: GraceDevices = { due: [], recent: 0, stale: 0, retired: 0, unknown: 0 };
  const seen = new Set<string>();
  const candidates: (GraceDevices['due'][number] & { id: string; sync: number })[] = [];
  for (const device of devices) {
    const id = String(device?.id ?? '').trim().toLowerCase();
    if (id && seen.has(id)) continue;
    seen.add(id);
    const state = String(device?.complianceState ?? '').toLowerCase();
    const sync = Date.parse(String(device?.lastSyncDateTime ?? ''));
    const synced = Number.isFinite(sync) && sync <= now + HOUR;
    const recent = synced && now - sync <= GRACE.syncedWithin;
    if (recent && state && state !== 'unknown') out.recent++;
    if (state !== 'ingraceperiod') continue;
    if (synced && !recent) { out.stale++; continue; }
    const expiry = Date.parse(String(device.complianceGracePeriodExpirationDateTime ?? ''));
    // Year 1 is how Intune writes a missing date.
    if (!synced || !Number.isFinite(expiry) || expiry < 0) { out.unknown++; continue; }
    // Intune can report the grace state after the period has ended. No other card has these devices.
    if (expiry > now + GRACE.window) continue;
    if (!DEVICE_ID.test(id)) { out.unknown++; continue; }
    candidates.push({ id, device, expiry, sync });
  }
  candidates.sort((a, b) => a.expiry - b.expiry);
  const checked = candidates.slice(0, DETAIL_MAX_ITEMS);
  out.unknown += candidates.length - checked.length;
  const retired = checked.length ? await retiredStates(g, checked) : [];
  checked.forEach(({ device, expiry }, i) => {
    if (retired[i] === null) out.unknown++;
    else if (retired[i]) out.retired++;
    else out.due.push({ device, expiry });
  });
  return out;
}

/** Critical when expired or due within 7 days, warning within 30. Used by the KPI and the check. */
export function certificateStatus(expiry: number, now: number): Status {
  if (expiry <= now + 7 * DAY) return 'cr';
  return expiry <= now + 30 * DAY ? 'wn' : 'ok';
}
