import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useState, type ReactNode } from 'react';
import {
  AlertTriangle, CircleSlash, Inbox, LockKeyhole,
  RefreshCw, Search,
} from 'lucide-react';
import type { DataTable, Kpi, Status } from '@hub/shared';

export interface SessionInfo {
  tenantName?: string;
  displayName?: string;
  username?: string;
  isDemo: boolean;
}

export const SessionContext = createContext<SessionInfo>({ isDemo: false });

export const STATUS_LABEL: Record<Status, string> = {
  cr: 'Action needed',
  wn: 'Review',
  ok: 'Healthy',
  in: 'Informational',
};

export const worst = (kpis: Pick<Kpi, 'status'>[]): Status =>
  (['cr', 'wn', 'ok', 'in'] as Status[]).find(
    (status) => kpis.some((kpi) => kpi.status === status),
  ) ?? 'in';

export function kpiAnchorId(label: string) {
  return `kpi-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')}`;
}

export function StatusChip({ status, s, children }: {
  status?: Status;
  s?: Status;
  children?: ReactNode;
}) {
  const value = status ?? s ?? 'in';
  return (
    <span className={`status-chip ${value}`}>
      {children ?? STATUS_LABEL[value]}
    </span>
  );
}

type StateKind = 'loading' | 'empty' | 'permission' | 'unsupported' | 'failed';

const STATE_DEFAULTS: Record<Exclude<StateKind, 'loading'>, {
  title: string;
  description: string;
}> = {
  empty: {
    title: 'Nothing to show yet',
    description: 'No records were returned for this view.',
  },
  permission: {
    title: 'Permission required',
    description: 'The application needs additional permissions. Ask an administrator to review the Entra application consent.',
  },
  unsupported: {
    title: 'Not available yet',
    description: 'A collector for this data is not currently available.',
  },
  failed: {
    title: 'Collection failed',
    description: 'Try again or review the collection error for details.',
  },
};

export function StatePanel({
  state,
  title,
  description,
  action,
}: {
  state: StateKind;
  title?: string;
  description?: string;
  action?: ReactNode;
}) {
  if (state === 'loading') {
    return (
      <div className="state-panel loading" aria-label="Loading" aria-live="polite">
        <div className="skeleton wide" />
        <div className="skeleton" />
        <div className="skeleton short" />
        <span className="caption">Collecting data…</span>
      </div>
    );
  }

  const Icon = state === 'permission'
    ? LockKeyhole
    : state === 'unsupported'
      ? CircleSlash
      : state === 'failed'
        ? AlertTriangle
        : Inbox;

  const defaults = STATE_DEFAULTS[state];

  return (
    <div className={`state-panel state-panel--${state} ${state}`} role={state === 'failed' ? 'alert' : 'status'}>
      <Icon size={22} aria-hidden="true" />
      <strong>{title ?? defaults.title}</strong>
      <p>{description ?? defaults.description}</p>
      {action}
    </div>
  );
}

export const KPI_TONE: Record<Status, string> = {
  cr: 'tone-danger',
  wn: 'tone-warning',
  ok: 'tone-success',
  in: 'tone-info',
};

export function KpiCard({ k }: { k: Kpi }) {
  const raw = String(k.value ?? '').trim();
  const isUnavailable = raw.toLowerCase() === 'n/a' || raw === '—' || raw === '-';
  const isLongText = !isUnavailable && raw.length > 10;

  return (
    <article id={kpiAnchorId(k.label)} className={`card kpi-card ${KPI_TONE[k.status]}`}>
      <div className="kpi-heading">
        <span className="caption kpi-label">{k.label}</span>
        <StatusChip status={k.status}>{k.statusText}</StatusChip>
      </div>
      <strong
        className={`kpi-value${isUnavailable ? ' kpi-value--unavailable' : ''}${isLongText ? ' kpi-value--text' : ''}`}
      >
        {k.value}
      </strong>
      {k.hint && <p className="kpi-hint">{k.hint}</p>}
    </article>
  );
}

function isCompactCellToken(cell: string): boolean {
  const trimmed = cell.trim();
  if (!trimmed || trimmed.length > 22) return false;
  return /^(?:\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?)?|high|medium|low|informational|active|resolved|healthy|review|action needed|ok|n\/a|—|\d[\d,.\s/%]*)$/i.test(trimmed);
}

function fallbackRowStatus(t: DataTable, row: string[]): Status | undefined {
  if (t.title !== 'Licenses by SKU') return undefined;
  const match = /^(\d+)\s+of\s+(\d+)$/.exec((row[1] ?? '').trim());
  if (!match) return undefined;
  const used = Number(match[1]);
  const total = Number(match[2]);
  return total > 0 && used * 10 > total * 9 ? 'cr' : undefined;
}

export function DataTable({ t }: { t: DataTable }) {
  const [search, setSearch] = useState('');
  const filtered = t.rows
    .map((row, idx) => ({ row, status: t.rowStatuses?.[idx] ?? fallbackRowStatus(t, row) }))
    .filter(({ row }) => row.join(' ').toLowerCase().includes(search.toLowerCase()));

  return (
    <section className="card table-card">
      <div className="card-heading">
        <h2>{t.title}</h2>
        <span className="caption">
          {filtered.length} {filtered.length === 1 ? 'record' : 'records'}
        </span>
      </div>

      {t.rows.length === 0 ? (
        <StatePanel state="empty" />
      ) : (
        <>
          {t.rows.length > 5 && (
            <label className="search-field">
              <Search size={16} aria-hidden="true" />
              <span className="vh">Search records</span>
              <input
                type="search"
                placeholder="Search records"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
          )}

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  {t.columns.map((column) => (
                    <th key={column} scope="col">{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map(({ row, status }, index) => (
                  <tr key={index} className={status ? `table-row-${status}` : undefined}>
                    {row.map((cell, columnIndex) => (
                      <td key={columnIndex} className={isCompactCellToken(cell) ? 'cell-nowrap' : undefined}>
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>

            {filtered.length === 0 && (
              <StatePanel
                state="empty"
                title="No matching records"
                description="Try another search term."
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}

function fallbackTenantName(username?: string): string {
  const domain = username?.split('@')[1]?.trim();
  if (!domain) return 'Tenant';
  return domain;
}

export function Header({
  title,
  at,
  onRefresh,
  busy = false,
  refreshDisabled = false,
}: {
  title: string;
  at?: string;
  onRefresh: () => void;
  busy?: boolean;
  refreshDisabled?: boolean;
}) {
  const session = useContext(SessionContext);
  const { data: onboarding } = useQuery<{ tenantName?: string }>({
    queryKey: ['onboarding'],
    enabled: false,
  });
  const tenantLabel = session.tenantName || onboarding?.tenantName || fallbackTenantName(session.username);

  const collected = at ? new Date(at) : null;
  const validDate = collected && !Number.isNaN(collected.getTime());

  return (
    <div className="page-header">
      <div>
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <span>{tenantLabel}</span>
          <span className="breadcrumb-sep">/</span>
          <span className="breadcrumb-current">{title}</span>
        </nav>
        <h1 className="page-title">{title}</h1>
      </div>

      <div className="page-tools">
        {validDate && (
          <span className="caption">
            Last collected {collected.toLocaleString()}
          </span>
        )}
        <button
          type="button"
          className="button primary"
          onClick={onRefresh}
          disabled={busy || refreshDisabled}
        >
          <RefreshCw size={16} className={busy ? 'spin' : ''} aria-hidden="true" />
          {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
    </div>
  );
}
