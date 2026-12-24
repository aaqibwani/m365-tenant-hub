import {
  AUDIT_HOURS,
  type AuditHours,
  type AuditLogEntry,
  type AuditService,
  type AuditSource,
  type AuditSourceStatus,
} from '@hub/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, LoaderCircle, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Header, StatePanel, StatusChip } from '../components';
import { dashboardClient } from '../data/client';

type ServiceFilter = 'all' | AuditService;
type SourceFilter = 'all' | AuditSource;

const SERVICE_OPTIONS: { key: ServiceFilter; label: string }[] = [
  { key: 'all', label: 'All services' },
  { key: 'entra', label: 'Entra ID' },
  { key: 'exchange', label: 'Exchange' },
  { key: 'sharepoint', label: 'SharePoint' },
  { key: 'onedrive', label: 'OneDrive' },
  { key: 'teams', label: 'Teams' },
  { key: 'defender', label: 'Defender' },
  { key: 'intune', label: 'Intune' },
  { key: 'purview', label: 'Purview' },
  { key: 'other', label: 'Other' },
];

const HOURS_LABEL: Record<AuditHours, string> = {
  24: '24 hours',
  72: '3 days',
  168: '7 days',
};

function serviceName(service: AuditService): string {
  return SERVICE_OPTIONS.find((s) => s.key === service)?.label ?? service;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function resultTone(result: string): 'ok' | 'cr' | 'in' {
  const normalized = result.toLowerCase();
  if (normalized === 'success') return 'ok';
  if (normalized === 'failure' || normalized === 'failed') return 'cr';
  return 'in';
}

function SourceBadge({ label, status }: { label: string; status: AuditSourceStatus }) {
  const tone =
    status.state === 'ready'
      ? 'ok'
      : status.state === 'running'
        ? 'in'
        : status.state === 'unavailable'
          ? 'wn'
          : 'cr';
  const text =
    status.state === 'ready'
      ? `${status.count} events`
      : status.state === 'running'
        ? 'Query running…'
        : status.state === 'unavailable'
          ? 'Permission needed'
          : 'Unavailable';

  return (
    <div className="audit-source-card card">
      <div className="audit-source-head">
        <strong>{label}</strong>
        <StatusChip status={tone}>{text}</StatusChip>
      </div>
      {status.detail && <p className="caption">{status.detail}</p>}
    </div>
  );
}

export default function AuditLog() {
  const [hours, setHours] = useState<AuditHours>(24);
  const [serviceFilter, setServiceFilter] = useState<ServiceFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ['audit-logs', hours],
    queryFn: () => dashboardClient.getAuditLogs(hours, false),
    refetchInterval: (query) =>
      query.state.data?.sources.purview.state === 'running' ? 5_000 : false,
  });

  const handleRefresh = async () => {
    setRefreshing(true);
    setRefreshError('');
    try {
      const fresh = await dashboardClient.getAuditLogs(hours, true);
      qc.setQueryData(['audit-logs', hours], fresh);
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : 'Refresh failed.');
    } finally {
      setRefreshing(false);
    }
  };

  const entries: AuditLogEntry[] = q.data?.entries ?? [];

  const serviceCounts = useMemo(() => {
    const counts = new Map<ServiceFilter, number>();
    counts.set('all', entries.length);
    for (const entry of entries) {
      counts.set(entry.service, (counts.get(entry.service) ?? 0) + 1);
    }
    return counts;
  }, [entries]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (serviceFilter !== 'all' && entry.service !== serviceFilter) return false;
      if (sourceFilter !== 'all' && entry.source !== sourceFilter) return false;
      if (!term) return true;
      return (
        entry.activity.toLowerCase().includes(term) ||
        entry.actor.toLowerCase().includes(term) ||
        entry.target.toLowerCase().includes(term) ||
        entry.rawService.toLowerCase().includes(term) ||
        entry.category.toLowerCase().includes(term) ||
        (entry.ipAddress?.toLowerCase().includes(term) ?? false)
      );
    });
  }, [entries, serviceFilter, sourceFilter, search]);

  const purviewRunning = q.data?.sources.purview.state === 'running';

  return (
    <div className="dashboard-page">
      <Link className="back-link" to="/">
        <ArrowLeft size={16} aria-hidden="true" /> Overview
      </Link>

      <Header
        title="Audit log"
        at={q.data?.collectedAt}
        onRefresh={() => void handleRefresh()}
        busy={refreshing || q.isFetching}
      />

      {refreshError && (
        <StatePanel
          state="failed"
          title="Refresh could not be started"
          description={refreshError}
        />
      )}

      {q.data && (
        <div className="audit-source-grid">
          <SourceBadge label="Entra ID directory audits" status={q.data.sources.entra} />
          <SourceBadge label="Purview unified audit log" status={q.data.sources.purview} />
        </div>
      )}

      <section className="card audit-controls" aria-label="Audit log filters">
        <div className="audit-controls-row">
          <div className="filter-chips" role="group" aria-label="Filter by service">
            {SERVICE_OPTIONS.map((opt) => {
              const count = serviceCounts.get(opt.key) ?? 0;
              return (
                <button
                  key={opt.key}
                  type="button"
                  className={`filter-chip${serviceFilter === opt.key ? ' active' : ''}`}
                  aria-pressed={serviceFilter === opt.key}
                  onClick={() => setServiceFilter(opt.key)}
                >
                  {opt.label}
                  {q.data ? ` (${count})` : ''}
                </button>
              );
            })}
          </div>
        </div>

        <div className="audit-controls-row audit-controls-secondary">
          <label className="search-field audit-search">
            <span className="vh">Search audit events</span>
            <Search size={15} className="audit-search-icon" aria-hidden="true" />
            <input
              type="search"
              placeholder="Filter by user, activity, target, or IP…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>

          <div className="audit-right-filters">
            <div className="filter-chips" role="group" aria-label="Filter by source">
              {(
                [
                  ['all', 'All sources'],
                  ['entra', 'Entra'],
                  ['purview', 'Purview'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`filter-chip${sourceFilter === key ? ' active' : ''}`}
                  aria-pressed={sourceFilter === key}
                  onClick={() => setSourceFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="filter-chips" role="group" aria-label="Time range">
              {AUDIT_HOURS.map((h) => (
                <button
                  key={h}
                  type="button"
                  className={`filter-chip${hours === h ? ' active' : ''}`}
                  aria-pressed={hours === h}
                  onClick={() => {
                    setRefreshError('');
                    setHours(h);
                  }}
                >
                  {HOURS_LABEL[h]}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {q.isLoading && <StatePanel state="loading" />}

      {q.error && (
        <StatePanel
          state="failed"
          title="Could not load audit logs"
          description={(q.error as Error).message}
          action={
            <button className="button secondary" type="button" onClick={() => void q.refetch()}>
              Try again
            </button>
          }
        />
      )}

      {q.data && (
        <section className="card table-card">
          <div className="card-heading">
            <h2>Audit events</h2>
            <span className="caption audit-table-meta">
              {purviewRunning && (
                <span className="audit-polling">
                  <LoaderCircle size={13} className="spin" aria-hidden="true" /> Loading Purview records…
                </span>
              )}
              Showing {filtered.length} of {entries.length} events
            </span>
          </div>

          {filtered.length === 0 ? (
            <StatePanel
              state="empty"
              title="No matching audit events"
              description={
                entries.length === 0
                  ? 'No audit events were returned for the selected time range.'
                  : 'Try clearing the search term or choosing another service filter.'
              }
            />
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Service</th>
                    <th>Source</th>
                    <th>Activity</th>
                    <th>Actor</th>
                    <th>Target</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((entry) => (
                    <tr key={entry.id}>
                      <td className="audit-time">{formatTime(entry.timestamp)}</td>
                      <td>
                        <span className="audit-service-tag" title={entry.rawService}>
                          {serviceName(entry.service)}
                        </span>
                      </td>
                      <td>
                        <span className="caption">
                          {entry.source === 'entra' ? 'Entra' : 'Purview'}
                        </span>
                      </td>
                      <td>
                        <strong>{entry.activity}</strong>
                        <div className="caption">{entry.category}</div>
                      </td>
                      <td>
                        <span>{entry.actor}</span>
                        {entry.ipAddress && <div className="caption">{entry.ipAddress}</div>}
                      </td>
                      <td className="audit-target" title={entry.target}>
                        {entry.target}
                      </td>
                      <td>
                        <StatusChip status={resultTone(entry.result)}>{entry.result}</StatusChip>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
