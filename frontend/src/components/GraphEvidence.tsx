import type { ServiceSnapshot } from '@hub/shared';
import { Link } from 'react-router-dom';
import { StatusChip } from '../components';

const states = {
  ready: 'Ready', warming: 'Building history', incomplete: 'Incomplete', delayed: 'Delayed', unavailable: 'Unavailable',
};
const rank = { cr: 0, wn: 1, in: 2, ok: 3 };

function age(iso?: string) {
  const minutes = iso ? Math.floor((Date.now() - Date.parse(iso)) / 60_000) : NaN;
  if (!Number.isFinite(minutes) || minutes <= -5) return 'Source age unknown';
  if (minutes < 0) return 'Just now';
  return `Source: ${minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`} ago`;
}

export function GraphEvidence({ snapshots, overview = false }: { snapshots: ServiceSnapshot[]; overview?: boolean }) {
  const rows = snapshots.flatMap(({ service, findings }) =>
    (findings ?? []).map(({ evidence }) => ({ service, ...evidence })))
    .sort((a, b) => rank[a.status] - rank[b.status]);
  if (!rows.length) return null;
  return (
    <section className="card graph-evidence" aria-label="Graph insights">
      <h2>Graph insights</h2>
      {rows.map((row) => (
        <article key={row.id}>
          <div className="evidence-heading">
            <h3>{overview ? <Link className="text-link" to={`/${row.service}`}>{row.title}</Link> : row.title}</h3>
            {row.status !== 'in' && <StatusChip s={row.status} />}
            {row.state === 'delayed' || row.state === 'incomplete' || row.state === 'unavailable' ? (
              <StatusChip s={row.state === 'unavailable' ? 'in' : 'wn'}>{states[row.state]}</StatusChip>
            ) : (
              <span className="caption">{states[row.state]}</span>
            )}
          </div>
          <p>{row.detail}</p>
          {row.deviceContext && <p>{row.deviceContext}</p>}
          {row.auditContext && <p>{row.auditContext}</p>}
          <p className="caption">
            <time dateTime={row.asOf} title={row.asOf}>{age(row.asOf)}</time>
            {' · '}Confidence: {row.confidence} · {row.coverage}
          </p>
          <p><strong>Action:</strong> {row.action}</p>
        </article>
      ))}
    </section>
  );
}
