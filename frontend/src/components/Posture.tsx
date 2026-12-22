import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { SERVICES, type PostureFinding, type ServiceSnapshot } from '@hub/shared';
import { Pill, Table, worst } from '../components';

const rank = { cr: 0, wn: 1, in: 2, ok: 3 };
const stateLabels = { unavailable: 'Unavailable', incomplete: 'Incomplete', delayed: 'Out of date' };
const needsReview = (row: PostureFinding) => row.status === 'wn' || row.status === 'cr';
const sourceLabel = (row: PostureFinding) => row.source === 'worker' ? 'Exchange PowerShell worker'
  : row.source === 'snapshot' ? 'Graph configuration snapshot' : 'Native Graph';

export function serviceStatus(snapshot: ServiceSnapshot) {
  const status = worst([...snapshot.kpis, ...(snapshot.posture ?? [])]);
  return status === 'ok' && snapshot.posture?.some(row => row.state !== 'ready') ? 'in' : status;
}

export function PostureSummary({ snapshots }: { snapshots: ServiceSnapshot[] }) {
  const visible = snapshots.filter(s => s.posture?.length);
  if (!visible.length) return null;
  return (
    <section className="card posture" aria-label="Configuration and risk insights">
      <h2>Configuration &amp; risk insights</h2>
      <p className="caption">Select a service to review findings, sources, coverage and next steps.</p>
      {visible.map(({ service, posture = [] }) => {
        const reviews = posture.filter(needsReview);
        const unknown = posture.filter(row => row.status === 'in').length;
        return (
          <Link key={service} className="posture-line" to={`/${service}#configuration`}>
            <strong>{SERVICES.find(s => s.key === service)?.label}</strong>
            <span className="caption">{posture.length} checks{unknown ? ` · ${unknown} inconclusive or informational` : ''}</span>
            <Pill s={reviews.length ? worst(reviews) : unknown ? 'in' : 'ok'}>{reviews.length} to review</Pill>
          </Link>
        );
      })}
    </section>
  );
}

export function Posture({ findings }: { findings: PostureFinding[] }) {
  const section = useRef<HTMLElement>(null);
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === '#configuration') section.current?.scrollIntoView({ block: 'start' });
  }, [hash]);
  const [filter, setFilter] = useState('All');
  const [query, setQuery] = useState('');
  const options: Record<string, PostureFinding[]> = {
    All: findings,
    'Needs attention': findings.filter(needsReview),
    'Data gaps': findings.filter(f => f.state !== 'ready'),
  };
  const visible = options[filter].filter(f =>
    [f.title, f.detail, f.id, sourceLabel(f), ...f.refs, ...f.permissions].join(' ').toLowerCase().includes(query.toLowerCase().trim())
  ).sort((a, b) => rank[a.status] - rank[b.status]);
  return (
    <section ref={section} className="card posture" id="configuration" aria-label="Configuration and risk insights">
      <h2>Configuration &amp; risk insights</h2>
      <p className="caption">Read-only observations. Related Maester tests are references, not executed tests.</p>
      {(findings.length > 3 || query || filter !== 'All') && <div className="posture-tools">
        <div className="filter-chips" role="group" aria-label="Filter configuration checks">
          {Object.entries(options).map(([name, items]) => (
            <button type="button" className={`filter-chip${filter === name ? ' active' : ''}`} key={name}
              aria-pressed={filter === name} onClick={() => setFilter(name)}>{name} ({items.length})</button>
          ))}
        </div>
        <input type="search" aria-label="Search configuration checks" placeholder="Find a check, test ID or permission"
          value={query} onChange={event => setQuery(event.target.value)} />
      </div>}
      {visible.map(f => (
        <details key={f.id}>
          <summary>
            <span className="posture-line">
              <strong>{f.title}</strong>
              <Pill s={f.status}>{f.state === 'ready' ? undefined : stateLabels[f.state]}</Pill>
            </span>
            <span className="posture-detail">{f.detail}</span>
            <span className="caption">{sourceLabel(f)}{f.observedAt && ` · ${new Date(f.observedAt).toLocaleString()}`}</span>
          </summary>
          <p><strong>Next:</strong> {f.action}</p>
          <p className="caption">{f.coverage}</p>
          {f.table?.rows.length ? <Table t={f.table} /> : null}
          <p className="caption">{f.source === 'worker' ? 'Exchange application permission' : 'Graph application permissions'}: {f.permissions.join(', ')}
            {f.source === 'worker' && ' + Exchange read roles'}</p>
          <p className="caption">{f.source ? 'Check' : 'Feature'}: <code>{f.id}</code>{f.refs.length > 0 && ' · Related tests: '}
            {f.refs.map(ref => ref.startsWith('MP.') ? <span key={ref}>{ref} </span> : (
              <a key={ref} href={`https://maester.dev/docs/tests/${encodeURIComponent(ref)}`} target="_blank" rel="noreferrer">{ref} </a>
            ))}
          </p>
        </details>
      ))}
      {!visible.length && <button type="button" className="button secondary" onClick={() => { setFilter('All'); setQuery(''); }}>Clear filters</button>}
    </section>
  );
}
