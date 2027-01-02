import { KPI_ACTIONS, type ChartTone, type ServiceChart } from '@hub/shared';
import type { StoredList } from '../details';
import { opens } from '../details/core';
import { alertList, caseList } from '../details/security';
import { daysSince, kpi, na, safe, unread, worse, type Collector } from './kit';
import { alertQueue, DLP_AGE, highSeverity, highStatus, queueKpi, queueNotes, readQueue, unassignedKpi, unassignedList } from './queue';

const ACCESS = 'Needs SecurityAlert.Read.All';
const UNASSIGNED = 'Unassigned high-severity DLP alerts';

export const purview: Collector = async (g) => {
  // Purview DLP alerts surface in the Graph security API.
  const [alerts, cases] = await Promise.all([
    readQueue(g, alertQueue('dataLossPrevention')),
    safe(() => g.list<any>('/security/cases/ediscoveryCases')),
  ]);
  const age = (value: unknown) => {
    const d = typeof value === 'string' && value ? daysSince(value) : NaN;
    return Number.isFinite(d) ? d : -1;
  };
  const open = alerts.data?.rows ?? [];
  const high = open.filter((a) => a.severity === 'high').length;
  const found = highSeverity(open, DLP_AGE, Date.now());
  const unassigned = unassignedList(found);
  // The unassigned card owns the high-severity alerts that it counts. This one warns about the rest.
  const openStatus = worse(highStatus(found), open.length > high ? 'wn' : 'ok');
  const isStale = (a: any) => age(a.createdDateTime) > 3;
  const stale = open.filter(isStale);

  const active = (cases ?? []).filter((c) => c.status === 'active');
  const isOld = (c: any) => age(c.createdDateTime) > 365;
  const old = active.filter(isOld);
  const lists: StoredList[] = [
    ...(alerts.data ? [alertList('dlp-alerts', open, [...queueNotes(alerts.data), ...unassigned.notes], alerts.data.truncated, isStale, unassigned.rows)] : []),
    ...(cases === null ? [] : [caseList(active, isOld)]),
  ];

  const charts: ServiceChart[] = [];
  if (alerts.data && open.length > 0) {
    const sevs: { key: string; label: string; tone: ChartTone }[] = [
      { key: 'high', label: 'High', tone: 'danger' },
      { key: 'medium', label: 'Medium', tone: 'warning' },
      { key: 'low', label: 'Low', tone: 'info' },
      { key: 'informational', label: 'Informational', tone: 'muted' },
    ];
    charts.push({
      id: 'purview-dlp-severity',
      kind: 'bars',
      orientation: 'horizontal',
      title: 'Open DLP alerts by severity',
      subtitle: alerts.data.truncated ? `The newest ${open.length} unresolved alerts` : `${open.length} unresolved alerts`,
      items: sevs.map(({ key, label, tone }) => ({
        label,
        value: open.filter((a) => a.severity === key).length,
        tone,
      })),
    });

    let b1 = 0, b3 = 0, b7 = 0, bOld = 0;
    for (const a of open) {
      const d = age(a.createdDateTime);
      if (d < 0) continue;
      if (d < 1) b1++;
      else if (d <= 3) b3++;
      else if (d <= 7) b7++;
      else bOld++;
    }
    charts.push({
      id: 'purview-dlp-backlog-age',
      kind: 'bars',
      orientation: 'vertical',
      title: 'Open DLP alert backlog age',
      subtitle: 'Days since creation for unresolved alerts',
      items: [
        { label: '<24h', value: b1, tone: 'info' },
        { label: '1–3d', value: b3, tone: 'primary' },
        { label: '3–7d', value: b7, tone: b7 ? 'warning' : 'muted' },
        { label: '>7d', value: bOld, tone: bOld ? 'danger' : 'muted' },
      ],
    });
  }

  return {
    kpis: [
      ...(alerts.data ? [
        opens(unassignedKpi(UNASSIGNED, found, alerts.data, DLP_AGE, KPI_ACTIONS.dlp), 'dlp-alerts-unassigned'),
        opens(queueKpi('Open DLP alerts', open.length, alerts.data, openStatus,
          high ? `${high} high` : open.length ? 'Review' : 'Healthy', 'All unresolved DLP alerts.'), 'dlp-alerts-open'),
        // Part of the open alerts, which already have a warning.
        opens(queueKpi('DLP alerts open over 3 days', stale.length, alerts.data, 'in', 'Backlog', 'Included in the open DLP alerts.'), 'dlp-alerts-stale'),
      ] : [unread(UNASSIGNED, alerts.failed, ACCESS), unread('Open DLP alerts', alerts.failed, ACCESS), unread('DLP alerts open over 3 days', alerts.failed, ACCESS)]),
      cases === null
        ? na('Open eDiscovery cases', 'Needs eDiscovery.Read.All')
        : opens(kpi('Open eDiscovery cases', active.length, 'in', 'Info', 'Cases in the active state'), 'cases-open'),
      cases === null
        ? na('eDiscovery cases open over a year', 'Needs eDiscovery.Read.All')
        : opens(kpi('eDiscovery cases open over a year', old.length, 'in', 'Governance', 'Check that holds are still needed'), 'cases-old'),
    ],
    charts,
    tables: [],
    lists,
  };
};
