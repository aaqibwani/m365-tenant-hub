import { useState, type FormEvent } from 'react';
import type { DeliveryInput, DeliveryResult } from '@hub/shared';
import { api } from '../api';

const messages = {
  ambiguous: 'More than one match. Narrow the time range.',
  notFound: 'No matching trace yet. Check the identifiers and allow for reporting delays.',
  unavailable: 'Trace unavailable. Check consent, trace provisioning and service availability.',
};
const localTime = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function DeliveryLookup() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DeliveryResult>();
  const [error, setError] = useState('');
  const clear = () => { setResult(undefined); setError(''); };
  const [now] = useState(Date.now);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    clear();
    const start = Date.parse(value('start'));
    const end = Date.parse(value('end'));
    if (!(end > start && end <= Date.now() && end - start <= 86400_000 && start >= Date.now() - 90 * 86400_000)) {
      setError('Choose up to 24 hours in the past 90 days.');
      return;
    }
    const input: DeliveryInput = {
      messageId: value('messageId'), recipient: value('recipient'),
      start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    };
    setBusy(true);
    try {
      setResult(await api<DeliveryResult>('/delivery', 'POST', input));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lookup failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card delivery-lookup">
      <h2>Recipient delivery lookup</h2>
      <p className="sub">Use local time, up to 24 hours in the last 90 days. Trace events do not show current quarantine or release state.</p>
      <form onSubmit={submit} onChange={clear} onReset={clear} autoComplete="off">
        <fieldset disabled={busy}>
          <label>Internet Message-ID<input name="messageId" required maxLength={512} placeholder="<id@example.com>" /></label>
          <label>Recipient<input type="email" name="recipient" required maxLength={254} /></label>
          <label>From<input type="datetime-local" name="start" required defaultValue={localTime(new Date(now - 3600_000))} /></label>
          <label>To<input type="datetime-local" name="end" required defaultValue={localTime(new Date(now))} /></label>
          <button className="button primary" type="submit">{busy ? 'Checking…' : 'Check delivery'}</button>
          <button className="button secondary" type="reset">Clear</button>
        </fieldset>
      </form>
      <div role="status">
        {error && <p>{error}</p>}
        {result && (result.state === 'matched' ? (
          <>
            <p><strong>Trace: {result.status}</strong> · Received {result.receivedAt}</p>
            {result.events?.map(({ event, at }, i) => <div key={i}>{at} · {event}</div>)}
            {result.defenderAction && <p>Defender delivery action: {result.defenderAction}</p>}
            {result.defenderUnavailable && <p>No reliable Defender match available.</p>}
          </>
        ) : <p>{messages[result.state]}</p>)}
      </div>
    </section>
  );
}
