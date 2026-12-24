import { useState, type FormEvent } from 'react';
import type { DeliveryInput, DeliveryResult } from '@hub/shared';
import { dashboardClient } from '../data/client';

const messages = {
  ambiguous: 'More than one match. Narrow the time range.',
  notFound: 'No matching Defender event. Check the identifiers, reporting delay and email coverage.',
  unavailable: 'Defender evidence unavailable. Check ThreatHunting.Read.All, licensing and service availability.',
};
const localTime = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function DeliveryLookup() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DeliveryResult>();
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const [formKey, setFormKey] = useState(0);
  const clear = () => { setResult(undefined); setError(''); };
  const handleReset = () => {
    clear();
    setNow(Date.now());
    setFormKey((k) => k + 1);
  };
  const formatObservedAt = (iso: string) => {
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? iso : parsed.toLocaleString();
  };

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    clear();
    const start = Date.parse(value('start'));
    const end = Date.parse(value('end'));
    if (!(end > start && end <= Date.now() && end - start <= 86400_000 && start >= Date.now() - 30 * 86400_000)) {
      setError('Choose up to 24 hours in the past 30 days.');
      return;
    }
    const input: DeliveryInput = {
      messageId: value('messageId'), recipient: value('recipient'),
      start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    };
    setBusy(true);
    try {
      setResult(await dashboardClient.lookupDelivery(input));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lookup failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card delivery-lookup">
      <h2>Defender delivery lookup</h2>
      <p className="sub">Use local time, up to 24 hours in the last 30 days. A Defender event is not a full message trace or current quarantine status.</p>
      <form key={formKey} onSubmit={submit} onChange={clear} onReset={handleReset} autoComplete="off">
        <fieldset disabled={busy}>
          <label>Internet Message-ID<input name="messageId" required maxLength={512} placeholder="<id@example.com>" /></label>
          <label>Recipient<input type="email" name="recipient" required maxLength={254} /></label>
          <label>From<input type="datetime-local" name="start" required defaultValue={localTime(new Date(now - 3600_000))} /></label>
          <label>To<input type="datetime-local" name="end" required defaultValue={localTime(new Date(now))} /></label>
          <button className="button primary" type="submit">{busy ? 'Checking…' : 'Check delivery'}</button>
          <button className="button secondary" type="reset">Clear</button>
        </fieldset>
      </form>
      {error && <p role="alert" className="err">{error}</p>}
      <div role="status">
        {result && (result.state === 'matched' ? (
          <p><strong>Defender action: {result.defenderAction}</strong> · Observed {formatObservedAt(result.observedAt)}</p>
        ) : <p>{messages[result.state]}</p>)}
      </div>
    </section>
  );
}
