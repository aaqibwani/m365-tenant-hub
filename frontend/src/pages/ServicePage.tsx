import { useEffect, useState } from 'react';
import { ACTIVITY_WINDOWS, SERVICES, type ActivityDays, type Kpi, type ServiceKey } from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { dashboardClient, getConsentInfo } from '../data/client';
import { safeConsentUrl } from '../msal';
import { DeliveryLookup } from '../components/DeliveryLookup';
import { GraphEvidence } from '../components/GraphEvidence';
import { Posture, serviceStatus } from '../components/Posture';
import {
  Header, KpiCard, Table, StatePanel, Pill,
} from '../components';

function ServiceOverview({ metrics }: { metrics: Kpi[] }) {
  const [days, setDays] = useState<ActivityDays>(90);
  return (
    <section className="section-block">
      <div className="section-heading section-heading-wrap">
        <h2>Service overview</h2>
        {metrics.some(k => k.activityCounts) && (
          <div className="filter-chips" role="group" aria-label="Activity window">
            {ACTIVITY_WINDOWS.map(windowDays => (
              <button
                key={windowDays}
                type="button"
                className={`filter-chip${days === windowDays ? ' active' : ''}`}
                aria-pressed={days === windowDays}
                onClick={() => setDays(windowDays)}
              >
                {windowDays} days
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="kpi-grid service-overview" aria-live="polite">
        {metrics.map(k => (
          <KpiCard key={k.label} k={k.activityCounts
            ? { ...k, value: String(k.activityCounts[days]), statusText: `${days} days` }
            : k} />
        ))}
      </div>
    </section>
  );
}

export default function ServicePage() {
  const { key = '' } = useParams();
  const { hash } = useLocation();
  const svc = SERVICES.find((service) => service.key === key);
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ['service', key],
    queryFn: () => dashboardClient.getService(svc!.key),
    enabled: !!svc,
    refetchInterval: (query) =>
      query.state.data?.pending ? 4000 : query.state.data?.findings?.length || query.state.data?.posture?.length ? 60_000 : false,
  });

  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => getConsentInfo(),
    enabled: !!svc && !!q.data?.error,
  });

  const refresh = useMutation({
    mutationFn: (serviceKey: ServiceKey) => dashboardClient.refreshService(serviceKey),
    onSuccess: (_data, serviceKey) => {
      qc.invalidateQueries({ queryKey: ['service', serviceKey] });
    },
  });
  const { reset: resetRefresh } = refresh;

  useEffect(() => {
    resetRefresh();
  }, [key, resetRefresh]);

  useEffect(() => {
    if (!hash.startsWith('#kpi-') || q.isLoading || !q.data) return;
    const target = document.getElementById(hash.slice(1));
    target?.scrollIntoView({ block: 'start' });
  }, [hash, q.isLoading, q.data]);

  if (!svc) {
    return (
      <StatePanel
        state="empty"
        title="Service not found"
        description="The requested service does not exist in the service registry."
        action={<Link className="text-link" to="/">Back to overview</Link>}
      />
    );
  }

  const snapshot = q.data;
  const overview = snapshot?.kpis.filter(k => k.overview) ?? [];
  const indicators = snapshot?.kpis.filter(k => !k.overview) ?? [];
  const waiting = !!snapshot?.pending && !snapshot.kpis.length;
  const consentUrl = safeConsentUrl(me.data?.consentUrl);
  const status = snapshot
    ? snapshot.error || snapshot.notImplemented || waiting
      ? 'in'
      : serviceStatus(snapshot)
    : 'in';

  return (
    <div className="dashboard-page">
      <Link className="back-link" to="/">
        <ArrowLeft size={16} aria-hidden="true" /> Overview
      </Link>

      <Header
        title={svc.label}
        desc="Service health, configuration and operational insights."
        at={snapshot?.collectedAt || undefined}
        onRefresh={() => refresh.mutate(svc.key)}
        busy={refresh.isPending || !!snapshot?.pending}
      />

      {snapshot && !snapshot.pending && !snapshot.error && !snapshot.notImplemented && (
        <div className="service-summary">
          <Pill s={status} />
          <span className="caption">
            {snapshot.kpis.length} indicators reported by this collector
          </span>
        </div>
      )}

      {refresh.error && (
        <StatePanel
          state="failed"
          title="Refresh failed"
          description={(refresh.error as Error).message}
        />
      )}

      {q.isLoading && <StatePanel state="loading" />}

      {q.error && (
        <StatePanel
          state="failed"
          title="Could not load service data"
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

      {snapshot?.error && (
        <StatePanel
          state="failed"
          title="Collection failed"
          description={snapshot.error}
          action={
            consentUrl ? (
              <a
                className="button secondary"
                href={consentUrl}
                target="_blank"
                rel="noreferrer"
              >
                Review admin consent <ExternalLink size={15} aria-hidden="true" />
              </a>
            ) : undefined
          }
        />
      )}

      {snapshot?.notImplemented && (
        <StatePanel
          state="unsupported"
          title="Collector not implemented"
          description={`There is no data collector for ${svc.label} yet.`}
        />
      )}

      {waiting && <StatePanel state="loading" />}

      {!q.error && !snapshot?.error && !snapshot?.notImplemented && overview.length > 0 && (
        <ServiceOverview key={svc.key} metrics={overview} />
      )}
      {!q.error && svc.key === 'exchange' && snapshot?.deliveryLookup && <DeliveryLookup />}
      {!q.error && !!snapshot?.posture?.length && <Posture key={svc.key} findings={snapshot.posture} />}
      {!q.error && snapshot && <GraphEvidence snapshots={[snapshot]} />}

      {snapshot && !snapshot.error && !snapshot.notImplemented && !waiting && (
        <>
          <section className="section-block">
            <div className="section-heading">
              <div>
                <h2>Key indicators</h2>
                <p className="caption">
                  Current metrics reported by Microsoft 365
                </p>
              </div>
            </div>

            {indicators.length ? (
              <div className="kpi-grid">
                {indicators.map((kpi) => (
                  <KpiCard key={kpi.label} k={kpi} />
                ))}
              </div>
            ) : (
              <StatePanel
                state="empty"
                title="No indicators available"
                description="This collection did not return any KPI values."
              />
            )}
          </section>

          {snapshot.tables.length > 0 && (
            <section className="section-block">
              <div className="section-heading">
                <div>
                  <h2>Details</h2>
                  <p className="caption">
                    Records and findings returned by the collector
                  </p>
                </div>
              </div>

              <div className="data-table-grid">
                {snapshot.tables.map((table) => (
                  <Table key={`${svc.key}-${table.title}`} t={table} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
