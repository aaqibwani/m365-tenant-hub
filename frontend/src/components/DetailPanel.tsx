import {
  DETAIL_MAX_SEARCH, DETAIL_PAGE_SIZE, detailList, isDetailListKey,
  type DetailListItem, type DetailListKey, type DetailListQuery, type DetailSection, type ServiceKey,
} from '@hub/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api';
import { StatePanel } from '../components';
import { dashboardClient } from '../data/client';
import { DetailDrawer } from './DetailDrawer';

// The server's answer to a bad request, missing role or unknown item does not change on retry.
const retry = (count: number, error: Error) => count < 1 && !(error instanceof ApiError && error.status < 500);

interface PanelProps {
  service: ServiceKey;
  listKey: string;
  /** What to do about the items, when an insight counts them. */
  action?: string;
  /** Says that the count does not warn yet. */
  calibration?: string;
  itemRef: string | null;
  /** Collection time of the page behind the panel, once loaded. */
  snapshotAt?: string;
  pageLoading: boolean;
  onOpenItem: (ref: string) => void;
  onBack: () => void;
  onClose: () => void;
  returnFocus: () => HTMLElement | null | undefined;
}

export function DetailPanel(props: PanelProps) {
  const { service, listKey, onClose, returnFocus } = props;
  if (!isDetailListKey(listKey) || detailList(listKey).service !== service) {
    return <UnknownList onClose={onClose} returnFocus={returnFocus} />;
  }
  return <KnownPanel key={listKey} {...props} listKey={listKey} />;
}

export function UnknownList({ onClose, returnFocus }: Pick<PanelProps, 'onClose' | 'returnFocus'>) {
  return (
    <DetailDrawer title="List not found" view="unknown" onClose={onClose} returnFocus={returnFocus}>
      <StatePanel state="empty" title="This list does not exist" description="Check the link, or close this panel and open the list from its count." />
    </DetailDrawer>
  );
}

export function ActionBox({ text }: { text: string }) {
  return (
    <div className="detail-action">
      <h3>Action</h3>
      <p>{text}</p>
    </div>
  );
}

