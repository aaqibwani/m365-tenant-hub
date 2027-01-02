import {
  HEALTH_LISTS, isHealthListKey, isTeamsChange, messageNeedsAction,
  type DataTable, type DetailListItem, type HealthIssueItem, type HealthItems, type HealthListKey, type MessageCenterItem,
} from '@hub/shared';
import { useRef } from 'react';
import { StatePanel, StatusChip } from '../components';
import { DetailDrawer, listButton, useDrawerRoute } from './DetailDrawer';
import { ItemTable, UnknownList } from './DetailPanel';
import { ChangeList, ChangeOwnership } from './OperatorRecords';

type SelectedItem =
  | { kind: 'issue'; item: HealthIssueItem }
  | { kind: 'message'; item: MessageCenterItem };

function formatDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatLabel(raw?: string): string {
  if (!raw) return '—';
  return raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase());
}

function fallbackFromTables(tables: DataTable[]): HealthItems {
  const issuesTable = tables.find((t) => /issue|service health/i.test(t.title));
  const messagesTable = tables.find((t) => /message center/i.test(t.title));
  return {
    issues: (issuesTable?.rows ?? []).map((row, idx) => ({
      id: `issue-${idx}`,
      service: row[0] ?? 'Microsoft 365',
      title: row[1] ?? 'Untitled issue',
      classification: row[2] ?? 'advisory',
      status: 'active',
      startDateTime: row[3],
    })),
    messages: (messagesTable?.rows ?? []).map((row, idx) => ({
      id: `msg-${idx}`,
      title: row[0] ?? 'Untitled message',
      services: [],
      category: row[1] ?? 'stayInformed',
      actionRequiredByDateTime: row[2] && row[2] !== '—' ? row[2] : undefined,
      lastModifiedDateTime: row[3] && row[3] !== '—' ? row[3] : undefined,
    })),
  };
}

const HEALTH_PARAMS = ['panel', 'issue', 'message'];

const issueRow = (i: HealthIssueItem): DetailListItem => ({ ref: i.id, title: i.title, subtitle: i.service, cells: [formatDate(i.startDateTime)] });

/** The items behind a health count, from the data already on the page. */
function HealthList({ list, data, collectedAt, calibration, onIssue, onMessage }: {
  list: HealthListKey; data: HealthItems; collectedAt: string; calibration?: string; onIssue: (id: string) => void; onMessage: (id: string) => void;
}) {
  if (list === 'health-unassigned-changes') return <ChangeList collectedAt={collectedAt} calibration={calibration} onOpen={onMessage} />;
  if (list === 'health-changes') {
    const at = Date.parse(collectedAt);
    const due = data.messages
      .filter((m) => messageNeedsAction(m, at))
      .sort((a, b) => String(a.actionRequiredByDateTime).localeCompare(String(b.actionRequiredByDateTime)));
    return (
      <>
        <p className="caption detail-total">{due.length} total</p>
        <ItemTable
          columns={['Change', 'Action by']}
          items={due.map((m) => ({ ref: m.id, title: m.title, subtitle: m.services.join(', '), cells: [`${formatDate(m.actionRequiredByDateTime)}${Date.parse(m.actionRequiredByDateTime!) <= at ? ' · overdue' : ''}`] }))}
          onOpen={onMessage}
        />
      </>
    );
  }

  const omitted = data.omittedIssues ? <p className="detail-notice">{data.omittedIssues} older issues are not stored, so this list is shorter than the count.</p> : null;
  if (list !== 'health-workloads') {
    const issues = data.issues.filter((i) => (i.classification === 'incident') === (list === 'health-incidents'));
    return (
      <>
        <p className="caption detail-total">{issues.length} total</p>
        {omitted}
        <ItemTable columns={['Issue', 'Started']} items={issues.map(issueRow)} onOpen={onIssue} />
      </>
    );
  }

  const groups = new Map<string, HealthIssueItem[]>();
  for (const issue of data.issues) {
    const key = issue.workload ?? issue.service;
    groups.set(key, [...(groups.get(key) ?? []), issue]);
  }
  return (
    <>
      <p className="caption detail-total">
        {groups.size} {groups.size === 1 ? 'workload' : 'workloads'}, {data.issues.length} open {data.issues.length === 1 ? 'issue' : 'issues'}
      </p>
      {omitted}
      {[...groups].map(([key, issues]) => (
        <section key={key} className="detail-section">
          <h3>{[...new Set(issues.map((i) => i.service))].join(', ')}</h3>
          <ItemTable columns={['Issue', 'Started']} items={issues.map((i) => ({ ...issueRow(i), subtitle: formatLabel(i.classification) }))} onOpen={onIssue} />
        </section>
      ))}
    </>
  );
}

