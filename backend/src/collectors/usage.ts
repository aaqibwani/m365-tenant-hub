import type { Status } from '@hub/shared';
import { cfg } from '../config';
import { capacity } from '../insights/capacity';
import { measure, unavailable } from '../insights/evidence';
import { siteOwners } from '../insights/siteOwners';
import { exchangeFindings, sourceUnavailable } from '../posture/exchangeConfig';
import { exchangeSnapshot } from '../posture/exchangeSnapshot';
import { spoAdmin } from '../spo';
import { domainAuth } from './exchangeAuth';
import { exchangeRisk } from './exchangeRisk';
import { daysSince, kpi, level, na, pct, safe, size, type Collector } from './kit';

interface Row {
  owner: string;
  used: number;
  quota: number;
  last?: string;
}

const total = (rows: Row[]) => rows.reduce((sum, r) => sum + r.used, 0);

// Graph usage reports share one shape, so one factory covers mailboxes, sites and OneDrive accounts.
const usage =
  (report: string, map: (x: any) => Row, noun: string, idleDays: number, service?: 'exchange' | 'sharepoint'): Collector =>
  async (g, tid) => {
    const source = await safe(() => g.report(`/reports/${report}(period='D30')?$format=text/csv`));
    const id = service === 'exchange' ? 'I14' : 'I06';
    const findings = service ? await measure(tid, id, async () => source?.length
      ? capacity(tid, service, source)
      : unavailable(id, 'Verify Reports.Read.All and the report refresh.')) : [];
    if (!source?.length || findings[0]?.evidence.state === 'delayed') {
      return { findings, kpis: [na(`${noun} usage`, 'No current report rows. Verify Reports.Read.All and report availability.')], tables: [] };
    }
    const rows = source
      .filter((x) => !x.isDeleted)
      .map(map);
    const measured = rows.filter((r) => Number.isFinite(r.used) && r.used >= 0 && Number.isFinite(r.quota) && r.quota > 0);
    const near = measured
      .map((r) => ({ ...r, p: pct(r.used, r.quota) }))
      .filter((r) => r.used >= 0.9 * r.quota)
      .sort((a, b) => b.p - a.p);
    const idle = rows.filter((r) => daysSince(r.last) > idleDays);
    const lower = noun.toLowerCase();
    const limit = service === 'sharepoint' ? 'reported allocation' : 'quota';
    const label = `${noun} at 90% of ${limit} or more`;
    return {
      findings,
      kpis: [
        !measured.length ? na(label, 'No usable storage measurements and positive limits.')
          : kpi(label, near.length, level(near.length), `${near.filter((r) => r.used >= r.quota).length} at limit`,
            `Measured ${measured.length}/${rows.length}. ` + (service === 'sharepoint'
              ? 'Enforcement and tenant headroom are unknown.' : 'A full quota blocks new content or mail')),
        kpi(`Inactive ${lower}, ${idleDays} days`, idle.length, 'in', 'Reclaim', `${size(total(idle))} held`),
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

const SHARING: Record<string, [string, Status, string]> = {
  externalUserAndGuestSharing: ['Anyone', 'wn', 'Anyone links are allowed tenant-wide'],
  externalUserSharingOnly: ['New guests', 'in', 'New and existing guests, no Anyone links'],
  existingExternalUserSharingOnly: ['Existing guests', 'ok', 'Only guests already in the directory'],
  disabled: ['Org only', 'ok', 'External sharing is off'],
};

// The tenant sharing level comes from Graph. The storage quota needs the SharePoint admin REST API, which is opt-in.
export const sharepoint: Collector = async (g, tid) => {
  const out = await sites(g, tid);
  const [settings, quota, ownership] = await Promise.all([
    safe(() => g.get<any>('/admin/sharepoint/settings')),
    safe(() => spoAdmin<any>(g, tid, '/_api/StorageQuotas()?api-version=1.3.2')),
    measure(tid, 'I26', () => siteOwners(g)),
  ]);
  const sharing = SHARING[String(settings?.sharingCapability)];
  const q = Array.isArray(quota?.value) ? quota.value[0] : quota;
  const cap = Number(q?.TenantStorageMB) * 1024 ** 2;
  const used = (Number(q?.GeoUsedStorageMB) || 0) * 1024 ** 2;
  const p = pct(used, cap);
  return {
    ...out,
    findings: [...(out.findings ?? []), ...ownership],
    kpis: [
      ...out.kpis,
      sharing
        ? kpi('Tenant external sharing', sharing[0], sharing[1], 'Tenant setting', sharing[2])
        : na('Tenant external sharing', 'Needs SharePointTenantSettings.Read.All'),
      cap > 0
        ? kpi('Tenant storage used', `${p}%`, p >= 90 ? 'cr' : p >= 75 ? 'wn' : 'ok', `${size(used)} of ${size(cap)}`, 'Tenant quota from the SharePoint admin API')
        : na('Tenant storage quota', 'Opt in with SPO_ADMIN_API (certificate auth and Sites.FullControl.All); see README'),
    ],
  };
};

export const exchange: Collector = async (g, tid) => {
  const out = await mailboxes(g, tid);
  const source = cfg.EXCHANGE_CONFIG_SOURCES[tid.toLowerCase()];
  const [risk, auth, snapshot] = await Promise.all([
    exchangeRisk(tid).catch(() => {
      console.error('Exchange worker failed. Verify PowerShell, certificate and Exchange access.');
      return 'failed' as const;
    }),
    safe(() => domainAuth(g)),
    source === 'snapshot' ? exchangeSnapshot(g, tid) : undefined,
  ]);
  const worker = risk && risk !== 'failed' ? risk : null;
  const posture = source !== 'worker' ? snapshot : worker?.configuration
    ? exchangeFindings(worker.configuration, 'worker', new Date().toISOString())
    : [sourceUnavailable('worker', 'Exchange configuration was not returned by the PowerShell worker.',
      'Check the worker installation, PFX settings, Exchange app consent and read roles.')];
  const kpis = [...out.kpis];
  const tables = [...out.tables];

  if (auth) {
    const dkimOn = new Set((worker?.dkim ?? []).filter((d) => d.enabled).map((d) => d.domain.toLowerCase()));
    const noDmarc = auth.filter((d) => !d.enforced).length;
    const noSpf = auth.filter((d) => !d.spf).length;
    kpis.push(
      kpi('Domains without DMARC enforcement', noDmarc, level(noDmarc), 'Review', `Of ${auth.length} email domains; quarantine or reject counts as enforced`),
      kpi('Domains without SPF', noSpf, level(noSpf), 'Review', 'No v=spf1 record found in DNS'),
    );
    if (worker?.dkim) {
      const noDkim = auth.filter((d) => !dkimOn.has(d.domain.toLowerCase())).length;
      kpis.push(kpi('Domains without DKIM signing', noDkim, level(noDkim), 'Review', 'DKIM is not enabled in Exchange Online'));
    }
    tables.push({
      title: 'Email authentication by domain',
      columns: ['Domain', 'DMARC', 'SPF', 'DKIM'],
      rows: auth.map((d) => [d.domain, d.policy, d.spf ? 'Yes' : 'No', worker?.dkim ? (dkimOn.has(d.domain.toLowerCase()) ? 'On' : 'Off') : 'Unknown']),
    });
  } else {
    kpis.push(na('Email authentication', 'Needs Domain.Read.All'));
  }

  if (!worker) {
    kpis.push(na('Forwarding and mail flow rules', risk === 'failed' ? 'The Exchange worker failed; see the server log' : 'Enable the Exchange PowerShell worker (see README)'));
    return { kpis, tables, findings: out.findings, posture };
  }

  kpis.push(
    worker.forwardingUnavailable ? na('External auto-forwarding', 'Verify accepted domains and mailbox access.')
      : kpi('External auto-forwarding', worker.forwarding.length, level(worker.forwarding.length, 'cr'), 'High risk', 'Forwards to an address outside your domains'),
    worker.rulesUnavailable ? na('Risky mail flow rules', 'Verify transport rule access.')
      : kpi('Risky mail flow rules', worker.rules.length, level(worker.rules.length), 'Review', 'Skips filtering or redirects mail'),
  );
  if (worker.sharedSignIn) {
    kpis.push(kpi('Shared mailboxes with sign-in', worker.sharedSignIn.length, level(worker.sharedSignIn.length), 'Review', 'Direct sign-in should be blocked'));
  }
  if (worker.connectors) {
    kpis.push(kpi('Inbound connectors to review', worker.connectors.length, level(worker.connectors.length), 'Review', 'No IP, certificate or TLS name restriction'));
  }
  if (worker.failed24h !== null && worker.pending24h !== null) {
    kpis.push(
      kpi('Failed messages, 24h', worker.failed24h, level(worker.failed24h), 'Review', 'Message trace, capped at 5,000'),
      kpi('Pending messages, 24h', worker.pending24h, level(worker.pending24h), 'Review', 'Deferred or still retrying, capped at 5,000'),
    );
  }
  if (!worker.forwardingUnavailable) {
    tables.push({ title: 'External forwarding', columns: ['Mailbox', 'Forwards to'], rows: worker.forwarding.map((m) => [m.upn, m.target]) });
  }
  if (!worker.rulesUnavailable) {
    tables.push({ title: 'Risky mail flow rules', columns: ['Rule', 'Why flagged', 'Modified'], rows: worker.rules.map((r) => [r.name, r.why, r.changed]) });
  }
  if (worker.sharedSignIn?.length) {
    tables.push({ title: 'Shared mailboxes with sign-in', columns: ['Mailbox'], rows: worker.sharedSignIn.slice(0, 8).map((m) => [m]) });
  }
  if (worker.connectors?.length) {
    tables.push({ title: 'Inbound connectors to review', columns: ['Connector', 'Type'], rows: worker.connectors.map((c) => [c.name, c.type]) });
  }
  return { kpis, tables, findings: out.findings, posture };
};
