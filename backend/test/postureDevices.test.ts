import { describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { devices } from '../src/posture/devices';

const now = Date.parse('2026-12-22T10:00:00Z');
const at = (days: number) => new Date(now + days * 86_400_000).toISOString();
const graph = (value: unknown) => ({ list: vi.fn().mockResolvedValue(value), get: vi.fn().mockResolvedValue(value) });
function run(id: string, value: unknown) {
  return devices.find(c => c.id === id)!.run(graph(value) as unknown as Graph, now);
}

describe('Intune posture feeds', () => {
  it('has a separate opt-in per stable read feed and handles empty, malformed and denied responses', async () => {
    const paths = new Set<string>();
    for (const check of devices) {
      const api = graph(check.id === 'applePushCertificate' ? { expirationDateTime: null } : []);
      expect((await check.run(api as unknown as Graph, now)).status).toBe('in');
      const [[path]] = [...api.list.mock.calls, ...api.get.mock.calls];
      expect(path).toMatch(/^\/device(App)?Management\//);
      paths.add(path.split('?')[0]);
      expect(check.permissions).toEqual([expect.stringMatching(/^DeviceManagement\w+\.Read\.All$/)]);
      await expect(run(check.id, [{}])).rejects.toThrow();
      api.get.mockRejectedValue(new Error('Graph 403'));
      api.list.mockRejectedValue(new Error('Graph 403'));
      await expect(check.run(api as unknown as Graph, now)).rejects.toThrow('Graph 403');
    }
    expect(paths.size).toBe(8);
    expect(new Set(devices.map(c => c.id)).size).toBe(8);
  });

  it('excludes unknown and co-managed states and alerts strictly above 5% of devices with a known state', async () => {
    const device = (complianceState: string) => ({ complianceState, lastSyncDateTime: at(-30) });
    const fleet = [...Array(4).fill('noncompliant'), ...Array(76).fill('compliant')].map(device);
    expect(await run('deviceHealth', fleet)).toMatchObject({ status: 'ok', detail: expect.stringContaining('4/80') });
    fleet.pop();
    const result = await run('deviceHealth', [...fleet, device('unknown'), device('configManager')]);
    expect(result.status).toBe('wn');
    expect(result.detail).toContain('4/79');
    expect(result.coverage).toContain('2 without a compliant or non-compliant result');
    // These states have their own count, and still alert when they are common.
    const failing = await run('deviceHealth', [...Array(18).fill('compliant'), 'conflict', 'error', 'inGracePeriod'].map(device));
    expect(failing).toMatchObject({ status: 'wn', beyondKpi: true, detail: expect.stringContaining('0/18') });
    expect(failing.detail).toContain('2 in conflict or error and 1 in a grace period');
    expect((await run('deviceHealth', [device('unknown')])).status).toBe('in');
  });

  it('separates stale devices from never-synced and future timestamps', async () => {
    const rows = [at(-31), null, '0001-01-01T00:00:00Z', at(1)].map(lastSyncDateTime => ({ complianceState: 'compliant', lastSyncDateTime }));
    const result = await run('deviceHealth', rows);
    expect(result.status).toBe('wn');
    expect(result.detail).toContain('1 last synced over 30 days ago; 3 missing or future');
    expect((await run('deviceHealth', rows.slice(1))).status).toBe('in');
    await expect(run('deviceHealth', [{ complianceState: 'compliant', lastSyncDateTime: 'not a date' }])).rejects.toThrow();
  });

  it.each([[31, 'ok'], [30, 'wn'], [8, 'wn'], [7, 'cr'], [0, 'cr']] as const)('checks the APNs boundary at %i days', async (days, status) => {
    expect((await run('applePushCertificate', { expirationDateTime: at(days) })).status).toBe(status);
  });

  it('requests only safe VPP metadata and checks expiry, validity, sync state and recency', async () => {
    const valid = { expirationDateTime: at(31), state: 'valid', lastSyncStatus: 'completed', lastSyncDateTime: at(-1) };
    const api = graph([{ ...valid, token: 'redact-me', appleId: 'redact-me' }]);
    const result = await devices.find(c => c.id === 'appleVppTokens')!.run(api as unknown as Graph, now);
    expect(api.list).toHaveBeenCalledWith('/deviceAppManagement/vppTokens?$select=expirationDateTime,state,lastSyncDateTime,lastSyncStatus');
    expect(JSON.stringify(result)).not.toContain('redact-me');
    expect(result.status).toBe('ok');
    const status = async (change: Partial<typeof valid>) => (await run('appleVppTokens', [valid, { ...valid, ...change }])).status;
    expect(await status({ expirationDateTime: at(-1) })).toBe('cr');
    expect(await status({ expirationDateTime: at(30) })).toBe('wn');
    expect(await status({ state: 'invalid' })).toBe('cr');
    expect(await status({ lastSyncStatus: 'failed' })).toBe('wn');
    expect(await status({ lastSyncDateTime: at(-3) })).toBe('wn');
    expect(await status({ lastSyncStatus: 'inProgress' })).toBe('in');
  });

  it('requires an enabled connector with a heartbeat within 48 hours', async () => {
    const active = { partnerState: 'enabled', lastHeartbeatDateTime: at(-2) };
    expect((await run('mobileThreatConnectors', [active])).status).toBe('ok');
    expect((await run('mobileThreatConnectors', [{ ...active, partnerState: 'unknownFutureValue' }])).status).toBe('in');
    for (const change of [{ partnerState: 'available' }, { lastHeartbeatDateTime: at(-3) }, { lastHeartbeatDateTime: null }]) {
      expect((await run('mobileThreatConnectors', [{ ...active, ...change }])).status).toBe('wn');
    }
  });

  it('requires inclusion assignments, excludes unsupported types and counts all policy gaps beyond eight', async () => {
    const assignments = [{ target: { '@odata.type': '#microsoft.graph.allDevicesAssignmentTarget' } }];
    const mac = { '@odata.type': '#microsoft.graph.macOSCompliancePolicy', systemIntegrityProtectionEnabled: true, assignments };
    const ios = { '@odata.type': '#microsoft.graph.iosCompliancePolicy', assignments, securityBlockJailbrokenDevices: true,
      passcodeRequired: true, passcodeBlockSimple: true, passcodeMinimumLength: 6, passcodeMinutesOfInactivityBeforeLock: 15, osMinimumVersion: '18.0' };
    const android = { '@odata.type': '#microsoft.graph.androidCompliancePolicy', assignments, securityBlockJailbrokenDevices: true,
      passwordRequired: true, passwordMinimumLength: 6, passwordMinutesOfInactivityBeforeLock: 15,
      minAndroidSecurityPatchLevel: '2025-12-22', deviceThreatProtectionEnabled: true, securityDisableUsbDebugging: true };
    const check = (rows: unknown[]) => run('deviceCompliancePolicies', rows);
    expect((await check([mac, ios, android])).status).toBe('ok');
    expect((await check([{ ...android, '@odata.type': '#microsoft.graph.androidWorkProfileCompliancePolicy' }])).status).toBe('ok');
    expect((await check([{ '@odata.type': '#microsoft.graph.windows10CompliancePolicy' }])).status).toBe('in');
    await expect(check([{ ...mac, 'assignments@odata.nextLink': 'more' }])).rejects.toThrow();
    await expect(check([{ ...mac, assignments: [{ target: { '@odata.type': '#microsoft.graph.unknownTarget' } }] }])).rejects.toThrow();
    const result = await check([
      { ...mac, assignments: [{ target: { '@odata.type': '#microsoft.graph.exclusionGroupAssignmentTarget' } }] },
      { ...ios, passcodeMinutesOfInactivityBeforeLock: null, securityBlockJailbrokenDevices: false, osMinimumVersion: '' },
      { ...android, passwordMinimumLength: 4, securityBlockJailbrokenDevices: false, minAndroidSecurityPatchLevel: '2025-12-21',
        deviceThreatProtectionEnabled: false, securityDisableUsbDebugging: false },
    ]);
    expect(result.status).toBe('wn');
    expect(result.detail).toContain('9 setting or assignment gaps');
    expect(result.table?.rows).toHaveLength(8);
    expect(result.table?.rows[0][1]).toBe('No inclusion assignment');
  });

  it.each(['iosManagedAppProtections', 'androidManagedAppProtections'])('checks assigned %s settings together', async id => {
    const good = { isAssigned: true, pinRequired: true, simplePinBlocked: true, minimumPinLength: 6, maximumPinRetries: 5,
      disableAppPinIfDevicePinIsSet: false, allowedOutboundDataTransferDestinations: 'managedApps',
      allowedOutboundClipboardSharingLevel: 'managedAppsWithPasteIn', saveAsBlocked: true, dataBackupBlocked: true,
      minimumRequiredOsVersion: '15', minimumRequiredAppVersion: '3.2.1', periodOfflineBeforeAccessCheck: 'PT720M',
      periodOfflineBeforeWipeIsEnforced: 'P90D', appDataEncryptionType: 'whenDeviceLocked', encryptAppData: true,
      disableAppEncryptionIfDeviceEncryptionIsEnabled: false };
    expect((await run(id, [good])).status).toBe('ok');
    const weak = { ...good, maximumPinRetries: 6, allowedOutboundClipboardSharingLevel: 'allApps',
      minimumRequiredAppVersion: null, periodOfflineBeforeAccessCheck: 'PT12H1S',
      appDataEncryptionType: 'useDeviceSettings', disableAppEncryptionIfDeviceEncryptionIsEnabled: true };
    const result = await run(id, [weak, { ...good, isAssigned: false }]);
    expect(result.status).toBe('wn');
    expect(result.table?.rows).toHaveLength(5);
    expect((await run(id, [{ ...good, periodOfflineBeforeWipeIsEnforced: 'PT0S' }])).status).toBe('wn');
    await expect(run(id, [{ ...good, periodOfflineBeforeAccessCheck: '12' }])).rejects.toThrow();
  });

  it('limits ring findings to legacy Windows Update settings', async () => {
    const ring = { '@odata.type': '#microsoft.graph.windowsUpdateForBusinessConfiguration',
      qualityUpdatesDeferralPeriodInDays: 14, featureUpdatesDeferralPeriodInDays: 30, qualityUpdatesPaused: false, featureUpdatesPaused: false };
    const status = async (change: object) => (await run('windowsUpdateRings', [{ ...ring, ...change }])).status;
    expect(await status({})).toBe('ok');
    expect(await status({ '@odata.type': '#microsoft.graph.windows10GeneralConfiguration' })).toBe('in');
    expect(await status({ qualityUpdatesDeferralPeriodInDays: null })).toBe('in');
    expect(await status({ qualityUpdatesDeferralPeriodInDays: 15 })).toBe('wn');
    expect(await status({ featureUpdatesPaused: true })).toBe('wn');
    await expect(status({ qualityUpdatesDeferralPeriodInDays: -1 })).rejects.toThrow();
  });
});
