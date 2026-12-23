import { useMsal } from '@azure/msal-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import {
  AlertTriangle, CircleSlash, Inbox, LockKeyhole,
  RefreshCw, Search,
} from 'lucide-react';
import type { DataTable, Kpi, Status } from '@hub/shared';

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
    <div className={`state-panel ${state}`} role={state === 'failed' ? 'alert' : 'status'}>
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

export function StatCard({
  label,
  value,
  hint,
  tone = 'tone-primary',
  icon,
  onClick,
  active = false,
}: {
  label: string;
  value: string | number;
  hint: string;
  tone?: string;
  icon: ReactNode;
  onClick?: () => void;
  active?: boolean;
}) {
  const classes = [
    'card',
    'stat-card',
    tone,
    onClick ? 'stat-card-action' : '',
    active ? 'stat-card-active' : '',
  ].filter(Boolean).join(' ');

  const content = (
    <>
      <div className="stat-icon" aria-hidden>
        {icon}
      </div>
      <div className="stat-body">
        <span className="stat-label">{label}</span>
        <strong className="stat-value">{value}</strong>
        <span className="stat-hint">{hint}</span>
      </div>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={classes}
        onClick={onClick}
        aria-pressed={active}
        aria-label={`${label}: ${value}. ${hint}`}
      >
        {content}
      </button>
    );
  }

  return <article className={classes}>{content}</article>;
}

export function KpiCard({ k }: { k: Kpi }) {
  return (
    <article id={kpiAnchorId(k.label)} className={`card kpi-card ${KPI_TONE[k.status]}`}>
      <div className="kpi-heading">
        <span className="caption">{k.label}</span>
        <StatusChip status={k.status}>{k.statusText}</StatusChip>
      </div>
      <strong className="kpi-value">{k.value}</strong>
      <p className="kpi-hint">{k.hint}</p>
    </article>
  );
}

export function DataTable({ t }: { t: DataTable }) {
  const [search, setSearch] = useState('');
  const filtered = t.rows.filter((row) =>
    row.join(' ').toLowerCase().includes(search.toLowerCase()),
  );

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
                {filtered.map((row, index) => (
                  <tr key={index}>
                    {row.map((cell, columnIndex) => (
                      <td key={columnIndex}>{cell}</td>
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
  desc?: string;
  at?: string;
  onRefresh: () => void;
  busy?: boolean;
  refreshDisabled?: boolean;
}) {
  const { instance, accounts } = useMsal();
  const queryClient = useQueryClient();
  const onboarding = queryClient.getQueryData<{ tenantName?: string }>(['onboarding']);
  const account = instance.getActiveAccount() ?? accounts[0];
  const tenantLabel = onboarding?.tenantName || fallbackTenantName(account?.username);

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

/* Compatibility export while existing pages are migrated. */
export const Pill = StatusChip;
export const Table = DataTable;
