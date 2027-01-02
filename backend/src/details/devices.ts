import { z } from 'zod';
import { buildList, day, text, words, yesNo, type StoredItem, type StoredList } from './core';
import type { LiveKind } from './live';

export function nonCompliantDevices(rows: any[], total: number, notes: StoredList['notes']): StoredList {
  const items = rows.map((d, i): StoredItem => {
    const id = text(d.id);
    const user = [text(d.userDisplayName), text(d.userPrincipalName)].filter(Boolean);
    const os = text(d.operatingSystem) || 'Unknown';
    return {
      id: id || `row-${i}`, ...(id ? { live: id } : {}),
      title: text(d.deviceName) || 'Unnamed device',
      ...(user.length ? { subtitle: user[user.length - 1] } : {}),
      tags: ['all', 'platform'],
      cells: [os, day(d.lastSyncDateTime)],
      sections: [{
        title: 'Device', state: 'ready', fields: [
          { label: 'Platform', value: [os, text(d.osVersion)].filter(Boolean).join(' ') },
          { label: 'Compliance', value: words(d.complianceState) },
          { label: 'Last check-in', value: day(d.lastSyncDateTime) },
          { label: 'User', value: user.join(' · ') || 'No primary user' },
        ],
      }],
    };
  });
  items.sort((a, b) => a.cells[0].localeCompare(b.cells[0]) || a.title.localeCompare(b.title));
  // No card opens the platform list any more. It stays so that saved links keep working.
  return buildList('devices', items, ['all', 'platform'], { totals: { all: total, platform: total }, notes });
}

/** Devices whose grace period ends soon, in the given order. */
export function graceList(due: { device: any; expiry: number }[], notes: StoredList['notes']): StoredList {
  return buildList('grace-devices', due.map(({ device: d, expiry }): StoredItem => {
    const id = text(d.id);
    const user = [text(d.userDisplayName), text(d.userPrincipalName)].filter(Boolean);
    const os = text(d.operatingSystem) || 'Unknown';
    const ends = new Date(expiry).toISOString().slice(0, 16).replace('T', ' ');
    return {
      id, live: id,
      title: text(d.deviceName) || 'Unnamed device',
      ...(user.length ? { subtitle: user[user.length - 1] } : {}),
      tags: ['all'],
      cells: [os, ends],
      sections: [{
        title: 'Device', state: 'ready', fields: [
          { label: 'Grace ends (UTC)', value: ends },
          { label: 'Platform', value: [os, text(d.osVersion)].filter(Boolean).join(' ') },
          { label: 'Compliance', value: words(d.complianceState) },
          { label: 'Last check-in', value: day(d.lastSyncDateTime) },
          { label: 'User', value: user.join(' · ') || 'No primary user' },
        ],
      }],
    };
  }), ['all'], { notes });
}

export interface EnrollmentCluster {
  key: string; platform: string; category: string;
  /** User IDs. Names come from a separate read, which can fail. */
  users: string[]; names: Map<string, { displayName?: unknown; userPrincipalName?: unknown }>;
  usual: number; events: number; last: number; reasons: string[];
}

export function enrollmentList(clusters: EnrollmentCluster[]): StoredList {
  return buildList('enrollment-failures', clusters.map((c): StoredItem => {
    const values = c.users.flatMap((id) => {
      const u = c.names.get(id);
      const name = [text(u?.displayName), text(u?.userPrincipalName)].filter(Boolean).join(' · ');
      return name ? [name] : [];
    }).sort((a, b) => a.localeCompare(b));
    const count = c.users.length.toLocaleString('en-US');
    const unnamed = c.users.length - values.length;
    return {
      id: c.key, title: `${text(c.platform)} · ${words(c.category)}`, tags: ['all'],
      cells: [count, c.usual.toLocaleString('en-US')],
      sections: [{
        title: 'Last 24 hours', state: 'ready', fields: [
          { label: 'Platform', value: text(c.platform) },
          { label: 'Failure category', value: words(c.category) },
          { label: 'Affected users', value: count },
          { label: 'Failed attempts', value: c.events.toLocaleString('en-US') },
          { label: 'Usual users per day, 14-day median', value: c.usual.toLocaleString('en-US') },
          { label: 'Last failure (UTC)', value: new Date(c.last).toISOString().slice(0, 16).replace('T', ' ') },
        ],
      }, ...(c.reasons.length ? [{ title: 'Reported reasons', state: 'ready' as const, values: c.reasons.map((r) => text(r, 500)) }] : []), {
        title: 'Affected users', state: 'ready', values,
        ...(unnamed ? { note: `The names of ${unnamed} users could not be read. Check User.Read.All.` } : {}),
      }],
    };
  }), ['all']);
}

const device = z.object({
  complianceState: z.string().nullish(), lastSyncDateTime: z.string().nullish(), enrolledDateTime: z.string().nullish(),
  isEncrypted: z.boolean().nullish(), managedDeviceOwnerType: z.string().nullish(), manufacturer: z.string().nullish(), model: z.string().nullish(),
});

export const deviceKind: LiveKind = {
  id: z.string().uuid(),
  base: '/deviceManagement/managedDevices',
  gone: 'This device is no longer enrolled in Intune.',
  sections: [{
    title: 'Current state',
    permission: 'DeviceManagementManagedDevices.Read.All',
    path: '?$select=complianceState,lastSyncDateTime,enrolledDateTime,isEncrypted,managedDeviceOwnerType,manufacturer,model',
    read(body) {
      const d = device.parse(body);
      return {
        fields: [
          { label: 'Compliance now', value: words(d.complianceState) },
          { label: 'Last check-in', value: day(d.lastSyncDateTime) },
          { label: 'Enrolled', value: day(d.enrolledDateTime) },
          { label: 'Encrypted', value: yesNo(d.isEncrypted) },
          { label: 'Ownership', value: words(d.managedDeviceOwnerType) },
          { label: 'Model', value: [text(d.manufacturer), text(d.model)].filter(Boolean).join(' ') || 'Unknown' },
        ],
      };
    },
  }],
};