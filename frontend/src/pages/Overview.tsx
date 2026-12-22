import { SERVICES, type ServiceSnapshot } from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, AlertCircle, CheckCircle2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { dashboardClient } from '../data/client';
import {
  Header, Pill, STATUS_LABEL, StatePanel, worst,
} from '../components';

const label = (key: string) =>
  SERVICES.find((service) => service.key === key)?.label ?? key;

export default function Overview() {
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ['overview'],
    queryFn: () => dashboardClient.getOverview(),
    refetchInterval: (query) =>
      query.state.data?.some((snapshot) => snapshot.pending) ? 4000 : false,
  });

  const refresh = useMutation({
    mutationFn: () => dashboardClient.refreshAll(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['overview'] }),
  });

  const snaps = q.data ?? [];

  const attention = snaps
    .flatMap((snapshot) =>
      snapshot.kpis
        .filter((kpi) => kpi.status === 'cr' || kpi.status === 'wn')
        .map((kpi) => ({ snapshot, kpi })),
    )
    .sort(
      (a, b) =>
        Number(b.kpi.status === 'cr') - Number(a.kpi.status === 'cr'),
    )
    .slice(0, 8);

  const collectedAt = snaps.find((snapshot) => snapshot.collectedAt)?.collectedAt;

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

      {q.isLoading && (
        <StatePanel state="loading" />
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
          <section className="section-block">
            <div className="section-heading">
              <div>
                <h2>Services</h2>
                <p className="caption">
                  Health and collection status across connected workloads
                </p>
              </div>
              <span className="caption">{snaps.length} services</span>
            </div>

            <div className="service-grid">
              {snaps.map((snapshot) => {
                const waiting = !!snapshot.pending && !snapshot.kpis.length;
                const failed = !!snapshot.error;
                const planned = !!snapshot.notImplemented;
                const unavailable = waiting || failed || planned;
                const status = unavailable ? 'in' : worst(snapshot.kpis);

                return (
                  <article className="card service-card" key={snapshot.service}>
                    <div className="service-card-top">
                      <div>
                        <h3>{label(snapshot.service)}</h3>
                        <span className="caption">
                          {snapshot.service}
                        </span>
                      </div>
                      <Pill s={status}>
                        {waiting
                          ? 'Collecting'
                          : failed
                            ? 'Error'
                            : planned
                              ? 'Planned'
                              : STATUS_LABEL[status]}
                      </Pill>
                    </div>

                    {unavailable ? (
                      <p className="service-card-message">
                        {waiting
                          ? 'Collecting data from Microsoft 365…'
                          : failed
                            ? 'Collection failed. Open this service for details.'
                            : 'A collector is not available yet.'}
                      </p>
                    ) : (
                      <div className="service-metrics">
                        {snapshot.kpis.slice(0, 3).map((kpi) => (
                          <div className="service-metric" key={kpi.label}>
                            <strong>{kpi.value}</strong>
                            <span>{kpi.label}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <Link className="service-card-link" to={`/${snapshot.service}`}>
                      View service <ArrowRight size={15} />
                    </Link>
                  </article>
                );
              })}
            </div>

            {snaps.length === 0 && !q.isLoading && (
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
                <h2>Prioritized actions</h2>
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
                      No critical or warning KPIs were reported by the available collectors.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="attention-list">
                  {attention.map(({ snapshot, kpi }) => (
                    <article
                      className="attention-item"
                      key={`${snapshot.service}-${kpi.label}`}
                    >
                      <div className="attention-icon">
                        <AlertCircle size={18} />
                      </div>
                      <div className="attention-content">
                        <div className="attention-title">
                          <strong>{label(snapshot.service)}: {kpi.label}</strong>
                          <Pill s={kpi.status}>{STATUS_LABEL[kpi.status]}</Pill>
                        </div>
                        <p>{kpi.hint}</p>
                      </div>
                      <Link
                        className="text-link"
                        to={`/${snapshot.service}`}
                        aria-label={`View ${label(snapshot.service)}`}
                      >
                        View <ArrowRight size={15} />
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
