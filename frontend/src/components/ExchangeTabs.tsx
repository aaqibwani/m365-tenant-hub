import {
  EXCHANGE_SOURCES, EXCHANGE_STATUS, EXCHANGE_TABS,
  type ExchangeConfiguration, type ExchangeSection, type ExchangeStatus, type ExchangeTab, type PostureFinding, type Status,
} from '@hub/shared';
import { Search } from 'lucide-react';
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ApiError } from '../api';
import { StatePanel, StatusChip } from '../components';
import { CHECK_RANK, CheckRow } from './Posture';

function configurationErrorMessage(error: Error): string {
  if (error instanceof ApiError && error.status === 404) {
    return 'This Hub API does not expose Exchange configuration yet. Restart or redeploy the backend service with the latest code and migration 005, then refresh.';
  }
  return error.message;
}

const TABS = Object.keys(EXCHANGE_TABS) as ExchangeTab[];
const tabId = (tab: ExchangeTab) => `exchange-tab-${tab}`;
const PANEL_ID = 'exchange-panel';

/** `replace`: arrow keys pass through tabs, so they must not fill the browser history. */
export function ExchangeTabList({ tab, attention, onSelect }: {
  tab: ExchangeTab; /** Security findings that need attention. */ attention: number; onSelect: (tab: ExchangeTab, replace: boolean) => void;
}) {
  const buttons = useRef<Partial<Record<ExchangeTab, HTMLButtonElement | null>>>({});

  const onKeyDown = (e: KeyboardEvent) => {
    const at = TABS.indexOf(tab);
    const next = {
      ArrowRight: (at + 1) % TABS.length,
      ArrowLeft: (at + TABS.length - 1) % TABS.length,
      Home: 0,
      End: TABS.length - 1,
    }[e.key];
    if (next === undefined || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    onSelect(TABS[next], true);
    buttons.current[TABS[next]]?.focus();
  };

  return (
    <div className="page-tabs" role="tablist" aria-label="Exchange Online views" onKeyDown={onKeyDown}>
      {TABS.map((key) => (
        <button
          key={key}
          ref={(el) => { buttons.current[key] = el; }}
          id={tabId(key)}
          type="button"
          role="tab"
          aria-selected={tab === key}
          aria-controls={PANEL_ID}
          tabIndex={tab === key ? 0 : -1}
          onClick={() => { if (tab !== key) onSelect(key, false); }}
        >
          {EXCHANGE_TABS[key]}
          {key === 'security' && attention > 0 && <> ({attention}<span className="vh"> {attention === 1 ? 'needs' : 'need'} attention</span>)</>}
        </button>
      ))}
    </div>
  );
}

export function ExchangeTabPanel({ tab, children }: { tab: ExchangeTab; children: ReactNode }) {
  return (
    <div className="dashboard-page" id={PANEL_ID} role="tabpanel" aria-labelledby={tabId(tab)} tabIndex={0}>
      {children}
    </div>
  );
}

/** What the configuration request returned so far. */
export interface ConfigurationQuery {
  data?: ExchangeConfiguration;
  error: Error | null;
  retry: () => void;
}

const STATUS_TONE: Record<ExchangeStatus, Status> = { notConfigured: 'in', denied: 'wn', available: 'in', failed: 'wn' };

const ROLE_STEPS = (
  <>
    <li>
      An Exchange administrator registers the app in Exchange Online PowerShell. Use the object ID from
      {' '}<strong>Enterprise applications</strong>, not the one from App registrations:
      <code>New-ServicePrincipal -AppId &lt;client-id&gt; -ObjectId &lt;object-id&gt; -DisplayName "M365 Tenant Hub"</code>
    </li>
    <li>
      The same administrator adds it to a role group that contains only View-Only Configuration:
      <code>New-RoleGroup -Name "M365 Tenant Hub read-only" -Roles "View-Only Configuration"</code>
      <code>Add-RoleGroupMember -Identity "M365 Tenant Hub read-only" -Member &lt;object-id&gt;</code>
    </li>
    <li>Refresh this page. A new role can take time to apply.</li>
  </>
);

function SetupSteps({ consent }: { consent: boolean }) {
  return (
    <section className="card setup-steps" aria-label="Exchange setup">
      <h2>{consent ? 'Connect Exchange configuration' : 'Give the app read access in Exchange'}</h2>
      <ol>
        {consent && (
          <>
            <li>In the Hub's app registration, add the application permission <strong>Office 365 Exchange Online &gt; Exchange.ManageAsApp</strong>.</li>
            <li>A tenant administrator approves the updated consent. Hub users do not need to sign in again.</li>
          </>
        )}
        {ROLE_STEPS}
      </ol>
    </section>
  );
}

const FIRST_ROWS = 50;

function emptyText(section: ExchangeSection): string {
  switch (section.status) {
    case 'notConfigured': return 'The app does not have Exchange access in this tenant yet.';
    case 'denied': return 'Exchange refused this read. Check that the role group of the app contains View-Only Configuration, then refresh.';
    case 'failed': return 'Exchange did not return a usable result. Refresh to try again.';
    default: return 'None are configured.';
  }
}

function Section({ section, term, collectedAt }: { section: ExchangeSection; term: string; collectedAt?: string }) {
  const [all, setAll] = useState(false);
  const { title, columns } = EXCHANGE_SOURCES[section.source];
  const { status, rows, total, incomplete } = section;
  const found = term ? rows.filter((row) => row.join('\n').toLowerCase().includes(term)) : rows;
  const shown = all ? found : found.slice(0, FIRST_ROWS);
  const count = `${total}${incomplete ? ' or more' : ''}`;
  const collected = collectedAt ? new Date(collectedAt).toLocaleString() : undefined;

  return (
    <section className="card table-card" aria-label={title}>
      <div className="card-heading">
        <h2>{title}</h2>
        <span className="config-meta">
          <span className="caption">
            {status === 'available' && `${term ? `${found.length} of ${count}` : count} ${total === 1 && !incomplete ? 'record' : 'records'}`}
            {status === 'available' && collected && ' · '}
            {collected && `Collected ${collected}`}
          </span>
          <StatusChip s={STATUS_TONE[status]}>{EXCHANGE_STATUS[status]}</StatusChip>
        </span>
      </div>

      {incomplete && (
        <p className="config-note">Exchange returned a warning, or a full page without a link to more, so this list may be incomplete.</p>
      )}
      {total > rows.length && (
        <p className="config-note">Only the first {rows.length} of {count} records are stored. Search covers those.</p>
      )}

      {shown.length ? (
        <>
          <div className="table-scroll" tabIndex={0} role="region" aria-label={`${title} table`}>
            <table>
              <thead>
                <tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr>
              </thead>
              <tbody>
                {shown.map((row, i) => (
                  <tr key={i}>{row.map((cell, n) => <td key={n}>{cell}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
          {found.length > shown.length && (
            <button type="button" className="button secondary" onClick={() => setAll(true)}>Show all {found.length}</button>
          )}
        </>
      ) : (
        <p className="config-note">{rows.length ? 'No matching records.' : emptyText(section)}</p>
      )}
    </section>
  );
}

const Failed = ({ error, retry }: { error: Error; retry: () => void }) => (
  <StatePanel
    state="failed"
    title="Could not load Exchange configuration"
    description={configurationErrorMessage(error)}
    action={<button className="button secondary" type="button" onClick={retry}>Try again</button>}
  />
);

export function ConfigurationTab({ data, error, retry }: ConfigurationQuery) {
  const [search, setSearch] = useState('');
  if (error) return <Failed error={error} retry={retry} />;
  if (!data || (data.pending && !data.sections.length)) return <StatePanel state="loading" />;
  if (!data.sections.length) {
    return <StatePanel state="empty" title="No configuration collected yet" description="Refresh this page to read the Exchange configuration." />;
  }

  const has = (status: ExchangeStatus) => data.sections.some((s) => s.status === status);
  return (
    <>
      {data.stale && (
        <p className="setup-warning-banner" role="status">Collection is behind schedule, so this configuration may be out of date.</p>
      )}
      {!has('available') && (has('notConfigured') || has('denied')) && <SetupSteps consent={has('notConfigured')} />}
      {has('available') && (
        <label className="search-field audit-search config-search">
          <span className="vh">Search Exchange configuration</span>
          <Search size={15} className="audit-search-icon" aria-hidden="true" />
          <input type="search" placeholder="Search all sections…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      )}
      {data.sections.map((section) => (
        <Section key={section.source} section={section} term={search.trim().toLowerCase()} collectedAt={data.collectedAt} />
      ))}
    </>
  );
}

/** `existing` is undefined while the service data is loading or could not be read. */
export function SecurityTab({ query: { data, error, retry }, existing, existingFailed }: {
  query: ConfigurationQuery; existing: PostureFinding[] | undefined; existingFailed: boolean;
}) {
  const findings = [...(data?.findings ?? []), ...(existing ?? [])]
    .sort((a, b) => CHECK_RANK[a.status] - CHECK_RANK[b.status] || a.title.localeCompare(b.title));
  const notConfigured = data?.sections.some((s) => s.status === 'notConfigured');
  const loading = (!error && (!data || (data.pending && !data.sections.length))) || (!existing && !existingFailed);

  return (
    <>
      {error && <Failed error={error} retry={retry} />}
      {existingFailed && (
        <StatePanel state="failed" title="Could not load the Microsoft Graph checks" description="The checks below come from Exchange only. Refresh to try again." />
      )}
      {notConfigured && (
        <StatePanel state="unsupported" title="Exchange access is not configured"
          description="Connector, transport rule and forwarding checks are left out until it is. The Configuration tab lists the steps." />
      )}
      {findings.length > 0 && (
        <section className="card posture config-group-body" aria-label="Exchange security findings">
          {findings.map((f) => <CheckRow key={f.id} check={f} full />)}
        </section>
      )}
      {loading ? <StatePanel state="loading" /> : !findings.length && !error && !existingFailed && (
        <StatePanel state="empty" title="No checks have run yet" description="Refresh this page to run the Exchange checks." />
      )}
    </>
  );
}
