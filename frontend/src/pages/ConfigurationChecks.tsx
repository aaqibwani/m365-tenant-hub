import { exchangeCheckRows, missingExchangeChecks, SERVICES, type PostureFinding, type ServiceKey } from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, ChevronRight, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Header, StatePanel, StatusChip, worst } from '../components';
import { CHECK_RANK, CheckRow } from '../components/Posture';
import { ServiceLogo } from '../components/ServiceLogo';
import { dashboardClient } from '../data/client';

type CheckFilter = 'all' | 'attention' | 'gaps' | 'healthy';

interface ServiceCheck extends PostureFinding {
  service: ServiceKey;
  /** Read from the Exchange configuration. Its details are on the Exchange page. */
  fromExchange?: true;
}

const serviceLabel = (key: ServiceKey) =>
  SERVICES.find((s) => s.key === key)?.label ?? key;

const MISSING_TEXT = {
  failed: 'They could not be loaded.',
  pending: 'They are still being collected.',
  notCollected: 'They have not been collected yet.',
  notConfigured: 'Connector, transport rule and forwarding checks are not set up for this tenant, so the results below do not cover them.',
};

const needsReview = (row: PostureFinding) => row.status === 'wn' || row.status === 'cr';

export default function ConfigurationChecks() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const paramService = searchParams.get('service');
  const serviceFilter: 'all' | ServiceKey = SERVICES.some((s) => s.key === paramService)
    ? (paramService as ServiceKey)
    : 'all';

  const [filter, setFilter] = useState<CheckFilter>('all');
  const [search, setSearch] = useState('');
  const [openServices, setOpenServices] = useState<Set<ServiceKey>>(
    () => (serviceFilter !== 'all' ? new Set([serviceFilter]) : new Set()),
  );

  useEffect(() => {
    if (serviceFilter === 'all') return;
    setOpenServices((prev) => (prev.has(serviceFilter) ? prev : new Set([...prev, serviceFilter])));
  }, [serviceFilter]);

  const toggleService = (svc: ServiceKey) => {
    setOpenServices((prev) => {
      const next = new Set(prev);
      if (next.has(svc)) next.delete(svc);
      else next.add(svc);
      return next;
    });
  };

  const q = useQuery({
    queryKey: ['overview'],
    queryFn: () => dashboardClient.getOverview(),
    refetchInterval: (query) =>
      query.state.data?.services?.some((snapshot) => snapshot.pending) ? 4000 : false,
  });

  // A separate request, so that a failure leaves the other checks on the page.
  const exchange = useQuery({
    queryKey: ['exchange-configuration'],
    queryFn: () => dashboardClient.getExchangeConfiguration(),
    refetchInterval: (query) => (query.state.data?.pending ? 4000 : 60_000),
  });
  const exchangeMissing = missingExchangeChecks(exchange.data, !!exchange.error);

  const refresh = useMutation({
    mutationFn: () => dashboardClient.refreshAll(),
    onSuccess: () => Promise.all([['overview'], ['exchange-configuration']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });

  const allChecks = useMemo<ServiceCheck[]>(() => {
    if (!q.data) return [];
    const list: ServiceCheck[] = [];
    for (const snap of q.data.services) {
      for (const finding of snap.posture ?? []) {
        list.push({ ...finding, service: snap.service });
      }
    }
    for (const finding of exchangeCheckRows(exchange.data)) list.push({ ...finding, service: 'exchange', fromExchange: true });
    return list.sort((a, b) => CHECK_RANK[a.status] - CHECK_RANK[b.status] || a.title.localeCompare(b.title));
  }, [q.data, exchange.data]);

  const counts = useMemo(() => {
    let attention = 0;
    let gaps = 0;
    let healthy = 0;
    for (const item of allChecks) {
      if (needsReview(item)) attention++;
      if (item.state !== 'ready') gaps++;
      if (item.status === 'ok' && item.state === 'ready') healthy++;
    }
    return { all: allChecks.length, attention, gaps, healthy };
  }, [allChecks]);

  const activeServices = useMemo(() => {
    const present = new Set(allChecks.map((c) => c.service));
    return SERVICES.filter((s) => present.has(s.key));
  }, [allChecks]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return allChecks.filter((f) => {
      if (filter === 'attention' && !needsReview(f)) return false;
      if (filter === 'gaps' && f.state === 'ready') return false;
      if (filter === 'healthy' && !(f.status === 'ok' && f.state === 'ready')) return false;
      if (serviceFilter !== 'all' && f.service !== serviceFilter) return false;
      if (!term) return true;
      return [
        f.title,
        f.detail,
        f.action,
        f.id,
        serviceLabel(f.service),
        ...f.refs,
        ...f.permissions,
      ]
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  }, [allChecks, filter, serviceFilter, search]);

  const grouped = useMemo(() => {
    const map = new Map<ServiceKey, ServiceCheck[]>();
    for (const item of filtered) {
      const list = map.get(item.service) ?? [];
      list.push(item);
      map.set(item.service, list);
    }
    return [...map.entries()]
      .map(([service, items]) => {
        const reviews = items.filter(needsReview);
        const unknown = items.some((r) => r.status === 'in') || (service === 'exchange' && (!exchange.data?.sections.length || !!exchange.error));
        const groupStatus = reviews.length ? worst(reviews) : unknown ? 'in' : 'ok';
        return { service, items, reviewCount: reviews.length, groupStatus };
      })
      .sort(
        (a, b) =>
          CHECK_RANK[a.groupStatus] - CHECK_RANK[b.groupStatus] ||
          serviceLabel(a.service).localeCompare(serviceLabel(b.service)),
      );
  }, [filtered, exchange.data, exchange.error]);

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

  const selectService = (svc: 'all' | ServiceKey) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (svc === 'all') next.delete('service');
      else next.set('service', svc);
      return next;
    }, { replace: true });
  };

  return (
    <div className="dashboard-page">
      <Link className="back-link" to="/">
        <ArrowLeft size={16} aria-hidden="true" /> Overview
      </Link>

      <Header
        title="Configuration checks"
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

      <section className="card audit-controls" aria-label="Filter configuration checks">
        <div className="audit-controls-row">
          <div className="filter-chips" role="group" aria-label="Filter by status">
            {(
              [
                ['all', `All (${counts.all})`],
                ['attention', `Needs attention (${counts.attention})`],
                ['gaps', `Data gaps (${counts.gaps})`],
                ['healthy', `Healthy (${counts.healthy})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`filter-chip${filter === key ? ' active' : ''}`}
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="search-field audit-search">
            <span className="vh">Search configuration checks</span>
            <Search size={15} className="audit-search-icon" aria-hidden="true" />
            <input
              type="search"
              placeholder="Find a check, test ID, or permission…"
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
                onClick={() => selectService('all')}
              >
                All services
              </button>
              {activeServices.map((svc) => (
                <button
                  key={svc.key}
                  type="button"
                  className={`filter-chip${serviceFilter === svc.key ? ' active' : ''}`}
                  aria-pressed={serviceFilter === svc.key}
                  onClick={() => selectService(svc.key)}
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
          title="Could not load configuration checks"
          description={(q.error as Error).message}
          action={
            <button className="button secondary" type="button" onClick={() => void q.refetch()}>
              Try again
            </button>
          }
        />
      )}

      {q.data && exchangeMissing && (serviceFilter === 'all' || serviceFilter === 'exchange') && (
        <StatePanel
          state={exchangeMissing === 'failed' ? 'failed' : exchangeMissing === 'notConfigured' ? 'unsupported' : 'empty'}
          title="Exchange configuration checks are missing"
          description={`${MISSING_TEXT[exchangeMissing]} The other checks are not affected.`}
          action={exchangeMissing === 'failed' ? (
            <button className="button secondary" type="button" onClick={() => void exchange.refetch()}>Try again</button>
          ) : exchangeMissing === 'notConfigured' ? (
            <Link className="text-link" to="/exchange?tab=configuration">Open the setup steps</Link>
          ) : undefined}
        />
      )}

      {q.data && (
        filtered.length === 0 ? (
          <StatePanel
            state="empty"
            title="No configuration checks match the current filter"
            description={
              allChecks.length === 0
                ? 'Configuration checks will appear after service snapshots are collected.'
                : 'Try adjusting the status, service filter, or search term.'
            }
            action={
              allChecks.length > 0 ? (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => {
                    setFilter('all');
                    selectService('all');
                    setSearch('');
                  }}
                >
                  Clear filters
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="insights-list">
            {grouped.map(({ service, items, reviewCount, groupStatus }) => {
              const isOpen = search.trim().length > 0 || openServices.has(service);
              return (
                <section key={service} className="card config-group" aria-label={`${serviceLabel(service)} configuration checks`}>
                  <button
                    type="button"
                    className="config-group-toggle"
                    aria-expanded={isOpen}
                    onClick={() => toggleService(service)}
                  >
                    <span className="insight-card-title-row">
                      {isOpen
                        ? <ChevronDown size={16} className="config-group-chevron" aria-hidden="true" />
                        : <ChevronRight size={16} className="config-group-chevron" aria-hidden="true" />}
                      <ServiceLogo service={service} size={22} />
                      <span className="config-group-name">{serviceLabel(service)}</span>
                      <span className="caption">
                        {items.length} {items.length === 1 ? 'check' : 'checks'}
                      </span>
                    </span>
                    <StatusChip s={groupStatus}>
                      {reviewCount ? `${reviewCount} to review` : undefined}
                    </StatusChip>
                  </button>

                  {isOpen && (
                    <div className="posture config-group-body">
                      {items.map((f) => (
                        <CheckRow
                          key={`${f.service}:${f.id}`} check={f}
                          link={f.fromExchange && <Link className="text-link" to="/exchange?tab=security">View details on the Exchange page</Link>}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )
      )}
    </div>
  );
}
