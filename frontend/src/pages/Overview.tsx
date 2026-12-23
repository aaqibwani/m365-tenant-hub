import { useMemo, useRef, useState, type ReactNode } from 'react';
import {
  SERVICES,
  type Kpi,
  type ServiceSnapshot,
} from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, AlertCircle, AlertTriangle, CheckCircle2, LoaderCircle, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { dashboardClient } from '../data/client';
import { GraphEvidence } from '../components/GraphEvidence';
import { PostureSummary, serviceStatus } from '../components/Posture';
import { ServiceLogo, serviceMeta } from '../components/ServiceLogo';
import {
  Header, KPI_TONE, Pill, StatCard, STATUS_LABEL, StatePanel, kpiAnchorId,
} from '../components';

type GridFilter = 'all' | 'attention' | 'critical' | 'warning' | 'healthy' | 'collecting';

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
const relativeTimeFormatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

function formatRelativeTime(iso?: string) {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const sec = Math.round((then - Date.now()) / 1000);
  const absSec = Math.abs(sec);
  if (absSec < 60) return relativeTimeFormatter.format(Math.round(sec), 'second');
  const min = Math.round(sec / 60);
  if (Math.abs(min) < 60) return relativeTimeFormatter.format(min, 'minute');
  const hr = Math.round(min / 60);
  if (Math.abs(hr) < 48) return relativeTimeFormatter.format(hr, 'hour');
  return relativeTimeFormatter.format(Math.round(hr / 24), 'day');
}

