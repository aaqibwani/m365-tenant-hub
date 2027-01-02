import type { ChartTone, InsightResult, ServiceChart, Status } from '@hub/shared';
import type { StoredList } from '../details';
import { isConcealed, opens, portalLink } from '../details/core';
import { capacityList, ownerlessSites, siteList, usageList } from '../details/storage';
import { capacity } from '../insights/capacity';
import { measure, unavailable } from '../insights/evidence';
import { siteOwners } from '../insights/siteOwners';
import { mailboxCount, normalizeUrl, REPORT_MAX_AGE_DAYS, sharePointOverview, siteInventory, type LiveSite } from './inventory';
import { mailDeliveryExceptions } from './feeds/mailDelivery';
import { attempt, daysSince, kpi, level, na, pct, safe, size, type Collector } from './kit';
import { storagePool } from './storagePool';
import { dormancy, noWorkspaces, ownership as ownershipCard, SITE_REPORT, type Workspace } from './workspaces';

interface Row {
  owner: string;
  used: number;
  quota: number;
  last?: string;
  siteId?: unknown;
}

const total = (rows: Row[]) => rows.reduce((sum, r) => sum + (Number.isFinite(r.used) && r.used >= 0 ? r.used : 0), 0);

function isStaleReport(rows: any[]): boolean {
  const refresh = rows.find((r) => typeof r?.reportRefreshDate === 'string')?.reportRefreshDate;
  if (!refresh) return false;
  return daysSince(refresh) > REPORT_MAX_AGE_DAYS;
}

