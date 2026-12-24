import { useMemo, useState } from 'react';
import {
  SERVICES,
  type Kpi,
  type ServiceSnapshot,
} from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { dashboardClient } from '../data/client';
import { serviceStatus } from '../components/Posture';
import { ServiceLogo } from '../components/ServiceLogo';
import {
  Header, KPI_TONE, StatusChip, STATUS_LABEL, StatePanel, kpiAnchorId,
} from '../components';

const label = (key: string) =>
  SERVICES.find((service) => service.key === key)?.label ?? key;

function snapshotState(snapshot: ServiceSnapshot) {
  const waiting = !!snapshot.pending && !snapshot.kpis.length;
  const failed = !!snapshot.error;
  const planned = !!snapshot.notImplemented;
  const unavailable = waiting || failed || planned;
  const status = unavailable ? 'in' : serviceStatus(snapshot);
  const statusLabel = waiting
    ? 'Collecting'
    : failed
      ? 'Error'
      : planned
        ? 'Planned'
        : STATUS_LABEL[status];

  return { waiting, failed, planned, unavailable, status, statusLabel };
}

function severityRank(snapshot: ServiceSnapshot): number {
  const { unavailable, failed, waiting, planned, status } = snapshotState(snapshot);
  if (!unavailable) {
    if (status === 'cr') return 0;
    if (status === 'wn') return 10;
    if (status === 'ok') return 20;
    return 30;
  }
  if (failed) return 5;
  if (waiting) return 40;
  if (planned) return 50;
  return 45;
}

function compareSnapshots(a: ServiceSnapshot, b: ServiceSnapshot) {
  const byRank = severityRank(a) - severityRank(b);
  if (byRank !== 0) return byRank;
  return label(a.service).localeCompare(label(b.service));
}

const EMPTY_SNAPS: ServiceSnapshot[] = [];

function issueSummary(snapshot: ServiceSnapshot) {
  const indicators = [...snapshot.kpis, ...(snapshot.posture ?? [])];
  const critical = indicators.filter((kpi) => kpi.status === 'cr').length;
  const warning = indicators.filter((kpi) => kpi.status === 'wn').length;
  if (critical > 0 && warning > 0) {
    return `${critical} critical, ${warning} to review`;
  }
  if (critical > 0) {
    return `${critical} critical finding${critical === 1 ? '' : 's'}`;
  }
  if (warning > 0) {
    return `${warning} finding${warning === 1 ? '' : 's'} to review`;
  }
  return null;
}

export default function Overview() {
  const qc = useQueryClient();
  const [showAllFindings, setShowAllFindings] = useState(false);

  const q = useQuery({
    queryKey: ['overview'],
    queryFn: () => dashboardClient.getOverview(),
    refetchInterval: (query) =>
      query.state.data?.services?.some((snapshot) => snapshot.pending) ? 4000 :
        query.state.data?.services?.some((snapshot) => snapshot.findings?.length || snapshot.posture?.length) ? 60_000 : false,
  });

  const refresh = useMutation({
    mutationFn: () => dashboardClient.refreshAll(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['overview'] }),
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
          .filter((f) => f.status === 'cr' || f.status === 'wn')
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
          {insights.map((insight) => (
            <article key={insight.id} className={`card insight-banner ${KPI_TONE[insight.severity]}`}>
              <div className="insight-banner-head">
                <StatusChip s={insight.severity} />
                <strong>{insight.title}</strong>
              </div>
              <p>{insight.detail}</p>
            </article>
          ))}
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
                <ServiceJobCard key={snapshot.service} snapshot={snapshot} />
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
                <div className="all-clear">
                  <CheckCircle2 size={22} />
                  <div>
                    <strong>All clear</strong>
                    <p className="caption">
                      No critical or warning findings from active collectors.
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

function ServiceJobCard({ snapshot }: { snapshot: ServiceSnapshot }) {
  const { unavailable, status, statusLabel, waiting, failed } = snapshotState(snapshot);
  const issues = !unavailable ? issueSummary(snapshot) : null;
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
          <ServiceLogo service={snapshot.service} size={34} />
          <div className="job-card-identity-text">
            <h3 className="job-card-title">{label(snapshot.service)}</h3>
          </div>
        </Link>
        <div className="job-card-status">
          <StatusChip s={unavailable ? 'in' : status}>{statusLabel}</StatusChip>
        </div>
      </div>

      {(issues || unavailable) && (
        <div className="job-card-body">
          {issues && (
            <p className="job-card-issues">{issues}</p>
          )}

          {unavailable && (
            <p className="job-card-message">
              {waiting
                ? 'Collecting data from Microsoft 365…'
                : failed
                  ? 'Collection failed. Open the service for details.'
                  : 'A collector is not available yet.'}
            </p>
          )}
        </div>
      )}

      <div className="job-card-metrics">
        {displayKpis.map((kpi, index) => {
          const key = kpi?.label ?? `placeholder-${index}`;
          if (!kpi) {
            return (
              <div className="job-metric job-metric-static" key={key} aria-hidden>
                <span className="job-metric-label job-metric-placeholder">—</span>
                <strong className="job-metric-value job-metric-placeholder">—</strong>
              </div>
            );
          }

          const metricLabel = kpi.activityCounts ? `${kpi.label} (90d)` : kpi.label;
          return (
            <Link
              className="job-metric job-metric-link"
              key={key}
              to={`${servicePath}#${kpiAnchorId(kpi.label)}`}
              aria-label={`${label(snapshot.service)}: ${metricLabel}, ${kpi.value}. ${kpi.hint}`}
              title={`${metricLabel}: ${kpi.hint}`}
            >
              <span className="job-metric-label">{metricLabel}</span>
              <strong className={`job-metric-value ${KPI_TONE[kpi.status]}`}>{kpi.value}</strong>
            </Link>
          );
        })}
      </div>
    </article>
  );
}