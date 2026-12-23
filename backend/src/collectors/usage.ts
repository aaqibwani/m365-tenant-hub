import type { Status } from '@hub/shared';
import { capacity } from '../insights/capacity';
import { measure, unavailable } from '../insights/evidence';
import { siteOwners } from '../insights/siteOwners';
import { mailboxCount, REPORT_MAX_AGE_DAYS, sharePointOverview, siteInventory } from './inventory';
import { daysSince, kpi, level, na, pct, safe, size, type Collector } from './kit';

interface Row {
  owner: string;
  used: number;
  quota: number;
  last?: string;
}

const total = (rows: Row[]) => rows.reduce((sum, r) => sum + (Number.isFinite(r.used) && r.used >= 0 ? r.used : 0), 0);

function isStaleReport(rows: any[]): boolean {
  const refresh = rows.find((r) => typeof r?.reportRefreshDate === 'string')?.reportRefreshDate;
  if (!refresh) return false;
  return daysSince(refresh) > REPORT_MAX_AGE_DAYS;
}

// Graph usage reports share one shape, so one factory covers mailboxes, sites and OneDrive accounts.
const usage =
  (report: string, map: (x: any) => Row, noun: string, idleDays: number, service?: 'exchange' | 'sharepoint'): Collector =>
  async (g, tid) => {
    const period = service === 'sharepoint' ? 'D180' : 'D30';
    const [source, liveSites] = await Promise.all([
      safe(() => g.report(`/reports/${report}(period='${period}')?$format=text/csv`)),
      service === 'sharepoint' ? siteInventory(g) : Promise.resolve(null),
    ]);
    const inventory = service === 'sharepoint' ? sharePointOverview(liveSites, source) : [];
    const id = service === 'exchange' ? 'I14' : 'I06';
    const findings = service ? await measure(tid, id, async () => source?.length
      ? capacity(tid, service, source)
      : unavailable(id, 'Verify Reports.Read.All and the report refresh.')) : [];
    if (!source?.length || findings[0]?.evidence.state === 'delayed' || (!findings.length && isStaleReport(source))) {
      return { findings, kpis: [...inventory, na(`${noun} usage`, 'No current report rows. Verify Reports.Read.All and report availability.')], tables: [] };
    }
    const rows = source
      .filter((x) => x.isDeleted === false)
      .map(map);
    const measured = rows.filter((r) => Number.isFinite(r.used) && r.used >= 0 && Number.isFinite(r.quota) && r.quota > 0);
    const near = measured
      .map((r) => ({ ...r, p: pct(r.used, r.quota) }))
      .filter((r) => r.used >= 0.9 * r.quota)
      .sort((a, b) => b.p - a.p);
    const idle = rows.filter((r) => r.last && daysSince(r.last) > idleDays);
    const lower = noun.toLowerCase();
    const limit = service === 'sharepoint' ? 'reported allocation' : 'quota';
    const label = `${noun} at 90% of ${limit} or more`;
    return {
      findings,
      kpis: [
        ...inventory,
        !measured.length ? na(label, 'No usable storage measurements and positive limits.')
          : kpi(label, near.length, level(near.length), `${near.filter((r) => r.used >= r.quota).length} at limit`,
            `Measured ${measured.length}/${rows.length}. ` + (service === 'sharepoint'
              ? 'Enforcement and tenant headroom are unknown.' : 'A full quota blocks new content or mail')),
        ...(service === 'sharepoint' ? [] : [
          kpi(`Inactive ${lower}, ${idleDays} days`, idle.length, 'in', 'Reclaim', `${size(total(idle))} held`),
        ]),
        kpi('Total storage used', size(total(rows)), 'in', 'Info', `Across ${rows.length} ${lower}`),
      ],
      tables: [
        {
          title: `${noun} nearest ${limit}`,
          columns: [service === 'sharepoint' ? 'Site' : 'Owner', 'Usage', 'Used'],
          rows: near.slice(0, 8).map((r) => [r.owner, `${r.p}%`, size(r.used)]),
        },
      ],
    };
  };

const sites = usage(
  'getSharePointSiteUsageDetail',
  (x) => ({ owner: x.siteUrl || 'Unavailable', used: x.storageUsedInBytes, quota: x.storageAllocatedInBytes, last: x.lastActivityDate }),
  'Sites',
  180,
  'sharepoint',
);

export const onedrive = usage(
  'getOneDriveUsageAccountDetail',
  (x) => ({ owner: x.ownerPrincipalName, used: x.storageUsedInBytes, quota: x.storageAllocatedInBytes, last: x.lastActivityDate }),
  'Accounts',
  90,
);

const mailboxes = usage(
  'getMailboxUsageDetail',
  (x) => ({ owner: x.userPrincipalName || 'Unavailable', used: x.storageUsedInBytes, quota: x.prohibitSendReceiveQuotaInBytes, last: x.lastActivityDate }),
  'Mailboxes',
  90,
  'exchange',
);

export const exchange: Collector = async (g, tid) => {
  const [out, total] = await Promise.all([mailboxes(g, tid), mailboxCount(g)]);
  return { ...out, kpis: [total, ...out.kpis] };
};

const SHARING: Record<string, [string, Status, string]> = {
  externalUserAndGuestSharing: ['Anyone', 'wn', 'Anyone links are allowed tenant-wide'],
  externalUserSharingOnly: ['New guests', 'in', 'New and existing guests, no Anyone links'],
  existingExternalUserSharingOnly: ['Existing guests', 'ok', 'Only guests already in the directory'],
  disabled: ['Org only', 'ok', 'External sharing is off'],
};

export const sharepoint: Collector = async (g, tid) => {
  const out = await sites(g, tid);
  const [settings, ownership] = await Promise.all([
    safe(() => g.get<any>('/admin/sharepoint/settings')),
    measure(tid, 'I26', () => siteOwners(g)),
  ]);
  const sharing = SHARING[String(settings?.sharingCapability)];
  return {
    ...out,
    findings: [...(out.findings ?? []), ...ownership],
    kpis: [
      ...out.kpis,
      sharing
        ? kpi('Tenant external sharing', sharing[0], sharing[1], 'Tenant setting', sharing[2])
        : na('Tenant external sharing', 'Needs SharePointTenantSettings.Read.All'),
    ],
  };
};
