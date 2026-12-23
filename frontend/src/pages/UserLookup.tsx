import { SERVICES, type UserLookupHit } from '@hub/shared';
import { useQuery } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { dashboardClient } from '../data/client';
import { Header, StatePanel } from '../components';

function serviceLabel(key: UserLookupHit['service']) {
  return SERVICES.find((s) => s.key === key)?.label ?? key;
}

export default function UserLookup() {
  const [input, setInput] = useState('');
  const [submitted, setSubmitted] = useState('');

  const q = useQuery({
    queryKey: ['user-lookup', submitted],
    queryFn: () => dashboardClient.lookupUser(submitted),
    enabled: submitted.length > 0,
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;
    if (trimmed === submitted) {
      void q.refetch();
    } else {
      setSubmitted(trimmed);
    }
  };

  return (
    <div className="dashboard-page">
      <Link className="back-link" to="/">
        <ArrowLeft size={16} /> Overview
      </Link>

      <Header
        title="User lookup"
        desc="Search collected snapshot tables for a user principal name—help desk triage across services."
        onRefresh={() => { if (submitted) void q.refetch(); }}
        busy={q.isFetching}
        refreshDisabled={!submitted}
      />

      <form className="card lookup-form" onSubmit={onSubmit}>
        <label className="search-field">
          <span className="vh">User principal name</span>
          <input
            type="email"
            name="upn"
            placeholder="user@contoso.com"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            autoComplete="username"
          />
        </label>
        <button type="submit" className="button primary" disabled={!input.trim()}>
          Search snapshots
        </button>
      </form>

      {q.isLoading && <StatePanel state="loading" />}

      {q.error && (
        <StatePanel
          state="failed"
          title="Lookup failed"
          description={(q.error as Error).message}
        />
      )}

      {q.data && (
        <section className="card table-card">
          <div className="card-heading">
            <h2>Results for {q.data.upn}</h2>
            <span className="caption">{q.data.hits.length} matches</span>
          </div>
          {q.data.hits.length === 0 ? (
            <StatePanel
              state="empty"
              title="No matches"
              description="This UPN did not appear in the latest snapshot tables. Try after the next collection cycle."
            />
          ) : (
            <ul className="lookup-hits">
              {q.data.hits.map((hit, i) => (
                <li key={i} className="lookup-hit">
                  <Link to={`/${hit.service}`}>{serviceLabel(hit.service)}</Link>
                  <span className="caption"> · {hit.source}</span>
                  <div className="lookup-row">
                    {hit.columns.map((col, ci) => (
                      <span key={col}>
                        <strong>{col}:</strong> {hit.row[ci] ?? '—'}
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}