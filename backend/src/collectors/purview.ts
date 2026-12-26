import type { ChartTone, ServiceChart } from '@hub/shared';
import type { StoredList } from '../details';
import { opens } from '../details/core';
import { alertList, caseList } from '../details/security';
import { daysSince, kpi, level, na, safe, type Collector } from './kit';

const MAX_DLP_ALERTS = 200;

export const purview: Collector = async (g) => {
  // Purview DLP alerts surface in the Graph security API; this is the newest 200.
  const [alerts, cases] = await Promise.all([
    safe(() =>
      g.get<{ value: any[]; '@odata.nextLink'?: string }>(`/security/alerts_v2?$filter=serviceSource eq 'dataLossPrevention'&$orderby=createdDateTime desc&$top=${MAX_DLP_ALERTS}`),
    ),
    safe(() => g.list<any>('/security/cases/ediscoveryCases')),
  ]);
  const age = (value: unknown) => {
    const d = typeof value === 'string' && value ? daysSince(value) : NaN;
    return Number.isFinite(d) ? d : -1;
  };
  const open = (alerts?.value ?? []).filter((a) => a.status !== 'resolved');
  const high = open.filter((a) => a.severity === 'high');
  const isStale = (a: any) => age(a.createdDateTime) > 3;
  const stale = open.filter(isStale);

  const active = (cases ?? []).filter((c) => c.status === 'active');
  const isOld = (c: any) => age(c.createdDateTime) > 365;
  const old = active.filter(isOld);
  const partial = (alerts?.value.length ?? 0) >= MAX_DLP_ALERTS || Boolean(alerts?.['@odata.nextLink']);
  const lists: StoredList[] = [
    ...(alerts === null ? [] : [alertList('dlp-alerts', open, partial
      ? [{ text: `Only the ${MAX_DLP_ALERTS} newest DLP alerts are read, so older open alerts are not in this count or list.` }] : [], isStale)]),
    ...(cases === null ? [] : [caseList(active, isOld)]),
  ];

  const charts: ServiceChart[] = [];
  if (alerts !== null && open.length > 0) {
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
      subtitle: `${open.length} unresolved alerts in the newest 200 DLP records`,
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
      alerts === null
        ? na('Open DLP alerts', 'Needs SecurityAlert.Read.All')
        : opens(kpi('Open DLP alerts', open.length, high.length ? 'cr' : level(open.length), high.length ? `${high.length} high` : 'Review', 'Among the 200 most recent alerts'), 'dlp-alerts-open'),
      alerts === null
        ? na('DLP alerts open over 3 days', 'Needs SecurityAlert.Read.All')
        : opens(kpi('DLP alerts open over 3 days', stale.length, level(stale.length), 'Backlog', 'Alerts nobody has triaged yet'), 'dlp-alerts-stale'),
      cases === null
        ? na('Open eDiscovery cases', 'Needs eDiscovery.Read.All')
        : opens(kpi('Open eDiscovery cases', active.length, 'in', 'Info', 'Cases in the active state'), 'cases-open'),
      cases === null
        ? na('eDiscovery cases open over a year', 'Needs eDiscovery.Read.All')
        : opens(kpi('eDiscovery cases open over a year', old.length, level(old.length), 'Review', 'Check that holds are still needed'), 'cases-old'),
    ],
    charts,
    tables: [],
    lists,
  };
};
