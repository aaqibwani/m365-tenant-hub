import { z } from 'zod';
import { certificateStatus, compliancePopulation, deviceInventoryPath, type ManagedDevice } from '../collectors/devices';
import type { PostureCheck } from './types';

const day = 86_400_000;
const apps = 'DeviceManagementApps.Read.All';
const config = 'DeviceManagementConfiguration.Read.All';
const serviceConfig = 'DeviceManagementServiceConfig.Read.All';
const timestamp = z.string().datetime({ offset: true }).refine(s => Number.isFinite(Date.parse(s))).nullable()
  .transform(s => s === null || s.startsWith('0001-') ? null : Date.parse(s));
const days = z.number().int().nonnegative();
const graphType = z.string().regex(/^#?microsoft\.graph\.\w+$/).transform(s => s.split('.')[2]);

const inventory: PostureCheck = {
  id: 'deviceHealth', service: 'intune', title: 'Device compliance and check-ins',
  refs: ['MT.1267', 'MP.NIS2.1048'], permissions: ['DeviceManagementManagedDevices.Read.All'],
  async run(g, now) {
    const device = z.object({
      complianceState: z.enum(['compliant', 'noncompliant', 'conflict', 'error', 'inGracePeriod',
        'unknown', 'configManager', 'unknownFutureValue']).nullable(),
      lastSyncDateTime: timestamp,
    });
    const inventory = await g.list<ManagedDevice>(deviceInventoryPath);
    let errors = 0, grace = 0, stale = 0, uncertain = 0;
    for (const row of inventory) {
      const { complianceState: state, lastSyncDateTime: sync } = device.parse(row);
      if (state === 'conflict' || state === 'error') errors++;
      else if (state === 'inGracePeriod') grace++;
      if (sync === null || sync > now) uncertain++;
      else if (now - sync > 30 * day) stale++;
    }
    // The same devices as the Non-compliant devices card. Other states are reported on their own.
    const { noncompliant: { length: issues }, known } = compliancePopulation(inventory);
    const excluded = inventory.length - known;
    const failing = errors * 100 > inventory.length * 5;
    return {
      status: issues * 100 > known * 5 || stale || failing ? 'wn' : !known || excluded || uncertain ? 'in' : 'ok',
      ...(stale || failing ? { beyondKpi: true as const } : {}),
      detail: (known ? `${issues}/${known} devices with a known state are non-compliant (${(issues * 100 / known).toFixed(2)}%; alert above 5%).`
        : 'No devices with a known compliance state.') + ` ${errors} in conflict or error and ${grace} in a grace period. ${stale} last synced over 30 days ago; ${uncertain} missing or future check-ins.`,
      coverage: `${inventory.length} managed devices; ${excluded} without a compliant or non-compliant result. Conflict or error also alerts above 5% of devices.`,
      action: 'Review affected states in Intune, sync inactive devices and confirm ownership before retiring them.',
    };
  },
};

const apns: PostureCheck = {
  id: 'applePushCertificate', service: 'intune', title: 'Apple push certificate expiry',
  refs: ['MT.1092'], permissions: [serviceConfig],
  async run(g, now) {
    const { expirationDateTime: expiry } = z.object({ expirationDateTime: timestamp }).parse(
      await g.get('/deviceManagement/applePushNotificationCertificate?$select=expirationDateTime'));
    return {
      status: expiry === null ? 'in' : certificateStatus(expiry, now),
      detail: expiry === null ? 'No APNs expiry reported.' : `APNs certificate ${expiry <= now ? 'expired' : 'expires'} on ${new Date(expiry).toISOString().slice(0, 10)} UTC.`,
      coverage: 'Intune APNs certificate. Warning within 30 days of expiry, critical within 7.',
      action: 'If managing Apple devices, renew the existing certificate with the original Apple account.',
    };
  },
};

const vpp: PostureCheck = {
  id: 'appleVppTokens', service: 'intune', title: 'Apple volume purchase token readiness',
  refs: ['MT.1094'], permissions: [apps],
  async run(g, now) {
    const tokens = z.array(z.object({
      expirationDateTime: timestamp, lastSyncDateTime: timestamp,
      state: z.enum(['unknown', 'valid', 'expired', 'invalid', 'assignedToExternalMDM']).nullable(),
      lastSyncStatus: z.enum(['none', 'inProgress', 'completed', 'failed']).nullable(),
    })).parse(await g.list('/deviceAppManagement/vppTokens?$select=expirationDateTime,state,lastSyncDateTime,lastSyncStatus'));
    let invalid = 0, soon = 0, syncIssues = 0, uncertain = 0;
    for (const { expirationDateTime: expiry, state, lastSyncDateTime: sync, lastSyncStatus } of tokens) {
      if ((expiry !== null && expiry <= now) || (state && ['expired', 'invalid', 'assignedToExternalMDM'].includes(state))) invalid++;
      else if (expiry !== null && expiry <= now + 30 * day) soon++;
      if (lastSyncStatus === 'failed' || (sync !== null && now - sync > 2 * day)) syncIssues++;
      if (!state || state === 'unknown' || expiry === null || sync === null || sync > now || lastSyncStatus !== 'completed') uncertain++;
    }
    return {
      status: invalid ? 'cr' : soon || syncIssues ? 'wn' : uncertain || !tokens.length ? 'in' : 'ok',
      detail: `${tokens.length} VPP tokens: ${invalid} expired or invalid, ${soon} due within 30 days, ${syncIssues} failed or stale syncs.`,
      coverage: `Token metadata only; 48-hour sync window. ${uncertain} without confirmed validity or completed sync.`,
      action: 'If using Apps and Books, renew affected tokens, verify the MDM assignment and retry synchronization.',
    };
  },
};

const threat: PostureCheck = {
  id: 'mobileThreatConnectors', service: 'intune', title: 'Mobile threat defense connectors',
  refs: ['MT.1098'], permissions: [serviceConfig],
  async run(g, now) {
    const connectors = z.array(z.object({
      partnerState: z.enum(['unavailable', 'available', 'enabled', 'unresponsive', 'notSetUp', 'error', 'unknownFutureValue']).nullable(),
      lastHeartbeatDateTime: timestamp,
    })).parse(await g.list('/deviceManagement/mobileThreatDefenseConnectors?$select=partnerState,lastHeartbeatDateTime'));
    const unknown = connectors.filter(c => c.partnerState === null || c.partnerState === 'unknownFutureValue').length;
    const inactive = connectors.filter(c => c.partnerState !== 'enabled').length - unknown;
    const missed = connectors.filter(({ lastHeartbeatDateTime: t }) => t === null || t > now || now - t > 2 * day).length;
    return {
      status: inactive || missed ? 'wn' : unknown || !connectors.length ? 'in' : 'ok',
      detail: `${connectors.length} connectors: ${inactive} not enabled, ${unknown} unknown; ${missed} without a valid heartbeat in 48 hours.`,
      coverage: 'Intune connector states and heartbeats, not device onboarding.',
      action: 'Verify required platform connections and partner connectivity. Review unused connectors before removal.',
    };
  },
};

// Count each setting on the same policy; never combine partial settings across groups.
type Policy = { platform: string; assigned: boolean; controls: Record<string, boolean> };
function gaps(policies: Policy[], scope: string): Awaited<ReturnType<PostureCheck['run']>> {
  const rows: string[][] = [];
  const assigned = policies.filter(p => p.assigned);
  for (const platform of new Set(policies.map(p => p.platform))) {
    const group = assigned.filter(p => p.platform === platform);
    if (!group.length) rows.push([platform, 'No inclusion assignment', '—']);
    else for (const key of Object.keys(group[0].controls)) {
      const missing = group.filter(p => !p.controls[key]).length;
      if (missing) rows.push([platform, key, `${missing}/${group.length}`]);
    }
  }
  return {
    status: !policies.length ? 'in' : rows.length ? 'wn' : 'ok',
    detail: policies.length ? `${assigned.length}/${policies.length} supported policies assigned; ${rows.length} setting or assignment gaps.`
      : 'No supported policies returned. Confirm whether these platforms are in use.',
    coverage: `${scope}. Returned policy types only; assignments do not prove effective coverage.`,
    action: 'Verify policy settings, inclusion groups, exclusions and effective device or app coverage.',
    ...(rows.length ? { table: { title: `Policy gaps (${rows.length})`, columns: ['Platform', 'Review', 'Affected / assigned'], rows: rows.slice(0, 8) } } : {}),
  };
}

const target = graphType.pipe(z.enum(['groupAssignmentTarget', 'allLicensedUsersAssignmentTarget',
  'allDevicesAssignmentTarget', 'exclusionGroupAssignmentTarget']));
const assignment = z.object({
  assignments: z.array(z.object({ target: z.object({ '@odata.type': target }) })),
  'assignments@odata.nextLink': z.null().optional(),
}).transform(p => p.assignments.some(a => a.target['@odata.type'] !== 'exclusionGroupAssignmentTarget'));
const version = z.string().trim().nullable().transform(s => !!s && /^\d+(?:\.\d+)*$/.test(s) && /[1-9]/.test(s));
const required = z.boolean().nullable();
const minimum = days.nullable().transform(n => n !== null && n >= 6);
const lock = days.nullable().transform(n => n !== null && n > 0 && n <= 15);

const compliance: PostureCheck = {
  id: 'deviceCompliancePolicies', service: 'intune', title: 'Device compliance policy gaps',
  refs: [1214, 1228, 1229, 1230, 1232, 1233, 1234, 1235, 1236].map(n => `MT.${n}`), permissions: [config],
  async run(g, now) {
    const policies: Policy[] = [];
    for (const row of await g.list('/deviceManagement/deviceCompliancePolicies?$expand=assignments')) {
      const type = graphType.parse(row?.['@odata.type']);
      if (type === 'macOSCompliancePolicy') {
        policies.push({ platform: 'macOS', assigned: assignment.parse(row), controls: {
          'Require System Integrity Protection': required.parse(row.systemIntegrityProtectionEnabled) === true,
        } });
      } else if (type === 'iosCompliancePolicy') {
        const p = z.object({ securityBlockJailbrokenDevices: required, passcodeRequired: required,
          passcodeBlockSimple: required, passcodeMinimumLength: minimum, passcodeMinutesOfInactivityBeforeLock: lock,
          osMinimumVersion: version }).parse(row);
        policies.push({ platform: 'iOS', assigned: assignment.parse(row), controls: {
          'Block jailbreak': !!p.securityBlockJailbrokenDevices,
          'Non-simple passcode ≥6, lock ≤15 min': !!p.passcodeRequired && !!p.passcodeBlockSimple && p.passcodeMinimumLength && p.passcodeMinutesOfInactivityBeforeLock,
          'Set minimum OS': p.osMinimumVersion,
        } });
      } else if (type === 'androidCompliancePolicy' || type === 'androidWorkProfileCompliancePolicy') {
        const p = z.object({ securityBlockJailbrokenDevices: required, passwordRequired: required,
          passwordMinimumLength: minimum, passwordMinutesOfInactivityBeforeLock: lock,
          minAndroidSecurityPatchLevel: z.string().date().or(z.literal('')).nullable(),
          deviceThreatProtectionEnabled: required, securityDisableUsbDebugging: required }).parse(row);
        const patch = p.minAndroidSecurityPatchLevel ? Date.parse(p.minAndroidSecurityPatchLevel) : null;
        policies.push({ platform: type === 'androidCompliancePolicy' ? 'Android admin' : 'Android work profile',
          assigned: assignment.parse(row), controls: {
            'Block root': !!p.securityBlockJailbrokenDevices,
            'Password ≥6, lock ≤15 min': !!p.passwordRequired && p.passwordMinimumLength && p.passwordMinutesOfInactivityBeforeLock,
            'Require patch ≤365 days old': patch !== null && patch <= now && patch >= Math.floor(now / day) * day - 365 * day,
            'Require threat protection': !!p.deviceThreatProtectionEnabled,
            'Disable USB debugging': !!p.securityDisableUsbDebugging,
          } });
      }
    }
    return gaps(policies, 'macOS, iOS and Android admin/work profile');
  },
};

// Graph durations have day/time components, not calendar months or years.
const duration = z.string().max(64).transform(s => {
  const match = /^P(?=\d|T\d)(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s);
  if (!match) return NaN;
  const [, d, h, m, sec] = match;
  return Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(sec ?? 0);
}).pipe(z.number().finite()).nullable().transform(s => s ?? 0);

function appProtection(platform: 'iOS' | 'Android', refs: number[]): PostureCheck {
  const ios = platform === 'iOS';
  const id = ios ? 'iosManagedAppProtections' : 'androidManagedAppProtections';
  const fields = z.object({
    isAssigned: z.boolean(), pinRequired: required, simplePinBlocked: required, minimumPinLength: minimum,
    maximumPinRetries: days.nullable(), disableAppPinIfDevicePinIsSet: required,
    allowedOutboundDataTransferDestinations: z.enum(['managedApps', 'none', 'allApps']).nullable(),
    allowedOutboundClipboardSharingLevel: z.enum(['managedApps', 'managedAppsWithPasteIn', 'blocked', 'allApps']).nullable(),
    saveAsBlocked: required, dataBackupBlocked: required, minimumRequiredOsVersion: version, minimumRequiredAppVersion: version,
    periodOfflineBeforeAccessCheck: duration, periodOfflineBeforeWipeIsEnforced: duration,
  });
  const encryption = ios
    ? z.object({ appDataEncryptionType: z.enum(['useDeviceSettings', 'whenDeviceLocked', 'whenDeviceLockedExceptOpenFiles', 'afterDeviceRestart']).nullable() })
    : z.object({ encryptAppData: required, disableAppEncryptionIfDeviceEncryptionIsEnabled: required });
  const select = [...Object.keys(fields.shape), ...Object.keys(encryption.shape)].join(',');
  return {
    id, service: 'intune', title: `${platform} app protection gaps`, refs: refs.map(n => `MT.${n}`), permissions: [apps],
    async run(g) {
      const policies = await g.list(`/deviceAppManagement/${id}?$select=${select}`);
      return gaps(policies.map(row => {
        const p = fields.parse(row);
        const e = encryption.parse(row);
        return { platform, assigned: p.isAssigned, controls: {
          'Require non-simple app PIN ≥6, ≤5 retries': !!p.pinRequired && !!p.simplePinBlocked && p.minimumPinLength
            && p.disableAppPinIfDevicePinIsSet === false && !!p.maximumPinRetries && p.maximumPinRetries <= 5,
          'Restrict sharing, Save As and backup': !!p.saveAsBlocked && !!p.dataBackupBlocked
            && !!p.allowedOutboundDataTransferDestinations && p.allowedOutboundDataTransferDestinations !== 'allApps'
            && !!p.allowedOutboundClipboardSharingLevel && p.allowedOutboundClipboardSharingLevel !== 'allApps',
          'Enforce app encryption': 'appDataEncryptionType' in e ? !!e.appDataEncryptionType && e.appDataEncryptionType !== 'useDeviceSettings'
            : !!e.encryptAppData && e.disableAppEncryptionIfDeviceEncryptionIsEnabled === false,
          'Set minimum OS and app versions': p.minimumRequiredOsVersion && p.minimumRequiredAppVersion,
          'Offline block ≤12h, wipe ≤90d': p.periodOfflineBeforeAccessCheck > 0 && p.periodOfflineBeforeAccessCheck <= 43200
            && p.periodOfflineBeforeWipeIsEnforced > 0 && p.periodOfflineBeforeWipeIsEnforced <= 90 * 86400,
        } };
      }), `${platform} app protection`);
    },
  };
}

const rings: PostureCheck = {
  id: 'windowsUpdateRings', service: 'intune', title: 'Legacy Windows update ring deferrals',
  refs: ['MP.NIS2.1028'], permissions: [config],
  async run(g) {
    const configs = await g.list('/deviceManagement/deviceConfigurations');
    const rings = configs.filter(c => graphType.parse(c?.['@odata.type']) === 'windowsUpdateForBusinessConfiguration');
    const settings = z.object({ qualityUpdatesDeferralPeriodInDays: days.nullable(), featureUpdatesDeferralPeriodInDays: days.nullable(),
      qualityUpdatesPaused: required, featureUpdatesPaused: required });
    let delayed = 0, paused = 0, incomplete = 0;
    for (const row of rings) {
      const p = settings.parse(row);
      if (Object.values(p).includes(null)) incomplete++;
      if ((p.qualityUpdatesDeferralPeriodInDays ?? 0) > 14 || (p.featureUpdatesDeferralPeriodInDays ?? 0) > 30) delayed++;
      if (p.qualityUpdatesPaused || p.featureUpdatesPaused) paused++;
    }
    return {
      status: paused || delayed ? 'wn' : incomplete || !rings.length ? 'in' : 'ok',
      detail: `${rings.length} legacy rings: ${delayed} defer quality >14 days or features >30 days; ${paused} paused; ${incomplete} incomplete.`,
      coverage: 'Legacy ring settings only; excludes assignments, deadlines, Autopatch, Settings Catalog and actual installation.',
      action: 'Review pauses and deferrals against rollout targets. Verify deadlines and installation reports separately.',
    };
  },
};

export const devices: PostureCheck[] = [
  inventory, apns, vpp, threat, compliance, appProtection('iOS', [1238, 1239, 1240, 1241, 1242]),
  appProtection('Android', [1244, 1245, 1246, 1247, 1248]), rings,
];
