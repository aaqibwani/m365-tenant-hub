import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  AlertTriangle, CircleSlash, Inbox, LockKeyhole,
  RefreshCw, Search,
} from 'lucide-react';
import { STORAGE_PANEL, type DataTable, type Kpi, type Status } from '@hub/shared';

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

export type KpiPieTone = 'primary' | 'muted' | 'warning';

export interface KpiPieSegment {
  label: string;
  value: number;
  tone: KpiPieTone;
  ariaLabel?: string;
  open?: OpenList;
}

/** Opens the list behind a number. `key` marks the button, so focus can return to it. */
export interface OpenList { key: string; run: () => void }

export interface KpiPie {
  segments: KpiPieSegment[];
  ariaLabel?: string;
}

const KPI_PIE_TONE_VAR: Record<KpiPieTone, string> = {
  primary: 'var(--chart-primary)',
  warning: 'var(--chart-warning)',
  muted: 'var(--chart-muted)',
};

const KPI_PIE_TEXT_VAR: Record<KpiPieTone, string> = {
  primary: 'var(--chart-text-primary)',
  warning: 'var(--chart-text-warning)',
  muted: 'var(--chart-text-muted)',
};

function piePercentages(segments: KpiPieSegment[], total: number): number[] {
  if (total <= 0) return segments.map(() => 0);
  const exact = segments.map((s) => (s.value / total) * 100);
  const floored = exact.map((v) => Math.floor(v));
  let remainder = 100 - floored.reduce((sum, v) => sum + v, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - floored[i], value: segments[i].value }))
    .filter((item) => item.value > 0)
    .sort((a, b) => b.frac - a.frac);
  for (let idx = 0; idx < order.length && remainder > 0; idx++) {
    floored[order[idx].i] += 1;
    remainder -= 1;
  }
  return floored;
}