/** Items with a button in the first column. The whole row also opens with a mouse. */
export function ItemTable({ columns, items, onOpen }: { columns: readonly string[]; items: DetailListItem[]; onOpen: (ref: string) => void }) {
  return (
    <table className="interactive-table detail-list">
      <thead>
        <tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr>
      </thead>
      <tbody>
        {items.map((row) => (
          // The button handles the keyboard; its click bubbles here.
          <tr key={row.ref} onClick={() => onOpen(row.ref)}>
            <td>
              <button type="button" className="row-open" data-item={row.ref}>{row.title}</button>
              {row.subtitle && <span className="caption">{row.subtitle}</span>}
            </td>
            {row.cells.map((cell, i) => <td key={i}>{cell}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function KnownPanel({
  service, listKey, action, calibration, itemRef, snapshotAt, pageLoading, onOpenItem, onBack, onClose, returnFocus,
}: PanelProps & { listKey: DetailListKey }) {
  const qc = useQueryClient();
  const [input, setInput] = useState('');
  // One value, so a new search and its first page are requested together.
  const [query, setQuery] = useState<DetailListQuery>({ page: 1, search: '' });
  const listRef = useRef<HTMLDivElement>(null);
  const lastItem = useRef(itemRef);
  if (itemRef) lastItem.current = itemRef;

  useEffect(() => {
    const search = input.trim();
    const timer = setTimeout(() => setQuery((q) => (q.search === search ? q : { ...q, page: 1, search })), 250);
    return () => clearTimeout(timer);
  }, [input]);

  const list = useQuery({
    // The collection time is part of the key, so a refreshed page also refreshes the list.
    queryKey: ['detail-list', listKey, query, snapshotAt],
    queryFn: () => dashboardClient.getDetailList(listKey, query),
    enabled: !itemRef && !pageLoading,
    placeholderData: keepPreviousData,
    retry,
  });
  const item = useQuery({
    queryKey: ['detail-item', listKey, itemRef],
    queryFn: () => dashboardClient.getDetailItem(listKey, itemRef!),
    enabled: !!itemRef,
    retry,
  });

  const listAt = list.data?.collectedAt;
  useEffect(() => {
    if (listAt && snapshotAt && Date.parse(listAt) > Date.parse(snapshotAt)) {
      void qc.invalidateQueries({ queryKey: ['service', service] });
    }
  }, [listAt, snapshotAt, qc, service]);

  const { title, columns } = detailList(listKey);

  if (itemRef) {
    const missing = item.error instanceof ApiError && (item.error.status === 404 || item.error.status === 400);
    return (
      <DetailDrawer
        title={item.data?.title ?? (missing ? 'Not on this list' : item.error ? 'Details unavailable' : 'Loading details')}
        caption={item.data?.subtitle}
        view={`item-${itemRef}`}
        onBack={onBack}
        onClose={onClose}
        returnFocus={returnFocus}
      >
        {item.isLoading && <StatePanel state="loading" />}
        {item.error && (missing ? (
          <StatePanel state="empty" title="This item is not on the current list" description="It may have been resolved since the link was made. Go back to see the current list." />
        ) : (
          <LoadError error={item.error} onRetry={() => void item.refetch()} />
        ))}
        {item.data && (
          <>
            {item.data.sections.map((section) => <Section key={section.title} section={section} />)}
            {item.data.link && (
              <a className="button secondary detail-link" href={item.data.link.url} target="_blank" rel="noopener noreferrer">
                {item.data.link.label} <ExternalLink size={15} aria-hidden="true" />
              </a>
            )}
            <p className="caption detail-footnote">
              {item.data.sections.length > 1
                ? `First section collected ${new Date(item.data.collectedAt).toLocaleString()}. The rest is read when you open this panel.`
                : `Collected ${new Date(item.data.collectedAt).toLocaleString()}.`}
            </p>
          </>
        )}
      </DetailDrawer>
    );
  }

  const data = list.data;
  const filtered = !!query.search || query.platform !== undefined;
  const available = data && data.state !== 'unavailable';
  const pageTo = (page: number) => {
    if (!data || list.isPlaceholderData || page < 1 || page > data.pages) return;
    setQuery((q) => ({ ...q, page }));
    listRef.current?.parentElement?.scrollTo(0, 0);
  };

  return (
    <DetailDrawer
      title={title}
      caption={data?.collectedAt && `Collected ${new Date(data.collectedAt).toLocaleString()}`}
      view="list"
      onClose={onClose}
      returnFocus={returnFocus}
      viewFocus={() => Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-item]') ?? [])
        .find((el) => el.dataset.item === lastItem.current)}
    >
      {!data && !list.error && <StatePanel state="loading" />}
      {list.error && <LoadError error={list.error} onRetry={() => void list.refetch()} />}
      {data?.state === 'unavailable' && !list.error && (
        <StatePanel state="unsupported" title="This list is unavailable" description={data.reason} />
      )}
      {available && !list.error && (
        <div ref={listRef} aria-busy={list.isPlaceholderData}>
          {calibration && <p className="detail-notice">{calibration}</p>}
          {action && <ActionBox text={action} />}
          {data.state === 'stale' && <p className="detail-notice">{data.reason}</p>}
          {data.truncated && (
            <p className="detail-notice">Not all {data.total.toLocaleString()} items are stored. Search covers only the stored ones.</p>
          )}
          {data.notes?.map((note) => <p key={note} className="detail-notice">{note}</p>)}
          <div className="detail-list-tools">
            <label className="search-field">
              <Search size={16} aria-hidden="true" />
              <span className="vh">Search this list</span>
              <input
                type="search"
                placeholder="Search this list"
                maxLength={DETAIL_MAX_SEARCH}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || !input) return;
                  e.preventDefault();
                  setInput('');
                }}
              />
            </label>
            <span className="caption" role="status">
              {filtered ? `${data.matches.toLocaleString()} of ${data.total.toLocaleString()} match` : `${data.total.toLocaleString()} total`}
            </span>
          </div>
          {data.platforms && (data.platforms.length > 1 || query.platform !== undefined) && (
            <div className="filter-chips detail-filter" role="group" aria-label="Filter by platform">
              {[undefined, ...data.platforms.map((p) => p.platform)].map((platform) => (
                <button
                  key={platform ?? ''}
                  type="button"
                  className={`filter-chip${query.platform === platform ? ' active' : ''}`}
                  aria-pressed={query.platform === platform}
                  onClick={() => setQuery((q) => ({ ...q, page: 1, platform }))}
                >
                  {platform === undefined ? 'All platforms' : `${platform} (${data.platforms!.find((p) => p.platform === platform)!.count.toLocaleString()})`}
                </button>
              ))}
            </div>
          )}
          {data.items.length === 0 ? (
            <StatePanel
              state="empty"
              title={filtered ? 'No matches' : 'Nothing on this list'}
              description={filtered ? 'Try another search or platform.' : 'The latest collection found no items.'}
            />
          ) : (
            <ItemTable columns={columns} items={data.items} onOpen={onOpenItem} />
          )}
          {data.pages > 1 && (
            <nav className="detail-pager" aria-label="List pages">
              {/* aria-disabled keeps keyboard focus on the button at the first and last page. */}
              <button type="button" className="button secondary" aria-disabled={data.page <= 1} onClick={() => pageTo(data.page - 1)}>Previous</button>
              <span className="caption">
                {((data.page - 1) * DETAIL_PAGE_SIZE + 1).toLocaleString()}–{((data.page - 1) * DETAIL_PAGE_SIZE + data.items.length).toLocaleString()} of {data.matches.toLocaleString()}
              </span>
              <button type="button" className="button secondary" aria-disabled={data.page >= data.pages} onClick={() => pageTo(data.page + 1)}>Next</button>
            </nav>
          )}
        </div>
      )}
    </DetailDrawer>
  );
}

function LoadError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  if (error instanceof ApiError && error.status === 403) {
    return <StatePanel state="permission" title="You cannot open this" description={error.message} />;
  }
  return (
    <StatePanel
      state="failed"
      title="Could not load this"
      description={error.message}
      action={<button type="button" className="button secondary" onClick={onRetry}>Try again</button>}
    />
  );
}

function Section({ section }: { section: DetailSection }) {
  return (
    <section className="detail-section">
      <h3>{section.title}</h3>
      {section.fields && (
        <dl className="detail-meta-grid">
          {section.fields.map(({ label, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {section.values && (
        <ul className="detail-values">
          {section.values.map((value, i) => <li key={i}>{value}</li>)}
        </ul>
      )}
      {section.note && <p className={section.state === 'ready' ? 'caption' : 'detail-notice'}>{section.note}</p>}
    </section>
  );
}
