import {
  afterSave, CAPACITY_GB, CHANGE_STATES, DUE_RANGE, EDIT_CONFLICT, GB_PER_TB, KPI_ACTIONS, MESSAGE_ID, OWNER_MAX, STORAGE_LABEL, STORAGE_RULES,
  type ChangeItem, type ChangeState, type GrowthBasis, type StorageView,
} from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '../api';
import { StatePanel, StatusChip } from '../components';
import { dashboardClient } from '../data/client';
import { DetailDrawer } from './DetailDrawer';
import { ActionBox, ItemTable } from './DetailPanel';

const CHANGES = ['operator', 'changes'];
const STORAGE = ['operator', 'storage'];
const ROLE_NOTE = 'Editing needs the Hub.Operator role.';
const DEMO_NOTE = 'Demo mode: your edits stay in this browser tab until you reload it. Nothing is sent to a server.';

const retry = (count: number, error: Error) => count < 1 && !(error instanceof ApiError && error.status < 500);

/** Due dates are calendar dates in UTC, so every viewer sees the same day. */
const utcDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

const dueText = (c: ChangeItem) => `${utcDate(c.due)}${c.overdue ? ' · overdue' : ''}`;

/** An open panel checks again, so that old data does not stay on screen as current. */
const RECHECK_MS = 60_000;

/** A new collection reads the record again in place. With the time in the key, it would replace the data and close an open form. */
function useRecord<T>(queryKey: string[], queryFn: () => Promise<T>, collectedAt?: string) {
  const query = useQuery({ queryKey, queryFn, retry, staleTime: 0, refetchInterval: RECHECK_MS });
  const { refetch } = query;
  const seen = useRef(collectedAt);
  useEffect(() => {
    if (seen.current === collectedAt) return;
    seen.current = collectedAt;
    void refetch();
  }, [collectedAt, refetch]);
  return query;
}

const useChanges = (collectedAt: string) => useRecord(CHANGES, () => dashboardClient.getChanges(), collectedAt);

function LoadError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <StatePanel
      state="failed"
      title="Could not load this"
      description={error.message}
      action={<button type="button" className="button secondary" onClick={onRetry}>Try again</button>}
    />
  );
}

/** Teams changes: first the ones that the card counts, then the rest. */
export function ChangeList({ collectedAt, calibration, onOpen }: { collectedAt: string; calibration?: string; onOpen: (id: string) => void }) {
  const changes = useChanges(collectedAt);
  if (changes.error) return <LoadError error={changes.error} onRetry={() => void changes.refetch()} />;
  if (!changes.data) return <StatePanel state="loading" />;
  const { items, unavailable, canEdit } = changes.data;
  if (unavailable) return <StatePanel state="unsupported" title="This list is unavailable" description={unavailable} />;
  const counted = items.filter((c) => c.unassigned);
  const rest = items.filter((c) => !c.unassigned);
  const table = (rows: ChangeItem[]) => (
    <ItemTable
      columns={['Change', 'Owner', 'State', 'Due']}
      items={rows.map((c) => ({
        ref: c.id, title: c.title,
        ...(c.dueFrom === 'operator' ? { subtitle: `Microsoft's date: ${utcDate(c.microsoftDue)}` } : {}),
        cells: [c.record?.owner ?? 'None', CHANGE_STATES[c.record?.state ?? 'open'], dueText(c)],
      }))}
      onOpen={onOpen}
    />
  );
  return (
    <div className="record-list">
      {calibration && <p className="detail-notice">{calibration}</p>}
      {counted.length > 0 && <ActionBox text={KPI_ACTIONS.changes} />}
      {!canEdit && <p className="detail-notice">{ROLE_NOTE}</p>}
      <section className="detail-section">
        <h3>Without an owner, due within 14 days</h3>
        <p className="caption detail-total">{counted.length} total</p>
        {counted.length > 0 && table(counted)}
      </section>
      <section className="detail-section">
        <h3>Other Teams changes</h3>
        <p className="caption detail-total">{rest.length} total</p>
        {rest.length > 0 && table(rest)}
      </section>
    </div>
  );
}