function KpiPieSvg({
  segments,
  percentages,
  total,
  ariaLabel,
  activeIndex,
  onActiveChange,
}: {
  segments: KpiPieSegment[];
  percentages: number[];
  total: number;
  ariaLabel: string;
  activeIndex: number | null;
  onActiveChange: (next: number | null | ((prev: number | null) => number | null)) => void;
}) {
  const size = 68;
  const cx = size / 2;
  const cy = size / 2;
  const r = 32;
  const positive = segments
    .map((seg, index) => ({ seg, index }))
    .filter(({ seg }) => seg.value > 0);

  const sliceHandlers = (index: number, seg: KpiPieSegment) => ({
    tabIndex: 0,
    role: 'button' as const,
    'aria-label': `${seg.label}: ${seg.value.toLocaleString()} (${percentages[index]}%)`,
    onMouseEnter: () => onActiveChange(index),
    onMouseLeave: () => onActiveChange((prev) => (prev === index ? null : prev)),
    onFocus: () => onActiveChange(index),
    onBlur: () => onActiveChange((prev) => (prev === index ? null : prev)),
    onClick: () => onActiveChange((prev) => (prev === index ? null : index)),
    onKeyDown: (e: KeyboardEvent<SVGElement>) => {
      if (e.key === 'Escape') {
        onActiveChange(null);
        e.currentTarget.blur();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onActiveChange((prev) => (prev === index ? null : index));
      }
    },
  });

  if (positive.length === 1) {
    const { seg, index } = positive[0];
    return (
      <svg
        className="kpi-pie-svg"
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="group"
        aria-label={ariaLabel}
      >
        <circle
          className="kpi-pie-slice"
          cx={cx}
          cy={cy}
          r={r}
          fill={KPI_PIE_TONE_VAR[seg.tone]}
          {...sliceHandlers(index, seg)}
        />
      </svg>
    );
  }

  let angle = -Math.PI / 2;
  const wedges = positive.map(({ seg, index }) => {
    const fraction = seg.value / total;
    const sweep = fraction * 2 * Math.PI;
    const startAngle = angle;
    const endAngle = angle + sweep;
    angle = endAngle;

    const x1 = cx + r * Math.cos(startAngle);
    const y1 = cy + r * Math.sin(startAngle);
    const x2 = cx + r * Math.cos(endAngle);
    const y2 = cy + r * Math.sin(endAngle);
    const largeArc = fraction > 0.5 ? 1 : 0;
    const d = [
      `M ${cx} ${cy}`,
      `L ${x1.toFixed(2)} ${y1.toFixed(2)}`,
      `A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
      'Z',
    ].join(' ');
    const dimmed = activeIndex !== null && activeIndex !== index;

    return (
      <path
        key={seg.label}
        className={`kpi-pie-slice${dimmed ? ' kpi-pie-slice--dimmed' : ''}`}
        d={d}
        fill={KPI_PIE_TONE_VAR[seg.tone]}
        stroke="var(--surface)"
        strokeWidth={1.5}
        strokeLinejoin="round"
        {...sliceHandlers(index, seg)}
      />
    );
  });

  return (
    <svg
      className="kpi-pie-svg"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="group"
      aria-label={ariaLabel}
    >
      {wedges}
    </svg>
  );
}

export function KpiCard({ k, pie, open }: { k: Kpi; pie?: KpiPie; open?: OpenList }) {
  const [activeSlice, setActiveSlice] = useState<number | null>(null);
  const raw = String(k.value ?? '').trim();
  const isUnavailable = raw.toLowerCase() === 'n/a' || raw === '—' || raw === '-';
  const isLongText = !isUnavailable && raw.length > 10;

  const pieSegments = pie?.segments.filter((s) => Number.isFinite(s.value) && s.value >= 0) ?? [];
  const pieTotal = pieSegments.reduce((sum, s) => sum + s.value, 0);
  const showPie = pieSegments.length > 0 && pieTotal > 0;
  const percentages = showPie ? piePercentages(pieSegments, pieTotal) : [];
  const pieAriaLabel = showPie
    ? (pie?.ariaLabel
      ?? pieSegments
        .map((seg, i) => `${seg.ariaLabel ?? seg.label}: ${seg.value.toLocaleString()} (${percentages[i]}%)`)
        .join(', '))
    : '';
  const activeSegment = showPie && activeSlice !== null ? pieSegments[activeSlice] : null;

  return (
    <article
      id={kpiAnchorId(k.label)}
      className="card kpi-card"
      title={k.hint || undefined}
    >
      <div className="kpi-heading">
        <span className="caption kpi-label">{k.label}</span>
        <StatusChip status={k.status}>{k.statusText}</StatusChip>
      </div>
      {showPie ? (
        <div className="kpi-body--with-pie">
          <div className="kpi-pie-details">
            {open ? (
              // The pie has its own controls, so this button covers only the number.
              <button
                type="button"
                className="kpi-value kpi-open-inline"
                aria-haspopup="dialog"
                aria-label={`${k.label}: ${k.value}. Open the list`}
                data-list={open.key}
                onClick={open.run}
              >
                {k.value}
              </button>
            ) : (
              <strong
                className={`kpi-value${isUnavailable ? ' kpi-value--unavailable' : ''}${isLongText ? ' kpi-value--text' : ''}`}
              >
                {k.value}
              </strong>
            )}
            <ul className="kpi-pie-legend" aria-label="Breakdown">
              {pieSegments.map((seg) => (
                <li
                  key={seg.label}
                  className="kpi-pie-legend-item"
                  style={{ color: KPI_PIE_TEXT_VAR[seg.tone] }}
                >
                  {seg.open ? (
                    <button
                      type="button"
                      className="kpi-open-inline"
                      aria-haspopup="dialog"
                      aria-label={`${seg.ariaLabel ?? seg.label}: ${seg.value.toLocaleString()}. Open the list`}
                      data-list={seg.open.key}
                      onClick={seg.open.run}
                    >
                      {seg.label} {seg.value.toLocaleString()}
                    </button>
                  ) : `${seg.label} ${seg.value.toLocaleString()}`}
                </li>
              ))}
            </ul>
          </div>
          <div
            className="kpi-pie-visual"
            onMouseLeave={() => setActiveSlice(null)}
          >
            <KpiPieSvg
              segments={pieSegments}
              percentages={percentages}
              total={pieTotal}
              ariaLabel={pieAriaLabel}
              activeIndex={activeSlice}
              onActiveChange={setActiveSlice}
            />
            {activeSegment && activeSlice !== null && (
              <div className="kpi-pie-tooltip" role="status">
                {activeSegment.label}: {activeSegment.value.toLocaleString()} ({percentages[activeSlice]}%)
              </div>
            )}
          </div>
        </div>
      ) : open ? (
        // The button's hit area covers the card (see .kpi-open), so nothing interactive is nested in it.
        <button
          type="button"
          className={`kpi-value kpi-open${isUnavailable ? ' kpi-value--unavailable' : ''}`}
          aria-haspopup="dialog"
          aria-label={`${k.label}: ${k.value}. Open ${open.key === STORAGE_PANEL ? 'details' : 'the list'}`}
          data-list={open.key}
          onClick={open.run}
        >
          {k.value}
        </button>
      ) : (
        <strong
          className={`kpi-value${isUnavailable ? ' kpi-value--unavailable' : ''}${isLongText ? ' kpi-value--text' : ''}`}
        >
          {k.value}
        </strong>
      )}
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
  if (used > total) return 'cr';
  return total > 0 && (total - used) / total < 0.05 ? 'wn' : undefined;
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