/** Finds the live site for a report row, by URL first and then by site collection ID. */
function siteFinder(sites: LiveSite[]) {
  const byUrl = new Map<string, LiveSite>();
  // Subsites share the ID of their site collection. Null marks an ID that would be a guess.
  const byId = new Map<string, LiveSite | null>();
  for (const site of sites) {
    if (site.webUrl) byUrl.set(site.webUrl, site);
    if (site.siteCollectionId) byId.set(site.siteCollectionId, byId.has(site.siteCollectionId) ? null : site);
  }
  return (siteId: unknown, siteUrl: string): LiveSite | undefined =>
    byUrl.get(normalizeUrl(siteUrl) ?? '')
      ?? (typeof siteId === 'string' ? byId.get(siteId.trim().toLowerCase()) : undefined)
      ?? undefined;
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
    const lists: StoredList[] = [];
    const inventory = service === 'sharepoint'
      ? sharePointOverview(liveSites, source, Date.now(), (records, tags) => lists.push(siteList(records, tags))) : [];
    // The site report often leaves the URL blank, so rows are matched to the live inventory.
    const findSite = siteFinder(liveSites ?? []);
    const id = service === 'exchange' ? 'I14' : 'I06';
    let judged = new Set<string>(); // Mailboxes that the limit forecast could judge.
    const findings = service ? await measure(tid, id, async () => source?.length
      ? capacity(tid, service, source, Date.now(), (rows, { tags, evaluated }) => {
        judged = evaluated;
        if (tags.length) lists.push(service === 'exchange'
          ? capacityList('mailbox-capacity', rows.map((r) => ({ ...r, live: r.id })), tags)
          : capacityList('site-growth', rows.map(({ tags: _, ...r }) => {
            const site = findSite(r.id, r.label);
            return { ...r, label: portalLink(r.label) ?? site?.url ?? r.label, live: site?.id };
          })));
      })
      : unavailable(id, 'Verify Reports.Read.All and the report refresh.')) : [];
    if (!source?.length || findings[0]?.evidence.state === 'delayed' || (!findings.length && isStaleReport(source))) {
      return { findings, kpis: [...inventory, na(`${noun} usage`, 'No current report rows. Verify Reports.Read.All and report availability.')], tables: [], lists };
    }
    const rows = source
      .filter((x) => x.isDeleted === false)
      .map(map)
      .map((r) => {
        if (service !== 'sharepoint' || isConcealed(r.owner)) return r;
        const site = findSite(r.siteId, r.owner);
        return { ...r, owner: r.owner || site?.url || 'Unavailable', live: site?.id };
      });
    const measured = rows.filter((r) => Number.isFinite(r.used) && r.used >= 0 && Number.isFinite(r.quota) && r.quota > 0);
    const near = measured
      .map((r) => ({ ...r, row: r, p: pct(r.used, r.quota) }))
      .filter((r) => r.used >= 0.9 * r.quota)
      .sort((a, b) => b.p - a.p);
    const idle = rows.filter((r) => r.last && daysSince(r.last) > idleDays);
    const lower = noun.toLowerCase();
    const limit = service === 'sharepoint' ? 'reported allocation' : 'quota';
    const label = `${noun} at 90% of ${limit} or more`;

    const nearRows = new Set<Row>(near.map((r) => r.row));
    // SharePoint has no inactive count from this report.
    const idleRows = new Set<Row>(service === 'sharepoint' ? [] : idle);
    lists.push(usageList(
      service === 'exchange' ? 'mailboxes' : service === 'sharepoint' ? 'site-storage' : 'drives',
      [...near.map((r) => r.row), ...[...idleRows].filter((r) => !nearRows.has(r))
        .sort((a, b) => String(a.last).localeCompare(String(b.last)))]
        .map((r) => ({ ...r, tags: [...(nearRows.has(r) ? ['near'] : []), ...(idleRows.has(r) ? ['idle'] : [])] })),
      [...(measured.length ? ['near'] : []), ...(service === 'sharepoint' ? [] : ['idle'])],
    ));

    // The limit card judges mailboxes by time left. This list warns only about those it could not judge.
    const owned = service === 'exchange' && near.length > 0 && near.every((r) => judged.has(r.owner.trim().toLowerCase()));
    const charts: ServiceChart[] = [];
    if (service === 'exchange' && measured.length > 0) {
      let b50 = 0, b75 = 0, b90 = 0, b99 = 0, b100 = 0;
      for (const r of measured) {
        const p = (100 * r.used) / r.quota;
        if (p >= 100) b100++;
        else if (p >= 90) b99++;
        else if (p >= 75) b90++;
        else if (p >= 50) b75++;
        else b50++;
      }
      charts.push({
        id: `${service ?? 'onedrive'}-quota-distribution`,
        kind: 'bars',
        orientation: 'vertical',
        title: `${noun} ${limit} utilization`,
        subtitle: `Distribution across ${measured.length.toLocaleString()} measured ${lower}`,
        items: [
          { label: '<50%', value: b50, tone: 'success' },
          { label: '50–74%', value: b75, tone: 'info' },
          { label: '75–89%', value: b90, tone: 'primary' },
          { label: '90–99%', value: b99, tone: b99 ? 'warning' : 'muted' },
          { label: '100%', value: b100, tone: b100 ? 'danger' : 'muted' },
        ],
      });
    }

    if (service === 'sharepoint' && measured.length > 0) {
      const topSites = [...measured]
        .map((r) => ({ ...r, p: pct(r.used, r.quota) }))
        .sort((a, b) => b.used - a.used)
        .slice(0, 8);
      charts.push({
        id: 'sharepoint-top-sites',
        kind: 'progress',
        title: 'Largest sites by reported allocation',
        subtitle: 'Top SharePoint sites by storage consumed',
        items: topSites.map((r) => {
          const shortUrl = r.owner.replace(/^https?:\/\/[^/]+/i, '') || r.owner;
          const tone: ChartTone = r.p >= 95 ? 'danger' : r.p >= 80 ? 'warning' : 'primary';
          return {
            label: shortUrl,
            value: Math.min(r.used, r.quota),
            max: r.quota,
            valueText: `${size(r.used)} (${r.p}%)`,
            tone,
            detail: `Allocated ${size(r.quota)}`,
          };
        }),
      });
    }

    if (!service && rows.length > 0) {
      const totalBytes = total(rows);
      const idleBytes = total(idle);
      const activeBytes = Math.max(0, totalBytes - idleBytes);
      if (totalBytes > 0) {
        charts.push({
          id: 'onedrive-storage-activity',
          kind: 'progress',
          title: 'Storage held by active and inactive accounts',
          subtitle: `Inactive means no activity for more than ${idleDays} days`,
          items: [
            {
              label: 'Held by active accounts',
              value: activeBytes,
              max: totalBytes,
              valueText: `${size(activeBytes)} (${pct(activeBytes, totalBytes)}%)`,
              tone: 'primary',
              detail: `${rows.length - idle.length} accounts`,
            },
            {
              label: 'Held by inactive accounts',
              value: idleBytes,
              max: totalBytes,
              valueText: `${size(idleBytes)} (${pct(idleBytes, totalBytes)}%)`,
              tone: idleBytes > 0 ? 'warning' : 'muted',
              detail: `${idle.length} accounts`,
            },
          ],
        });
      }
    }

    return {
      findings,
      charts,
      kpis: [
        ...inventory,
        !measured.length ? na(label, 'No usable storage measurements and positive limits.')
          : opens(kpi(label, near.length, owned ? 'in' : level(near.length), `${near.filter((r) => r.used >= r.quota).length} at limit`,
            `Measured ${measured.length}/${rows.length}. ` + (service === 'sharepoint'
              ? 'Enforcement and tenant headroom are unknown.' : 'A full quota blocks new content or mail')),
          service === 'exchange' ? 'mailboxes-near-quota' : service === 'sharepoint' ? 'sites-near-allocation' : 'drives-near-quota'),
        ...(service === 'sharepoint' ? [] : [
          opens(kpi(`Inactive ${lower}, ${idleDays} days`, idle.length, 'in', 'Info', `${size(total(idle))} held by ${service === 'exchange' ? 'inactive mailboxes' : 'inactive accounts'}`),
            service === 'exchange' ? 'mailboxes-inactive' : 'drives-inactive'),
        ]),
        kpi('Total storage used', size(total(rows)), 'in', 'Info', `Across ${rows.length} ${lower}`),
      ],
      tables: [],
      lists,
    };
  };

