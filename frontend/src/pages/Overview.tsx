import { useMemo, useState } from 'react';
import {
  SERVICES,
  coveredByKpi,
  exchangePageStatus,
  overviewCoverage,
  serviceStatus,
  type ExchangeConfiguration,
  type Kpi,
  type ServiceSnapshot,
} from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, CircleHelp } from 'lucide-react';
import { Link } from 'react-router-dom';
import { dashboardClient } from '../data/client';
import { ServiceLogo } from '../components/ServiceLogo';
import {
  Header, KPI_TONE, StatusChip, STATUS_LABEL, StatePanel, kpiAnchorId,
} from '../components';

const label = (key: string) =>
  SERVICES.find((service) => service.key === key)?.label ?? key;

/** The Exchange configuration is collected and stored on its own. */
interface ExchangeState { data?: ExchangeConfiguration; failed: boolean }

function snapshotState(snapshot: ServiceSnapshot, exchange: ExchangeState) {
  const waiting = !!snapshot.pending && !snapshot.kpis.length;
  const failed = !!snapshot.error;
  const planned = !!snapshot.notImplemented;
  const unavailable = waiting || failed || planned;
  // The same status as on the Exchange page, so a problem there never shows as Healthy here.
  const status = unavailable ? 'in' : snapshot.service === 'exchange'
    ? exchangePageStatus(serviceStatus(snapshot), exchange.data, exchange.failed) : serviceStatus(snapshot);
  const statusLabel = waiting
    ? 'Collecting'
    : failed
      ? 'Error'
      : planned
        ? 'Planned'
        : snapshot.outOfDate
          ? 'Out of date'
          : STATUS_LABEL[status];

  return { waiting, failed, planned, unavailable, status, statusLabel };
}

const SERVICE_ORDER: readonly string[] = [
  'entra',
  'exchange',
  'sharepoint',
  'teams',
  'defender',
  'onedrive',
  'intune',
  'purview',
  'licensing',
  'health',
];

function serviceOrderIndex(key: string): number {
  const index = SERVICE_ORDER.indexOf(key);
  return index === -1 ? SERVICE_ORDER.length : index;
}

function compareSnapshots(a: ServiceSnapshot, b: ServiceSnapshot) {
  const byOrder = serviceOrderIndex(a.service) - serviceOrderIndex(b.service);
  if (byOrder !== 0) return byOrder;
  return label(a.service).localeCompare(label(b.service));
}

const EMPTY_SNAPS: ServiceSnapshot[] = [];