/** Saving, its messages, and the choice to load newer values after someone else saved first. */
function RecordForm({ legend, button, busy, error, saved, conflict, onReload, onChange, onSubmit, children }: {
  legend: string; button: string; busy: boolean; error?: string; saved: boolean; conflict: boolean;
  onReload: () => void; onChange: () => void; onSubmit: () => void; children: ReactNode;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy) onSubmit();
  };
  return (
    <form className="record-form" onSubmit={submit} onChange={onChange} autoComplete="off">
      <fieldset>
        <legend>{legend}</legend>
        {children}
        {/* aria-disabled keeps the focus on the button while it saves. */}
        <button type="submit" className="button primary" aria-disabled={busy}>{busy ? 'Saving…' : button}</button>
      </fieldset>
      {error && <p role="alert" className="err">{error}</p>}
      {conflict && <button type="button" className="button secondary" onClick={onReload}>Load the latest values</button>}
      <p role="status" className="caption">{saved ? 'Saved' : ''}</p>
      {dashboardClient.isDemo && <p className="detail-notice">{DEMO_NOTE}</p>}
    </form>
  );
}

/** Refetches everything that shows the record, so the count changes at once. */
function useSaved(service: 'health' | 'sharepoint', key: string[]) {
  const qc = useQueryClient();
  return () => Promise.all([key, ['service', service], ['overview']].map((queryKey) => qc.invalidateQueries({ queryKey })));
}

/** Other refusals also use status 409, and newer values would not solve them. */
const isConflict = (error: Error | null) => error instanceof ApiError && error.code === EDIT_CONFLICT;
const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

