import type { DataTable, HealthIssueItem, HealthItems, MessageCenterItem } from '@hub/shared';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { StatusChip } from '../components';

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

export function HealthBoard({
  healthItems,
  tables,
}: {
  healthItems?: HealthItems;
  tables: DataTable[];
}) {
  const [selected, setSelected] = useState<SelectedItem | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const data = healthItems ?? fallbackFromTables(tables);

  const openItem = (item: SelectedItem) => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSelected(item);
  };

  const closeDrawer = () => {
    setSelected(null);
    requestAnimationFrame(() => returnFocusRef.current?.focus());
  };

  useEffect(() => {
    if (!selected) return;
    closeBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeDrawer();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selected]);

  return (
    <section className="section-block" aria-label="Service health and message center">
      <div className="health-split-grid">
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
                  {data.issues.map((issue) => {
                    const isSelected = selected?.kind === 'issue' && selected.item.id === issue.id;
                    return (
                      <tr
                        key={issue.id}
                        tabIndex={0}
                        className={isSelected ? 'row-selected' : undefined}
                        onClick={() => openItem({ kind: 'issue', item: issue })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openItem({ kind: 'issue', item: issue });
                          }
                        }}
                      >
                        <td>{issue.service}</td>
                        <td className="health-title-cell">{issue.title}</td>
                        <td>
                          <StatusChip status={issue.classification === 'incident' ? 'cr' : 'wn'}>
                            {formatLabel(issue.classification)}
                          </StatusChip>
                        </td>
                        <td className="audit-time">{formatDate(issue.startDateTime)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card table-card">
          <div className="card-heading">
            <h2>Message center</h2>
            <span className="caption">{data.messages.length} recent</span>
          </div>
          {data.messages.length === 0 ? (
            <p className="empty-table-note">
              {healthItems
                ? 'No message center posts returned. Verify ServiceMessage.Read.All permission and refresh.'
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
                    const isSelected = selected?.kind === 'message' && selected.item.id === msg.id;
                    const needsAction =
                      !!msg.actionRequiredByDateTime &&
                      Date.parse(msg.actionRequiredByDateTime) > Date.now();
                    return (
                      <tr
                        key={msg.id}
                        tabIndex={0}
                        className={isSelected ? 'row-selected' : undefined}
                        onClick={() => openItem({ kind: 'message', item: msg })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openItem({ kind: 'message', item: msg });
                          }
                        }}
                      >
                        <td className="health-title-cell">
                          {msg.title}
                          {msg.isMajorChange && (
                            <span className="caption"> · Major change</span>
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
      </div>

      {selected && (
        <>
          <div
            className="detail-drawer-backdrop"
            onClick={closeDrawer}
            aria-hidden="true"
          />
          <aside
            className="detail-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={selected.kind === 'issue' ? 'Service health details' : 'Message center details'}
          >
            <div className="detail-drawer-header">
              <div>
                <span className="caption">
                  {selected.kind === 'issue' ? 'Service health' : 'Message center'} · {selected.item.id}
                </span>
                <h2>{selected.item.title}</h2>
              </div>
              <button
                ref={closeBtnRef}
                type="button"
                className="icon-button"
                onClick={closeDrawer}
                aria-label="Close details"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="detail-drawer-body">
              {selected.kind === 'issue' ? (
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
            </div>
          </aside>
        </>
      )}
    </section>
  );
}