export default function Overview() {
  const qc = useQueryClient();
  const [showAllFindings, setShowAllFindings] = useState(false);

  const q = useQuery({
    queryKey: ['overview'],
    queryFn: () => dashboardClient.getOverview(),
    // Always read again: only the server can tell that a snapshot has become out of date.
    refetchInterval: (query) =>
      query.state.data?.services?.some((snapshot) => snapshot.pending) ? 4000 : 60_000,
  });

  const configuration = useQuery({
    queryKey: ['exchange-configuration'],
    queryFn: () => dashboardClient.getExchangeConfiguration(),
    refetchInterval: (query) => (query.state.data?.pending ? 4000 : 60_000),
  });
  const exchange: ExchangeState = { data: configuration.data, failed: !!configuration.error };

  const refresh = useMutation({
    mutationFn: () => dashboardClient.refreshAll(),
    onSuccess: () => Promise.all([['overview'], ['exchange-configuration']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });

  const snaps = q.data?.services ?? EMPTY_SNAPS;
  const insights = q.data?.insights ?? [];

  const allAttention = useMemo(() =>
    snaps
      .flatMap((snapshot) => {
        const kpiItems = snapshot.kpis
          .filter((kpi) => kpi.status === 'cr' || kpi.status === 'wn')
          .map((kpi) => ({
            id: `${snapshot.service}-kpi-${kpi.label}`,
            snapshot,
            title: kpi.label,
            status: kpi.status,
            hint: kpi.hint,
            path: `/${snapshot.service}#${kpiAnchorId(kpi.label)}`,
          }));
        const postureItems = (snapshot.posture ?? [])
          .filter((f) => (f.status === 'cr' || f.status === 'wn') && !coveredByKpi(f, snapshot))
          .map((f) => ({
            id: `${snapshot.service}-posture-${f.id}`,
            snapshot,
            title: f.title,
            status: f.status,
            hint: f.action,
            path: `/configuration-checks?service=${snapshot.service}`,
          }));
        return [...kpiItems, ...postureItems];
      })
      .sort((a, b) => Number(b.status === 'cr') - Number(a.status === 'cr')),
  [snaps]);

  const coverage = overviewCoverage(snaps, exchange.data, exchange.failed);

  const visibleAttention = showAllFindings ? allAttention : allAttention.slice(0, 8);

  const collectedAt = useMemo(() => {
    let latest: string | undefined;
    let latestTime = -Infinity;
    for (const snapshot of snaps) {
      if (!snapshot.collectedAt) continue;
      const t = Date.parse(snapshot.collectedAt);
      if (!Number.isNaN(t) && t > latestTime) {
        latestTime = t;
        latest = snapshot.collectedAt;
      }
    }
    return latest;
  }, [snaps]);

  const sortedSnapshots = useMemo(
    () => [...snaps].sort(compareSnapshots),
    [snaps],
  );

  return (
    <div className="dashboard-page">
      <Header
        title="Overview"
        at={collectedAt}
        onRefresh={() => refresh.mutate()}
        busy={refresh.isPending || snaps.some((snapshot) => snapshot.pending)}
      />

      {refresh.error && (
        <StatePanel
          state="failed"
          title="Refresh could not be started"
          description={(refresh.error as Error).message}
        />
      )}

      {!q.error && insights.length > 0 && (
        <section className="insight-stack" aria-label="Correlated insights">
          {insights.map((insight) => {
            const target =
              insight.path ??
              (insight.services.length === 1 ? `/${insight.services[0]}` : '/insights');
            return (
              <Link
                key={insight.id}
                to={target}
                className={`card insight-banner insight-banner-link ${KPI_TONE[insight.severity]}`}
                title={insight.detail}
              >
                <div className="insight-banner-head">
                  <StatusChip s={insight.severity} />
                  <strong>{insight.title}</strong>
                </div>
                <ArrowRight size={15} className="insight-banner-arrow" aria-hidden="true" />
              </Link>
            );
          })}
        </section>
      )}

      {q.isLoading && (
        <section className="section-block" aria-busy="true" aria-label="Loading services">
          <div className="job-grid">
            {SERVICES.map((service) => (
              <div className="card job-card job-card-skeleton" key={service.key} />
            ))}
          </div>
        </section>
      )}

      {q.error && (
        <StatePanel
          state="failed"
          title="Overview unavailable"
          description={(q.error as Error).message}
          action={
            <button
              className="button secondary"
              type="button"
              onClick={() => q.refetch()}
            >
              Try again
            </button>
          }
        />
      )}

      {!q.isLoading && !q.error && (
        <>
          <section className="section-block" id="overview-services" aria-label="Microsoft 365 services">
            <div className="job-grid">
              {sortedSnapshots.map((snapshot) => (
                <ServiceJobCard key={snapshot.service} snapshot={snapshot} exchange={exchange} />
              ))}
            </div>

            {snaps.length === 0 && (
              <StatePanel
                state="empty"
                title="No service data yet"
                description="Service snapshots will appear here after collection."
              />
            )}
          </section>

          <section className="section-block">
            <div className="section-heading">
              <div>
                <h2 className="section-title">Open findings</h2>
                <p className="caption">
                  Ranked by severity across connected services
                </p>
              </div>
              <span className="caption">
                {allAttention.length > 8 && !showAllFindings
                  ? `Showing 8 of ${allAttention.length}`
                  : `${allAttention.length} ${allAttention.length === 1 ? 'item' : 'items'}`}
              </span>
            </div>

            <div className="card attention-card">
              {allAttention.length === 0 ? (
                <div className={`all-clear${coverage === 'clear' ? '' : ' all-clear--unproven'}`}>
                  {coverage === 'clear'
                    ? <CheckCircle2 size={22} aria-hidden="true" />
                    : <CircleHelp size={22} aria-hidden="true" />}
                  <div>
                    <strong>
                      {coverage === 'clear' ? 'All clear'
                        : coverage === 'partial' ? 'No findings in the available data'
                          : coverage === 'checks' ? 'Configuration checks need review'
                            : 'Current status unknown'}
                    </strong>
                    <p className="caption">
                      {coverage === 'clear' ? 'No critical or warning findings from active collectors.'
                        : coverage === 'partial' ? 'Some measurements or checks have no result or are still being calibrated. Open a service to see why.'
                          : coverage === 'checks' ? <>Nothing else was found. <Link className="text-link" to="/configuration-checks?service=exchange">Open the Exchange checks</Link></>
                            : 'Data for one or more services is out of date, unavailable or still being collected. Refresh before relying on this page.'}
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="attention-list">
                    {visibleAttention.map(({ id, snapshot, title, status, hint, path }) => (
                      <article
                        className="attention-item"
                        key={id}
                      >
                        <span className="attention-service-logo" aria-hidden="true">
                          <ServiceLogo service={snapshot.service} size={36} />
                        </span>
                        <div className="attention-content">
                          <div className="attention-title">
                            <strong>{label(snapshot.service)}: {title}</strong>
                            <StatusChip s={status}>{STATUS_LABEL[status]}</StatusChip>
                          </div>
                          <p>{hint}</p>
                        </div>
                        <Link
                          className="text-link"
                          to={path}
                          aria-label={`View ${label(snapshot.service)}: ${title}`}
                        >
                          View <ArrowRight size={15} aria-hidden="true" />
                        </Link>
                      </article>
                    ))}
                  </div>
                  {allAttention.length > 8 && (
                    <div className="attention-footer">
                      <button
                        type="button"
                        className="button secondary"
                        aria-expanded={showAllFindings}
                        onClick={() => setShowAllFindings((prev) => !prev)}
                      >
                        {showAllFindings ? 'Show fewer' : `Show all (${allAttention.length})`}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function selectOverviewKpis(kpis: Kpi[]): Kpi[] {
  const seen = new Set<Kpi>();
  const picked: Kpi[] = [];
  const add = (list: Kpi[]) => {
    for (const kpi of list) {
      if (picked.length >= 3) break;
      if (!seen.has(kpi)) {
        seen.add(kpi);
        picked.push(kpi);
      }
    }
  };
  add(kpis.filter((kpi) => kpi.status === 'cr'));
  add(kpis.filter((kpi) => kpi.status === 'wn'));
  add(kpis.filter((kpi) => kpi.overview === true));
  add(kpis);
  return picked;
}

function ServiceJobCard({ snapshot, exchange }: { snapshot: ServiceSnapshot; exchange: ExchangeState }) {
  const { unavailable, status, statusLabel, waiting, failed } = snapshotState(snapshot, exchange);
  const displayKpis: (Kpi | null)[] = unavailable
    ? [null, null, null]
    : [...selectOverviewKpis(snapshot.kpis), null, null, null].slice(0, 3);
  const servicePath = `/${snapshot.service}`;

  return (
    <article
      className={`card job-card job-card--${unavailable ? 'pending' : status}`}
    >
      <div className="job-card-header">
        <Link className="job-card-identity" to={servicePath}>
          <ServiceLogo service={snapshot.service} size={30} />
          <div className="job-card-identity-text">
            <h3 className="job-card-title">{label(snapshot.service)}</h3>
          </div>
        </Link>
        <div className="job-card-status">
          <StatusChip s={unavailable ? 'in' : status}>{statusLabel}</StatusChip>
        </div>
      </div>

      {unavailable && (
        <div className="job-card-body">
          <p className="job-card-message">
            {waiting
              ? 'Collecting data from Microsoft 365…'
              : failed
                ? 'Collection failed. Open the service for details.'
                : 'A collector is not available yet.'}
          </p>
        </div>
      )}

      <div className="job-card-metrics">
        {displayKpis.map((kpi, index) => {
          const key = kpi?.label ?? `placeholder-${index}`;
          if (!kpi) {
            return (
              <div className="job-metric job-metric-static" key={key} aria-hidden>
                <strong className="job-metric-value job-metric-placeholder">—</strong>
                <span className="job-metric-label job-metric-placeholder">—</span>
              </div>
            );
          }

          const metricLabel = kpi.activityCounts ? `${kpi.label} (90d)` : kpi.label;
          const tone = KPI_TONE[kpi.status];
          const isCompactValue = kpi.value.trim().length >= 5;

          return (
            <Link
              className="job-metric job-metric-link"
              key={key}
              to={`${servicePath}#${kpiAnchorId(kpi.label)}`}
              aria-label={`${label(snapshot.service)}: ${metricLabel}, ${kpi.value}. ${kpi.hint}`}
              title={`${metricLabel}: ${kpi.hint}`}
            >
              <strong
                className={`job-metric-value ${tone}${isCompactValue ? ' job-metric-value--compact' : ''}`}
              >
                {kpi.value}
              </strong>
              <span className="job-metric-label">{metricLabel}</span>
            </Link>
          );
        })}
      </div>
    </article>
  );
}