function ChangeForm({ change, reload, onEditing }: {
  change: ChangeItem; reload: () => Promise<ChangeItem | undefined>; /** Whether there is unsaved input. */ onEditing: (editing: boolean) => void;
}) {
  const from = ({ record }: ChangeItem) => ({
    owner: record?.owner ?? '', state: record?.state ?? 'open' as ChangeState, dueOn: record?.dueOn ?? '', expectedVersion: record?.version ?? 0,
  });
  // The version stays the one the edit started from. Taking a newer one from a background refresh
  // would overwrite someone else's change without a conflict.
  const [form, setForm] = useState(() => from(change));
  const latest = useRef(form);
  latest.current = form;
  const dirty = useRef(false);
  const setDirty = (value: boolean) => { dirty.current = value; onEditing(value); };
  const refresh = useSaved('health', CHANGES);
  const save = useMutation({
    mutationFn: (sent: typeof form) => dashboardClient.saveChange(change.id, { ...sent, owner: sent.owner.trim() || null, dueOn: sent.dueOn || null }),
    onSuccess: (record, sent) => {
      const saved = from({ ...change, record });
      const next = afterSave(latest.current, sent, saved);
      setDirty(next !== saved);
      setForm(next);
      return refresh();
    },
  });
  useEffect(() => {
    if (!dirty.current) setForm(from(change));
  }, [change]);
  const set = (next: Partial<typeof form>) => setForm((f) => ({ ...f, ...next }));
  return (
    <RecordForm
      legend="Edit ownership" button="Save" busy={save.isPending} error={save.error?.message}
      saved={save.isSuccess && same(form, from({ ...change, record: save.data }))}
      conflict={isConflict(save.error)}
      onReload={async () => {
        const latest = await reload();
        if (!latest) return;
        setDirty(false);
        setForm(from(latest));
        save.reset();
      }}
      onChange={() => { setDirty(true); if (!save.isPending) save.reset(); }}
      onSubmit={() => save.mutate(form)}
    >
      <label className="wide">Owner<input name="owner" maxLength={OWNER_MAX} value={form.owner} onChange={(e) => set({ owner: e.target.value })} /></label>
      <label>State
        <select name="state" value={form.state} onChange={(e) => set({ state: e.target.value as ChangeState })}>
          {Object.entries(CHANGE_STATES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label>Your due date
        <input
          type="date" name="dueOn" min={DUE_RANGE.min} max={DUE_RANGE.max} value={form.dueOn} aria-describedby="due-help"
          onChange={(e) => set({ dueOn: e.target.value })}
        />
      </label>
      <p id="due-help" className="caption">Optional. The earlier of your date and Microsoft's date counts.</p>
    </RecordForm>
  );
}

/** Ownership of one Teams change, inside its Message Center details. */
export function ChangeOwnership({ id, collectedAt }: { id: string; collectedAt: string }) {
  const changes = useChanges(collectedAt);
  const current = changes.data?.items.find((c) => c.id === id);
  const kept = useRef(current);
  if (current) kept.current = current;
  const [editing, setEditing] = useState(false);
  // A new collection can drop the change while someone types. The form stays until the panel closes.
  const change = current ?? (editing ? kept.current : undefined);
  const reload = async () => (await changes.refetch()).data?.items.find((c) => c.id === id);
  return (
    <section className="detail-section">
      <h3>Ownership</h3>
      {/* The form stays, so that a failed check does not discard what was typed. */}
      {changes.error && <LoadError error={changes.error} onRetry={() => void changes.refetch()} />}
      {!changes.data && !changes.error && <StatePanel state="loading" />}
      {changes.data && !current && (
        <p className="detail-notice">
          {changes.data.unavailable ?? 'This change no longer needs action.'}
          {editing && ' What you typed stays here until you close this panel.'}
        </p>
      )}
      {changes.data && change && (
        <>
          <dl className="detail-meta-grid">
            <div><dt>Owner</dt><dd>{change.record?.owner ?? 'None'}</dd></div>
            <div><dt>State</dt><dd>{CHANGE_STATES[change.record?.state ?? 'open']}</dd></div>
            <div><dt>Due</dt><dd>{dueText(change)}</dd></div>
            <div><dt>Microsoft's date</dt><dd>{utcDate(change.microsoftDue)}</dd></div>
          </dl>
          {(changes.data.canEdit || editing) && MESSAGE_ID.test(id)
            ? <ChangeForm change={change} reload={reload} onEditing={setEditing} /> : <p className="detail-notice">{ROLE_NOTE}</p>}
        </>
      )}
    </section>
  );
}

const size = (gb: number) => (Math.abs(gb) >= GB_PER_TB
  ? `${(gb / GB_PER_TB).toLocaleString('en-US', { maximumFractionDigits: 2 })} TB`
  : `${gb.toLocaleString('en-US', { maximumFractionDigits: 1 })} GB`);

function CapacityForm({ view, reload }: { view: StorageView; reload: () => Promise<StorageView | undefined> }) {
  const from = ({ capacity }: StorageView) => {
    const gb = capacity?.capacityGb;
    // TB unless rounding would change the saved value, so that the unit does not switch after saving.
    const tb = Math.round(((gb ?? 0) / GB_PER_TB) * 10_000) / 10_000;
    const inTb = gb === undefined || (gb >= GB_PER_TB && Math.round(tb * GB_PER_TB * 100) / 100 === gb);
    const unit: 'TB' | 'GB' = inTb ? 'TB' : 'GB';
    return { amount: gb === undefined ? '' : String(inTb ? tb : gb), unit, expectedVersion: capacity?.version ?? 0 };
  };
  const [form, setForm] = useState(() => from(view));
  const latest = useRef(form);
  latest.current = form;
  const [invalid, setInvalid] = useState('');
  const dirty = useRef(false);
  const refresh = useSaved('sharepoint', STORAGE);
  const save = useMutation({
    mutationFn: ({ capacityGb, sent }: { capacityGb: number; sent: typeof form }) => dashboardClient.saveCapacity({ capacityGb, expectedVersion: sent.expectedVersion }),
    onSuccess: (capacity, { sent }) => {
      const saved = from({ ...view, capacity });
      const next = afterSave(latest.current, sent, saved);
      dirty.current = next !== saved;
      setForm(next);
      return refresh();
    },
  });
  useEffect(() => {
    if (!dirty.current) setForm(from(view));
  }, [view]);
  const submit = () => {
    const gb = Math.round(Number(form.amount) * (form.unit === 'TB' ? GB_PER_TB : 1) * 100) / 100;
    if (!form.amount || !(gb >= CAPACITY_GB.min && gb <= CAPACITY_GB.max)) {
      setInvalid('Enter a capacity from 1 GB to 102,400 TB.');
      return;
    }
    save.mutate({ capacityGb: gb, sent: form });
  };
  return (
    <RecordForm
      legend="Confirm capacity" button="Confirm" busy={save.isPending} error={invalid || save.error?.message}
      saved={save.isSuccess && same(form, from({ ...view, capacity: save.data }))} conflict={isConflict(save.error)}
      onReload={async () => {
        const latest = await reload();
        if (!latest) return;
        dirty.current = false;
        setForm(from(latest));
        save.reset();
      }}
      onChange={() => { dirty.current = true; setInvalid(''); if (!save.isPending) save.reset(); }}
      onSubmit={submit}
    >
      <label>Total storage
        <input
          type="number" name="amount" step="any" min={0} inputMode="decimal" required value={form.amount} aria-describedby="capacity-help"
          onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
        />
      </label>
      <label>Unit
        <select name="unit" value={form.unit} onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value as 'TB' | 'GB' }))}>
          <option value="TB">TB</option>
          <option value="GB">GB</option>
        </select>
      </label>
      <p id="capacity-help" className="caption">
        Enter the total, not the free space, shown under Active sites in the SharePoint admin center. 1 TB is 1,024 GB.
      </p>
    </RecordForm>
  );
}

