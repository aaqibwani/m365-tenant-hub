import { SERVICES, type ServiceSnapshot } from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Header, Pill, STATUS_LABEL, worst } from '../components';

const label = (key: string) => SERVICES.find((s) => s.key === key)?.label ?? key;

export default function Overview() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['overview'],
    queryFn: () => api<ServiceSnapshot[]>('/overview'),
    refetchInterval: (query) => (query.state.data?.some((s) => s.pending) ? 4000 : false),
  });
  const refresh = useMutation({ mutationFn: () => api('/refresh', 'POST'), onSuccess: () => qc.invalidateQueries({ queryKey: ['overview'] }) });
  const snaps = q.data ?? [];

  // Cross-service worklist: critical first, then warnings.
  const attention = snaps
    .flatMap((s) => s.kpis.filter((k) => k.status === 'cr' || k.status === 'wn').map((k) => ({ s, k })))
    .sort((a, b) => Number(b.k.status === 'cr') - Number(a.k.status === 'cr'))
    .slice(0, 8);

  return (
    <>
      <Header title="Overview" desc="Tenant health across services, ranked for L3 triage" at={snaps.find((s) => s.collectedAt)?.collectedAt} onRefresh={() => refresh.mutate()} busy={refresh.isPending || snaps.some((s) => s.pending)} />
      {refresh.error && <div className="card err">{(refresh.error as Error).message}</div>}
      {q.isLoading && <p className="sub">Collecting data from Microsoft 365…</p>}
      {q.error && <div className="card err">Could not load the overview: {(q.error as Error).message}</div>}

      <section className="g3">
        {snaps.map((s) => {
          const waiting = s.pending && !s.kpis.length;
          const skipped = s.error || s.notImplemented || waiting;
          const status = skipped ? 'in' : worst(s.kpis);
          return (
            <article className="card" key={s.service}>
              <div className="row">
                <h3>{label(s.service)}</h3>
                <Pill s={status}>{waiting ? 'Collecting' : s.notImplemented ? 'Planned' : s.error ? 'Error' : STATUS_LABEL[status]}</Pill>
              </div>
              {skipped ? (
                <p className="sub">{s.error ? 'Collection failed. Open the page for details.' : waiting ? 'Collecting data from Microsoft 365…' : 'No collector yet.'}</p>
              ) : (
                <div className="kv">
                  {s.kpis.slice(0, 3).map((k) => (
                    <div key={k.label}><b>{k.value}</b><span>{k.label}</span></div>
                  ))}
                </div>
              )}
              <Link className="lnk" to={`/${s.service}`}>Open {label(s.service)}</Link>
            </article>
          );
        })}
      </section>

      <section className="card">
        <h3>Prioritized actions</h3>
        {attention.length === 0 && !q.isLoading && <p className="sub">Nothing needs attention right now.</p>}
        {attention.map(({ s, k }) => (
          <div className="act" key={`${s.service}-${k.label}`}>
            <Pill s={k.status}>{STATUS_LABEL[k.status]}</Pill>
            <p><b>{label(s.service)}: {k.label}, {k.value}.</b> {k.hint}.</p>
            <Link className="lnk" to={`/${s.service}`}>Open</Link>
          </div>
        ))}
      </section>
    </>
  );
}