const sites = usage(
  'getSharePointSiteUsageDetail',
  (x) => ({ owner: x.siteUrl || '', used: x.storageUsedInBytes, quota: x.storageAllocatedInBytes, last: x.lastActivityDate, siteId: x.siteId }),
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
  const now = Date.now();
  const [out, total, delivery] = await Promise.all([mailboxes(g, tid), mailboxCount(g), mailDeliveryExceptions(g, tid, now)]);
  const lists = [...(out.lists ?? []), ...(delivery.list ? [delivery.list] : [])];
  return { ...out, lists, kpis: [total, delivery.card, ...out.kpis] };
};

// The sharing check in Configuration checks owns the warning. This card shows the setting only.
const SHARING: Record<string, [string, Status, string]> = {
  externalUserAndGuestSharing: ['Anyone', 'in', 'Anyone links are allowed tenant-wide'],
  externalUserSharingOnly: ['New guests', 'in', 'New and existing guests, no Anyone links'],
  existingExternalUserSharingOnly: ['Existing guests', 'in', 'Only guests already in the directory'],
  disabled: ['Org only', 'in', 'External sharing is off'],
};

/** Once the ownership card warns about every one of these sites, this card only informs. */
function ownedElsewhere(result: InsightResult, covered: boolean): InsightResult {
  if (!covered || result.evidence.status !== 'wn') return result;
  return {
    ...result, evidence: { ...result.evidence, status: 'in' },
    kpis: result.kpis.map((k) => (k.status === 'wn' ? { ...k, status: 'in', statusText: 'Info' } : k)),
  };
}

export const sharepoint: Collector = async (graph, tid) => {
  // The usage cards, the storage runway and the dormancy card need the same large report, so it is downloaded once.
  let siteReport: Promise<any[]> | undefined;
  const g = { ...graph, report: (path: string) => (path === SITE_REPORT ? (siteReport ??= graph.report(path)) : graph.report(path)) };
  const out = await sites(g, tid);
  const lists: StoredList[] = [...(out.lists ?? [])];
  let missing: string[] = [];
  let mapped: { spaces: Workspace[]; unread: string[] } | undefined;
  const workspaceCards = async () => {
    if (!mapped) {
      return { kpis: noWorkspaces('Needs Group.Read.All, User.Read.All and Sites.Read.All', ownership[0]?.evidence.state === 'incomplete'), lists: [], covered: false };
    }
    const { spaces, unread } = mapped;
    const now = Date.now();
    const [owners, dormant] = await Promise.all([
      ownershipCard(tid, 'sites', spaces, unread, now),
      dormancy(g, tid, 'sites', spaces, unread, () => attempt(() => g.report(SITE_REPORT)), now),
    ]);
    const confirmed = new Set(spaces.filter((s) => owners.none.has(s.id)).map((s) => s.site?.id));
    return {
      kpis: [owners.card, dormant.card], lists: [owners.list, dormant.list].filter((l) => l !== undefined),
      covered: missing.every((id) => confirmed.has(id)),
    };
  };
  const [settings, ownership] = await Promise.all([
    safe(() => g.get<any>('/admin/sharepoint/settings')),
    measure(tid, 'I26', () => siteOwners(g, (found) => {
      missing = found.map((s) => s.id);
      lists.push(ownerlessSites(found));
    }, (spaces, unread) => { mapped = { spaces, unread }; })),
  ]);
  const [workspaces, pool] = await Promise.all([
    workspaceCards(), attempt(() => g.report(SITE_REPORT)).then((report) => storagePool(tid, report, Date.now())),
  ]);
  lists.push(...workspaces.lists);
  const sharing = SHARING[String(settings?.sharingCapability)];
  return {
    ...out,
    lists,
    storagePool: pool,
    findings: [...(out.findings ?? []), ...ownership.map((r) => ownedElsewhere(r, workspaces.covered))],
    kpis: [
      ...out.kpis,
      ...workspaces.kpis,
      sharing
        ? kpi('Tenant external sharing', sharing[0], sharing[1], 'Tenant setting', sharing[2])
        : na('Tenant external sharing', 'Needs SharePointTenantSettings.Read.All'),
    ],
  };
};