const GROWTH: Record<GrowthBasis, string> = { median: 'daily median', net: '28-day average', recent: '7-day average' };

export function StoragePanel({ snapshotAt, onClose, returnFocus }: {
  snapshotAt?: string; onClose: () => void; returnFocus: () => HTMLElement | null | undefined;
}) {
  const storage = useRecord(STORAGE, () => dashboardClient.getStorage(), snapshotAt);
  const view = storage.data;
  const unknown = 'Not known';
  const rows = (v: StorageView): [string, string][] => {
    const { usedGb, freeGb, freePercent, growthGb, growthFrom, runwayDays, dates, reportDay, confirmAgain } = v.facts;
    return [
      [confirmAgain ? 'Earlier capacity, confirm again' : 'Confirmed capacity', v.capacity ? size(v.capacity.capacityGb) : 'Not confirmed'],
      ['Confirmed on', v.capacity ? utcDate(v.capacity.confirmedAt) : '—'],
      ['Used', usedGb === undefined ? unknown : size(usedGb)],
      ['Free', freeGb === undefined || freePercent === undefined ? unknown : `${size(freeGb)} (${freePercent.toFixed(1)}%)`],
      ['Growth per day', growthGb === undefined ? unknown : `${size(growthGb)}${growthFrom ? ` (${GROWTH[growthFrom]})` : ''}`],
      ['Runway', runwayDays !== undefined ? `${runwayDays.toLocaleString()} days from today` : growthGb === undefined ? unknown : 'No positive growth'],
      ['Report dates', dates === undefined ? unknown : `${dates} in ${STORAGE_RULES.windowDays} days, needs ${STORAGE_RULES.minDates}`],
      ['Usage report', reportDay ? utcDate(reportDay) : unknown],
    ];
  };
  return (
    <DetailDrawer title={STORAGE_LABEL} caption={snapshotAt && `Collected ${new Date(snapshotAt).toLocaleString()}`} view="storage" onClose={onClose} returnFocus={returnFocus}>
      {storage.error && <LoadError error={storage.error} onRetry={() => void storage.refetch()} />}
      {!view && !storage.error && <StatePanel state="loading" />}
      {view && (
        <>
          {view.kpi.action && <ActionBox text={view.kpi.action} />}
          <div className="record-status">
            <strong>{view.kpi.value}</strong> <StatusChip status={view.kpi.status}>{view.kpi.statusText}</StatusChip>
          </div>
          <p className="detail-notice">{view.kpi.hint}</p>
          <dl className="detail-meta-grid">
            {rows(view).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
          {view.canEdit
            ? <CapacityForm view={view} reload={async () => (await storage.refetch()).data} />
            : <p className="detail-notice">{view.unavailable ?? ROLE_NOTE}</p>}
          <p className="caption detail-footnote">
            Used is the sum of all sites in the usage report, without OneDrive. It can differ from the SharePoint admin center, which is the reference.
          </p>
        </>
      )}
    </DetailDrawer>
  );
}
