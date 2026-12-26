import { z } from 'zod';
import { buildList, day, text, words, yesNo, type StoredItem, type StoredList } from './core';
import type { LiveKind } from './live';

// Serial number, IMEI, phone number and activation lock code are never requested.
export const DEVICE_FIELDS = 'id,deviceName,operatingSystem,osVersion,complianceState,lastSyncDateTime,userDisplayName,userPrincipalName';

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
  // The platform KPI counts platforms, so its list says how the devices add up to that number.
  const byOs = new Map<string, number>();
  for (const { cells: [os] } of items) byOs.set(os, (byOs.get(os) ?? 0) + 1);
  const platforms = [...byOs].sort((a, b) => b[1] - a[1]).map(([os, n]) => `${os} ${n.toLocaleString('en-US')}`);
  return buildList('devices', items, ['all', 'platform'], {
    totals: { all: total, platform: total },
    notes: [...notes, { tag: 'platform', text: `${byOs.size} ${byOs.size === 1 ? 'platform' : 'platforms'}: ${platforms.join(', ')}.` }],
  });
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