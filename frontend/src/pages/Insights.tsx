import { SERVICES, coveredByKpi, findingsCoverage, type ServiceKey, type Status } from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Header, StatusChip, StatePanel, STATUS_LABEL, kpiAnchorId } from '../components';
import { ServiceLogo } from '../components/ServiceLogo';
import { dashboardClient } from '../data/client';

type SeverityFilter = 'all' | 'cr' | 'wn' | 'other';
type Kind = 'Correlated' | 'Graph insight' | 'Posture' | 'Indicator';

interface UnifiedInsight {
  id: string;
  kind: Kind;
  status: Status;
  title: string;
  detail: string;
  action?: string;
  meta?: string;
  services: ServiceKey[];
  path: string;
}

const RANK: Record<Status, number> = { cr: 0, wn: 1, in: 2, ok: 3 };

const serviceLabel = (key: ServiceKey) =>
  SERVICES.find((s) => s.key === key)?.label ?? key;

export default function Insights() {
  const qc = useQueryClient();
  const [severity, setSeverity] = useState<SeverityFilter>('all');
  const [serviceFilter, setServiceFilter] = useState<'all' | ServiceKey>('all');
  const [search, setSearch] = useState('');

  const q = useQuery({
    queryKey: ['overview'],
    queryFn: () => dashboardClient.getOverview(),
    refetchInterval: (query) =>
      query.state.data?.services?.some((snapshot) => snapshot.pending) ? 4000 : false,
  });

  const refresh = useMutation({
    mutationFn: () => dashboardClient.refreshAll(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['overview'] }),
  });

  const allInsights = useMemo<UnifiedInsight[]>(() => {
    if (!q.data) return [];
    const list: UnifiedInsight[] = [];

    for (const ci of q.data.insights) {
      const primary = ci.services[0];
      list.push({
        id: `correlated:${ci.id}`,
        kind: 'Correlated',
        status: ci.severity,
        title: ci.title,
        detail: ci.detail,
        services: ci.services,
        path: primary ? `/${primary}` : '/',
      });
    }

    for (const snap of q.data.services) {
      if (snap.error || snap.notImplemented) continue;

      // An insight and its main KPI card say the same thing, so list it once and link to the card.
      const insightCards = new Set<string>();
      for (const f of snap.findings ?? []) {
        const ev = f.evidence;
        const card = f.kpis[0]?.label;
        if (card) insightCards.add(card);
        list.push({
          id: `finding:${snap.service}:${ev.id}`,
          kind: 'Graph insight',
          status: ev.status,
          title: ev.title,
          detail: ev.detail,
          action: ev.action,
          meta: `${ev.state} · Confidence: ${ev.confidence} · ${ev.coverage}`,
          services: [snap.service],
          path: card ? `/${snap.service}#${kpiAnchorId(card)}` : `/${snap.service}`,
        });
      }

      for (const p of snap.posture ?? []) {
        // The KPI below lists the same problem.
        if (coveredByKpi(p, snap)) continue;
        list.push({
          id: `posture:${snap.service}:${p.id}`,
          kind: 'Posture',
          status: p.status,
          title: p.title,
          detail: p.detail,
          action: p.action,
          meta: [p.coverage, p.refs.length ? `Refs: ${p.refs.join(', ')}` : ''].filter(Boolean).join(' · '),
          services: [snap.service],
          path: `/configuration-checks?service=${snap.service}`,
        });
      }

      for (const k of snap.kpis) {
        if ((k.status !== 'cr' && k.status !== 'wn') || insightCards.has(k.label)) continue;
        list.push({
          id: `kpi:${snap.service}:${k.label}`,
          kind: 'Indicator',
          status: k.status,
          title: `${k.label}: ${k.value}`,
          detail: k.hint,
          action: k.action,
          meta: k.statusText,
          services: [snap.service],
          path: `/${snap.service}#${kpiAnchorId(k.label)}`,
        });
      }
    }

    return list.sort((a, b) => RANK[a.status] - RANK[b.status]);
  }, [q.data]);

  const counts = useMemo(() => {
    let cr = 0;
    let wn = 0;
    let other = 0;
    for (const item of allInsights) {
      if (item.status === 'cr') cr++;
      else if (item.status === 'wn') wn++;
      else other++;
    }
    return { all: allInsights.length, cr, wn, other };
  }, [allInsights]);

  const activeServices = useMemo(() => {
    const present = new Set<ServiceKey>();
    for (const item of allInsights) {
      for (const s of item.services) present.add(s);
    }
    return SERVICES.filter((s) => present.has(s.key));
  }, [allInsights]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return allInsights.filter((item) => {
      if (severity === 'cr' && item.status !== 'cr') return false;
      if (severity === 'wn' && item.status !== 'wn') return false;
      if (severity === 'other' && (item.status === 'cr' || item.status === 'wn')) return false;
      if (serviceFilter !== 'all' && !item.services.includes(serviceFilter)) return false;
      if (!term) return true;
      return (
        item.title.toLowerCase().includes(term) ||
        item.detail.toLowerCase().includes(term) ||
        (item.action?.toLowerCase().includes(term) ?? false) ||
        (item.meta?.toLowerCase().includes(term) ?? false) ||
        item.kind.toLowerCase().includes(term) ||
        item.services.some((s) => serviceLabel(s).toLowerCase().includes(term))
      );
    });
  }, [allInsights, severity, serviceFilter, search]);

  const collectedAt = useMemo(() => {
    let latest: string | undefined;
    let latestTime = -Infinity;
    for (const snap of q.data?.services ?? []) {
      if (!snap.collectedAt) continue;
      const t = Date.parse(snap.collectedAt);
      if (!Number.isNaN(t) && t > latestTime) {
        latestTime = t;
        latest = snap.collectedAt;
      }
    }
    return latest;
  }, [q.data]);

  return (
    <div className="dashboard-page">
      <Link className="back-link" to="/">
        <ArrowLeft size={16} aria-hidden="true" /> Overview
      </Link>

      <Header
        title="Insights"
        at={collectedAt}
        onRefresh={() => refresh.mutate()}
        busy={refresh.isPending || q.isFetching || !!q.data?.services?.some((s) => s.pending)}
      />

      {refresh.error && (
        <StatePanel
          state="failed"
          title="Refresh could not be started"
          description={(refresh.error as Error).message}
        />
      )}

      <section className="card audit-controls" aria-label="Filter insights">
        <div className="audit-controls-row">
          <div className="filter-chips" role="group" aria-label="Filter by severity">
            {(
              [
                ['all', `All (${counts.all})`],
                ['cr', `Critical (${counts.cr})`],
                ['wn', `Warning (${counts.wn})`],
                ['other', `Info & healthy (${counts.other})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`filter-chip${severity === key ? ' active' : ''}`}
                aria-pressed={severity === key}
                onClick={() => setSeverity(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="search-field audit-search">
            <span className="vh">Search insights</span>
            <Search size={15} className="audit-search-icon" aria-hidden="true" />
            <input
              type="search"
              placeholder="Search findings, actions, or references…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        </div>

        {activeServices.length > 0 && (
          <div className="audit-controls-row">
            <div className="filter-chips" role="group" aria-label="Filter by service">
              <button
                type="button"
                className={`filter-chip${serviceFilter === 'all' ? ' active' : ''}`}
                aria-pressed={serviceFilter === 'all'}
                onClick={() => setServiceFilter('all')}
              >
                All services
              </button>
              {activeServices.map((svc) => (
                <button
                  key={svc.key}
                  type="button"
                  className={`filter-chip${serviceFilter === svc.key ? ' active' : ''}`}
                  aria-pressed={serviceFilter === svc.key}
                  onClick={() => setServiceFilter(svc.key)}
                >
                  {svc.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {q.isLoading && <StatePanel state="loading" />}

      {q.error && (
        <StatePanel
          state="failed"
          title="Could not load insights"
          description={(q.error as Error).message}
          action={
            <button className="button secondary" type="button" onClick={() => void q.refetch()}>
              Try again
            </button>
          }
        />
      )}

      {q.data && (
        filtered.length === 0 ? (
          <StatePanel
            state="empty"
            title="No insights match the current filter"
            description={
              allInsights.length === 0
                ? findingsCoverage(q.data.services) === 'clear'
                  ? 'The current data has no insights.'
                  : 'Some service data is out of date, unavailable or still being collected.'
                : 'Try adjusting the severity, service filter, or search term.'
            }
          />
        ) : (
          <section className="insights-list" aria-label="Gathered insights">
            {filtered.map((item) => (
              <article key={item.id} className="card insight-card">
                <div className="insight-card-head">
                  <div className="insight-card-title-row">
                    {item.services[0] && (
                      <Link
                        className="insight-service-logo"
                        to={`/${item.services[0]}`}
                        aria-label={serviceLabel(item.services[0])}
                      >
                        <ServiceLogo service={item.services[0]} size={20} />
                      </Link>
                    )}
                    <h3 className="insight-card-title">
                      <Link className="insight-card-title-link" to={item.path}>
                        {item.title}
                      </Link>
                    </h3>
                    <span className="audit-service-tag">
                      {item.services.map(serviceLabel).join(', ')}
                    </span>
                    <span className="caption">{item.kind}</span>
                  </div>
                  <StatusChip s={item.status}>{STATUS_LABEL[item.status]}</StatusChip>
                </div>
              </article>
            ))}
          </section>
        )
      )}
    </div>
  );
}