export function HealthBoard({
  healthItems,
  tables,
  collectedAt,
  calibration,
  failed,
}: {
  healthItems?: HealthItems;
  tables: DataTable[];
  collectedAt: string;
  /** Says that the ownership count does not warn yet. */
  calibration?: string;
  /** The latest collection has no data. Only an item that was already open stays. */
  failed: boolean;
}) {
  const drawer = useDrawerRoute(HEALTH_PARAMS);
  const boardRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastItem = useRef<string | null>(null);
  const data = healthItems ?? fallbackFromTables(tables);
  const panel = drawer.params.get('panel');

  const issueId = drawer.params.get('issue');
  const messageId = issueId === null ? drawer.params.get('message') : null;
  const openId = issueId ?? messageId;
  if (openId) lastItem.current = openId;
  else if (panel === null) lastItem.current = null;
  const issue = data.issues.find((item) => item.id === issueId);
  const message = data.messages.find((item) => item.id === messageId);
  const found: SelectedItem | null = issue ? { kind: 'issue', item: issue } : message ? { kind: 'message', item: message } : null;
  // A new collection can drop the open item. It stays, because its form can hold unsaved input.
  const kept = useRef<SelectedItem | null>(null);
  if (found) kept.current = found;
  const selected = found ?? (openId !== null && kept.current?.item.id === openId ? kept.current : null);
  const ownershipFor = useRef<string | null>(null);
  if (found?.kind === 'message' && isTeamsChange(found.item) && messageNeedsAction(found.item, Date.now())) ownershipFor.current = openId;

  if (failed && !selected) return null;
  return (
    <section ref={boardRef} className="section-block" aria-label="Service health and message center">
      {!failed && <div className="health-split-grid">
        <div className="card table-card">
          <div className="card-heading">
            <h2>Service health</h2>
            <span className="caption">{data.issues.length} active</span>
          </div>
          {data.issues.length === 0 ? (
            <p className="empty-table-note">No active service health incidents or advisories.</p>
          ) : (
            <div className="table-scroll">
              <table className="interactive-table">
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>Issue</th>
                    <th>Type</th>
                    <th>Started</th>
                  </tr>
                </thead>
                <tbody>
                  {data.issues.map((issue) => (
                    <tr key={issue.id} className={openId === issue.id ? 'row-selected' : undefined} onClick={() => drawer.open('issue', issue.id)}>
                      <td>{issue.service}</td>
                      <td className="health-title-cell">
                        <button type="button" className="row-open" aria-haspopup="dialog" data-item={issue.id}>{issue.title}</button>
                      </td>
                      <td>
                        <StatusChip status={issue.classification === 'incident' ? 'cr' : 'wn'}>
                          {formatLabel(issue.classification)}
                        </StatusChip>
                      </td>
                      <td className="audit-time">{formatDate(issue.startDateTime)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card table-card">
          <div className="card-heading">
            <h2>Message center</h2>
            <span className="caption">{data.messagesUnavailable ? 'n/a' : `${data.messages.length} recent`}</span>
          </div>
          {data.messages.length === 0 ? (
            <p className="empty-table-note">
              {healthItems
                ? healthItems.messagesUnavailable ?? 'No message center posts.'
                : 'Message center posts require the updated backend to be deployed, then refresh this page.'}
            </p>
          ) : (
            <div className="table-scroll">
              <table className="interactive-table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Category</th>
                    <th>Action by</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {data.messages.map((msg) => {
                    const needsAction = messageNeedsAction(msg, Date.parse(collectedAt));
                    return (
                      <tr key={msg.id} className={openId === msg.id ? 'row-selected' : undefined} onClick={() => drawer.open('message', msg.id)}>
                        <td className="health-title-cell">
                          <button type="button" className="row-open" aria-haspopup="dialog" data-item={msg.id}>{msg.title}</button>
                          {msg.isMajorChange && (
                            <span className="caption">Major change</span>
                          )}
                        </td>
                        <td>
                          <StatusChip status={needsAction || msg.category === 'preventOrFixIssue' ? 'wn' : 'in'}>
                            {formatLabel(msg.category)}
                          </StatusChip>
                        </td>
                        <td className="audit-time">{formatDate(msg.actionRequiredByDateTime)}</td>
                        <td className="audit-time">
                          {formatDate(msg.lastModifiedDateTime ?? msg.startDateTime)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>}

      {openId === null && panel !== null && !isHealthListKey(panel) && (
        <UnknownList onClose={drawer.close} returnFocus={() => null} />
      )}

      {(openId !== null || isHealthListKey(panel)) && (
        <DetailDrawer
          title={openId === null && isHealthListKey(panel) ? HEALTH_LISTS[panel] : selected?.item.title ?? 'Not found'}
          caption={openId === null ? `Collected ${formatDateTime(collectedAt)}` : `${issueId !== null ? 'Service health' : 'Message center'} · ${openId}`}
          view={openId ?? 'list'}
          onClose={drawer.close}
          onBack={openId !== null && isHealthListKey(panel) ? () => drawer.back(issueId !== null ? 'issue' : 'message') : undefined}
          viewFocus={() => (openId === null
            ? Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-item]') ?? []).find((el) => el.dataset.item === lastItem.current)
            : null)}
          returnFocus={() => (panel !== null ? listButton(panel) : Array.from(boardRef.current?.querySelectorAll<HTMLElement>('[data-item]') ?? [])
            .find((el) => el.dataset.item === openId))}
        >
          {!found && selected && (
            <p className="detail-notice">
              {failed ? 'The latest collection has no data, so this can be out of date.' : 'The latest collection does not include this item. It may have been resolved.'}
            </p>
          )}
          {openId === null && isHealthListKey(panel) ? (
            <div ref={listRef}>
              <HealthList
                list={panel}
                data={data}
                collectedAt={collectedAt}
                calibration={calibration}
                onIssue={(id) => drawer.open('issue', id)}
                onMessage={(id) => drawer.open('message', id)}
              />
            </div>
          ) : !selected ? (
            <StatePanel state="empty" title="No longer active" description="The latest collection does not include this item. It may have been resolved." />
          ) : selected.kind === 'issue' ? (
            <>
              <dl className="detail-meta-grid">
                <div>
                  <dt>Service</dt>
                  <dd>{selected.item.service}</dd>
                </div>
                <div>
                  <dt>Classification</dt>
                  <dd>
                    <StatusChip status={selected.item.classification === 'incident' ? 'cr' : 'wn'}>
                      {formatLabel(selected.item.classification)}
                    </StatusChip>
                  </dd>
                </div>
                <div>
                  <dt>Status</dt>
                  <dd>{formatLabel(selected.item.status)}</dd>
                </div>
                {selected.item.feature && (
                  <div>
                    <dt>Feature</dt>
                    <dd>{selected.item.feature}</dd>
                  </div>
                )}
                <div>
                  <dt>Started</dt>
                  <dd>{formatDateTime(selected.item.startDateTime)}</dd>
                </div>
                <div>
                  <dt>Last updated</dt>
                  <dd>{formatDateTime(selected.item.lastModifiedDateTime)}</dd>
                </div>
              </dl>

              {selected.item.impactDescription && (
                <div className="detail-section">
                  <h3>User impact</h3>
                  <p className="detail-pre">{selected.item.impactDescription}</p>
                </div>
              )}

              {selected.item.posts && selected.item.posts.length > 0 && (
                <div className="detail-section">
                  <h3>Latest updates</h3>
                  <div className="detail-posts">
                    {selected.item.posts.map((post, i) => (
                      <article key={i} className="detail-post">
                        {post.createdDateTime && (
                          <span className="caption">{formatDateTime(post.createdDateTime)}</span>
                        )}
                        <p className="detail-pre">{post.description}</p>
                      </article>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <dl className="detail-meta-grid">
                <div>
                  <dt>Category</dt>
                  <dd>{formatLabel(selected.item.category)}</dd>
                </div>
                {selected.item.severity && (
                  <div>
                    <dt>Severity</dt>
                    <dd>{formatLabel(selected.item.severity)}</dd>
                  </div>
                )}
                {selected.item.services.length > 0 && (
                  <div>
                    <dt>Services</dt>
                    <dd>{selected.item.services.join(', ')}</dd>
                  </div>
                )}
                <div>
                  <dt>Action required by</dt>
                  <dd>{formatDate(selected.item.actionRequiredByDateTime)}</dd>
                </div>
                <div>
                  <dt>Last updated</dt>
                  <dd>{formatDateTime(selected.item.lastModifiedDateTime ?? selected.item.startDateTime)}</dd>
                </div>
                {selected.item.isMajorChange && (
                  <div>
                    <dt>Change type</dt>
                    <dd>
                      <StatusChip status="wn">Major change</StatusChip>
                    </dd>
                  </div>
                )}
              </dl>

              {ownershipFor.current === openId && <ChangeOwnership key={openId} id={selected.item.id} collectedAt={collectedAt} />}

              {selected.item.body ? (
                <div className="detail-section">
                  <h3>Summary</h3>
                  <p className="detail-pre">{selected.item.body}</p>
                </div>
              ) : (
                <p className="caption">
                  Refresh the Health page after deploying the latest backend to load full message details.
                </p>
              )}
            </>
          )}
        </DetailDrawer>
      )}
    </section>
  );
}
