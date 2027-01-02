import type { Kpi, ServiceSnapshot } from '@hub/shared';
import { StatePanel } from '../components';
import { DetailDrawer } from './DetailDrawer';
import { ActionBox, UnknownList } from './DetailPanel';

// Findings whose table starts with exactly the rows that their KPI counts. I06, I14 and I26 have item lists.
const LISTED_FINDINGS = new Set(['I02', 'I07']);

interface FindingList { key: string; title: string; columns: string[]; rows: string[][]; asOf?: string; action: string }

/** Lists behind finding KPIs, by KPI label. A table with fewer rows than the count is not offered. */
export function findingLists(snapshot: ServiceSnapshot): Map<string, FindingList> {
  const lists = new Map<string, FindingList>();
  for (const { evidence, kpis, tables } of snapshot.findings ?? []) {
    const count = Number(kpis[0]?.value);
    const table = tables[0];
    if (!LISTED_FINDINGS.has(evidence.id) || !table || !Number.isSafeInteger(count) || count < 1 || table.rows.length < count) continue;
    lists.set(kpis[0].label, {
      key: `finding-${evidence.id}`, title: kpis[0].label, columns: table.columns, rows: table.rows.slice(0, count), asOf: evidence.asOf, action: evidence.action,
    });
  }
  return lists;
}

/** The recommended action of the matching KPI, or of the insight whose main KPI matches. */
export const insightAction = (snapshot: ServiceSnapshot, matches: (k: Kpi) => boolean): string | undefined =>
  snapshot.kpis.find(matches)?.action ?? snapshot.findings?.find(({ kpis }) => kpis[0] && matches(kpis[0]))?.evidence.action;

export function FindingPanel({ snapshot, panel, loading, onClose, returnFocus }: {
  snapshot?: ServiceSnapshot; panel: string; loading: boolean; onClose: () => void; returnFocus: () => HTMLElement | null | undefined;
}) {
  const list = snapshot && [...findingLists(snapshot).values()].find((l) => l.key === panel);
  if (!list && !loading) return <UnknownList onClose={onClose} returnFocus={returnFocus} />;
  return (
    <DetailDrawer
      title={list?.title ?? 'Loading details'}
      caption={list?.asOf && `As of ${new Date(list.asOf).toLocaleString()}`}
      view="finding"
      onClose={onClose}
      returnFocus={returnFocus}
    >
      {!list ? <StatePanel state="loading" /> : (
        <>
          <ActionBox text={list.action} />
          <p className="caption detail-total">{list.rows.length.toLocaleString()} total</p>
          {list.rows.map((row, i) => (
            <section key={i} className="detail-section">
              <h3 className="detail-row-title">{row[0]}</h3>
              {list.columns.length > 1 && (
                <dl className="detail-meta-grid">
                  {list.columns.slice(1).map((column, c) => (
                    <div key={column}>
                      <dt>{column}</dt>
                      <dd>{row[c + 1]}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
          ))}
        </>
      )}
    </DetailDrawer>
  );
}