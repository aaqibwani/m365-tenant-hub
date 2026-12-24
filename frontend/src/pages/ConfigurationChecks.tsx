import { SERVICES, type PostureFinding, type ServiceKey } from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, ChevronRight, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { DataTable, Header, StatePanel, StatusChip, worst } from '../components';
import { ServiceLogo } from '../components/ServiceLogo';
import { dashboardClient } from '../data/client';

type CheckFilter = 'all' | 'attention' | 'gaps' | 'healthy';

interface ServiceCheck extends PostureFinding {
  service: ServiceKey;
}

const RANK = { cr: 0, wn: 1, in: 2, ok: 3 } as const;
const STATE_LABEL = {
  unavailable: 'Unavailable',
  incomplete: 'Incomplete',
  delayed: 'Out of date',
} as const;

const serviceLabel = (key: ServiceKey) =>
  SERVICES.find((s) => s.key === key)?.label ?? key;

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

  const refresh = useMutation({
    mutationFn: () => dashboardClient.refreshAll(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['overview'] }),
  });

  const allChecks = useMemo<ServiceCheck[]>(() => {
    if (!q.data) return [];
    const list: ServiceCheck[] = [];
    for (const snap of q.data.services) {
      for (const finding of snap.posture ?? []) {
        list.push({ ...finding, service: snap.service });
      }
    }
    return list.sort((a, b) => RANK[a.status] - RANK[b.status] || a.title.localeCompare(b.title));
  }, [q.data]);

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
        const unknown = items.filter((r) => r.status === 'in').length;
        const groupStatus = reviews.length ? worst(reviews) : unknown ? 'in' : 'ok';
        return { service, items, reviewCount: reviews.length, groupStatus };
      })
      .sort(
        (a, b) =>
          RANK[a.groupStatus] - RANK[b.groupStatus] ||
          serviceLabel(a.service).localeCompare(serviceLabel(b.service)),
      );
  }, [filtered]);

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
                        <details key={`${f.service}:${f.id}`}>
                          <summary>
                            <span className="posture-line">
                              <strong>{f.title}</strong>
                              <StatusChip s={f.status}>
                                {f.state === 'ready' ? undefined : STATE_LABEL[f.state]}
                              </StatusChip>
                            </span>
                          </summary>
                          <p><strong>Action:</strong> {f.action}</p>
                          {f.table?.rows.length ? <DataTable t={f.table} /> : null}
                          <p className="caption">
                            Check: <code>{f.id}</code>
                            {f.refs.length > 0 && ' · Related tests: '}
                            {f.refs.map((ref) =>
                              ref.startsWith('MP.') ? (
                                <span key={ref}>{ref} </span>
                              ) : (
                                <a
                                  key={ref}
                                  href={`https://maester.dev/docs/tests/${encodeURIComponent(ref)}`}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {ref}{' '}
                                </a>
                              ),
                            )}
                          </p>
                        </details>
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
