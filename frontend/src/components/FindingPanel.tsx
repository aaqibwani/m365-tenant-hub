import type { ServiceSnapshot } from '@hub/shared';
import { StatePanel } from '../components';
import { DetailDrawer } from './DetailDrawer';
import { UnknownList } from './DetailPanel';

// Findings whose table starts with exactly the rows that their KPI counts. I07 is left out
// because its table also has operating systems that did not drop. I06 and I14 have item lists.
const LISTED_FINDINGS = new Set(['I02', 'I26']);

interface FindingList { key: string; title: string; columns: string[]; rows: string[][]; asOf?: string }

/** Lists behind finding KPIs, by KPI label. A table with fewer rows than the count is not offered. */
export function findingLists(snapshot: ServiceSnapshot): Map<string, FindingList> {
  const lists = new Map<string, FindingList>();
  for (const { evidence, kpis, tables } of snapshot.findings ?? []) {
    const count = Number(kpis[0]?.value);
    const table = tables[0];
    if (!LISTED_FINDINGS.has(evidence.id) || !table || !Number.isSafeInteger(count) || count < 1 || table.rows.length < count) continue;
    lists.set(kpis[0].label, {
      key: `finding-${evidence.id}`, title: kpis[0].label, columns: table.columns, rows: table.rows.slice(0, count), asOf: evidence.asOf,
    });
  }
  return lists;
}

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
          <p className="caption detail-total">{list.rows.length.toLocaleString()} total</p>
          {list.rows.map((row, i) => (
            <section key={i} className="detail-section">
              <h3 className="detail-row-title">{row[0]}</h3>
              <dl className="detail-meta-grid">
                {list.columns.slice(1).map((column, c) => (
                  <div key={column}>
                    <dt>{column}</dt>
                    <dd>{row[c + 1]}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </>
      )}
    </DetailDrawer>
  );
}