import type { DataTable, Kpi, Status } from '@hub/shared';
import type { ReactNode } from 'react';

export const STATUS_LABEL: Record<Status, string> = { cr: 'Action needed', wn: 'Review', ok: 'Healthy', in: 'Info' };

export const worst = (kpis: Kpi[]): Status =>
  (['cr', 'wn', 'ok', 'in'] as Status[]).find((s) => kpis.some((k) => k.status === s)) ?? 'in';

export const Pill = ({ s, children }: { s: Status; children: ReactNode }) => <span className={`pill ${s}`}>{children}</span>;

export const KpiCard = ({ k }: { k: Kpi }) => (
  <article className="card k">
    <div className="row">
      <span className="lab">{k.label}</span>
      <Pill s={k.status}>{k.statusText}</Pill>
    </div>
    <b>{k.value}</b>
    <span className="sub">{k.hint}</span>
  </article>
);

export const Table = ({ t }: { t: DataTable }) => (
  <article className="card">
    <h3>{t.title}</h3>
    <div className="scroll">
      <table>
        <thead>
          <tr>{t.columns.map((c) => <th key={c}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {t.rows.length === 0 && (
            <tr><td colSpan={t.columns.length}>Nothing to report</td></tr>
          )}
          {t.rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  </article>
);

export const Header = ({ title, desc, at, onRefresh, busy }: { title: string; desc: string; at?: string; onRefresh: () => void; busy?: boolean }) => (
  <div className="ph">
    <div>
      <h1>{title}</h1>
      <p>{desc}</p>
    </div>
    <div className="hb">
      {at && <span className="chip">Collected {new Date(at).toLocaleTimeString()}</span>}
      <button type="button" className="btn p" onClick={onRefresh} disabled={busy}>{busy ? 'Refreshing…' : 'Refresh'}</button>
    </div>
  </div>
);
