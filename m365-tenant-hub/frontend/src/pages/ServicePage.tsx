import { SERVICES, type ServiceSnapshot } from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { api } from '../api';
import { Header, KpiCard, Table } from '../components';

export default function ServicePage() {
  const { key = '' } = useParams();
  const svc = SERVICES.find((s) => s.key === key);
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['service', key],
    queryFn: () => api<ServiceSnapshot>(`/services/${key}`),
    enabled: !!svc,
    refetchInterval: (query) => (query.state.data?.pending ? 4000 : false),
  });
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ consentUrl: string }>('/me') });
  const refresh = useMutation({
    mutationFn: () => api(`/services/${key}/refresh`, 'POST'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['service', key] }),
  });

  if (!svc) return <div className="card">Unknown service.</div>;
  const s = q.data;

  return (
    <>
      <Header title={svc.label} desc="Collected from Microsoft Graph on a schedule" at={s?.collectedAt || undefined} onRefresh={() => refresh.mutate()} busy={refresh.isPending || !!s?.pending} />
      {refresh.error && <div className="card err">{(refresh.error as Error).message}</div>}
      {(q.isLoading || (s?.pending && !s.kpis.length)) && <p className="sub">Collecting data from Microsoft 365…</p>}
      {s?.error && (
        <div className="card err">
          Collection failed: {s.error}. If this tenant has not consented yet,{' '}
          <a href={me.data?.consentUrl}>grant admin consent</a>, then refresh.
        </div>
      )}
      {s?.notImplemented && <div className="card">There is no collector for {svc.label} yet. Add one in backend/src/collectors.</div>}
      <section className="g4">{s?.kpis.map((k) => <KpiCard key={k.label} k={k} />)}</section>
      <section className="g2">{s?.tables.map((t) => <Table key={t.title} t={t} />)}</section>
    </>
  );
}