function matchesFilter(snapshot: ServiceSnapshot, filter: GridFilter) {
  if (filter === 'all') return true;
  const { status, waiting, failed, planned } = snapshotState(snapshot);
  if (filter === 'collecting') return waiting;
  if (filter === 'critical') return !waiting && !failed && !planned && status === 'cr';
  if (filter === 'warning') return !waiting && !failed && !planned && status === 'wn';
  if (filter === 'healthy') return !waiting && !failed && !planned && status === 'ok';
  if (filter === 'attention') return failed || (!waiting && !planned && (status === 'cr' || status === 'wn'));
  return true;
}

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
  const [gridFilter, setGridFilter] = useState<GridFilter>('all');
  const servicesSectionRef = useRef<HTMLElement>(null);

  const focusServices = (filter: GridFilter) => {
    setGridFilter(filter);
    requestAnimationFrame(() => {
      servicesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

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

  const attention = useMemo(() =>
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
            path: `/${snapshot.service}#configuration`,
          }));
        return [...kpiItems, ...postureItems];
      })
      .sort((a, b) => Number(b.status === 'cr') - Number(a.status === 'cr'))
      .slice(0, 8),
  [snaps]);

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

  const serviceStats = useMemo(() => {
    let criticalServices = 0;
    let warningServices = 0;
    let healthyServices = 0;
    let collectingCount = 0;
    let evaluatedServices = 0;

    for (const snapshot of snaps) {
      const { status, waiting, failed, planned } = snapshotState(snapshot);
      if (waiting) collectingCount += 1;
      if (failed || planned || waiting) continue;
      evaluatedServices += 1;
      if (status === 'cr') criticalServices += 1;
      else if (status === 'wn') warningServices += 1;
      else if (status === 'ok') healthyServices += 1;
    }

    return { criticalServices, warningServices, healthyServices, collectingCount, evaluatedServices };
  }, [snaps]);

  const filteredSnapshots = useMemo(
    () =>
      snaps
        .filter((snapshot) => matchesFilter(snapshot, gridFilter))
        .sort(compareSnapshots),
    [snaps, gridFilter],
  );

  const visibleCount = filteredSnapshots.length;

  return (
    <div className="dashboard-page">
      <Header
        title="Overview"
        desc="Monitor the health and configuration of your Microsoft 365 tenant."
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
              <strong>{insight.title}</strong>
              <p>{insight.detail}</p>
            </article>
          ))}
        </section>
      )}

      {!q.error && <PostureSummary snapshots={snaps} />}
      {!q.error && <GraphEvidence snapshots={snaps} overview />}

      {q.isLoading && (
        <>
          <div className="stat-grid" aria-hidden>
            {[0, 1, 2, 3].map((key) => (
              <article className="card stat-card" key={key}>
                <div className="skeleton stat-skeleton-icon" />
                <div className="stat-body">
                  <div className="skeleton short" />
                  <div className="skeleton" />
                </div>
              </article>
            ))}
          </div>
          <section className="section-block" aria-busy="true" aria-label="Loading services">
            <div className="job-grid">
              {SERVICES.map((service) => (
                <div className="card job-card job-card-skeleton" key={service.key} />
              ))}
            </div>
          </section>
        </>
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
          <section className="stat-grid" aria-label="Tenant summary">
            <StatCard
              label="Action needed"
              value={serviceStats.criticalServices}
              hint="Services with a critical overall status"
              tone="tone-danger"
              icon={<AlertTriangle size={22} />}
              active={gridFilter === 'critical'}
              onClick={() => focusServices('critical')}
            />
            <StatCard
              label="Review"
              value={serviceStats.warningServices}
              hint="Services with warnings to triage"
              tone="tone-warning"
              icon={<AlertCircle size={22} />}
              active={gridFilter === 'warning'}
              onClick={() => focusServices('warning')}
            />
            <StatCard
              label="Healthy services"
              value={serviceStats.healthyServices}
              hint={`of ${snaps.length} connected workloads`}
              tone="tone-success"
              icon={<ShieldCheck size={22} />}
              active={gridFilter === 'healthy'}
              onClick={() => focusServices('healthy')}
            />
            <StatCard
              label="Collecting"
              value={serviceStats.collectingCount}
              hint="Snapshots still in progress"
              tone="tone-primary"
              icon={<LoaderCircle size={22} className={serviceStats.collectingCount ? 'spin' : ''} />}
              active={gridFilter === 'collecting'}
              onClick={() => focusServices('collecting')}
            />
          </section>

          <section className="section-block" ref={servicesSectionRef} id="overview-services">
            <div className="section-heading section-heading-wrap">
              <div>
                <h2 className="section-title">Microsoft 365 services</h2>
                <p className="caption">
                  Sorted with issues first — open a service or a metric for details
                </p>
              </div>
              <div className="section-tools">
                <div className="filter-chips" role="group" aria-label="Filter services">
                  <FilterChip
                    active={gridFilter === 'all'}
                    onClick={() => setGridFilter('all')}
                  >
                    All ({snaps.length})
                  </FilterChip>
                  <FilterChip
                    active={gridFilter === 'attention' || gridFilter === 'critical' || gridFilter === 'warning'}
                    onClick={() => setGridFilter('attention')}
                  >
                    Needs attention
                  </FilterChip>
                  <FilterChip
                    active={gridFilter === 'healthy'}
                    onClick={() => setGridFilter('healthy')}
                  >
                    Healthy
                  </FilterChip>
                </div>
                <span className="caption">{visibleCount} shown</span>
              </div>
            </div>

            {filteredSnapshots.length === 0 && snaps.length > 0 && (
              <StatePanel
                state="empty"
                title="No services match this filter"
                description="Try another filter or show all services."
                action={
                  <button type="button" className="button secondary" onClick={() => setGridFilter('all')}>
                    Show all
                  </button>
                }
              />
            )}

            <div className="job-grid">
              {filteredSnapshots.map((snapshot) => (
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
                <h2 className="section-title">Prioritized actions</h2>
                <p className="caption">
                  Issues ranked by severity across your tenant
                </p>
              </div>
              <span className="caption">
                {attention.length} items
              </span>
            </div>

            <div className="card attention-card">
              {attention.length === 0 ? (
                <div className="all-clear">
                  <CheckCircle2 size={22} />
                  <div>
                    <strong>No actions require attention</strong>
                    <p className="caption">
                      No critical or warning findings were reported by the available collectors.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="attention-list">
                  {attention.map(({ id, snapshot, title, status, hint, path }) => (
                    <article
                      className="attention-item"
                      key={id}
                    >
                      <Link
                        className="attention-service-logo"
                        to={path}
                        aria-label={label(snapshot.service)}
                      >
                        <ServiceLogo service={snapshot.service} size={36} />
                      </Link>
                      <div className="attention-content">
                        <div className="attention-title">
                          <strong>{label(snapshot.service)}: {title}</strong>
                          <Pill s={status}>{STATUS_LABEL[status]}</Pill>
                        </div>
                        <p>{hint}</p>
                      </div>
                      <Link
                        className="text-link"
                        to={path}
                        aria-label={`View ${label(snapshot.service)}`}
                      >
                        View <ArrowRight size={15} aria-hidden="true" />
                      </Link>
                    </article>
                  ))}
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`filter-chip${active ? ' active' : ''}`}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function ServiceJobCard({ snapshot }: { snapshot: ServiceSnapshot }) {
  const { unavailable, status, statusLabel, waiting, failed, planned } = snapshotState(snapshot);
  const { group } = serviceMeta(snapshot.service);
  const updated = formatRelativeTime(snapshot.collectedAt);
  const issues = !unavailable ? issueSummary(snapshot) : null;
  const displayKpis: (Kpi | null)[] = unavailable
    ? [null, null, null]
    : [...snapshot.kpis.slice(0, 3), null, null, null].slice(0, 3);
  const servicePath = `/${snapshot.service}`;

  return (
    <article
      className={`card job-card job-card--${unavailable ? 'pending' : status}`}
    >
      <div className="job-card-header">
        <Link className="job-card-identity" to={servicePath}>
          <ServiceLogo service={snapshot.service} size={44} />
          <div className="job-card-identity-text">
            <h3 className="job-card-title">{label(snapshot.service)}</h3>
            <p className="job-card-group">{group}</p>
          </div>
        </Link>
        <div className="job-card-status">
          <Pill s={unavailable ? 'in' : status}>{statusLabel}</Pill>
        </div>
      </div>

      <div className="job-card-body">
        {updated && (
          <p className="job-card-updated">Updated {updated}</p>
        )}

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