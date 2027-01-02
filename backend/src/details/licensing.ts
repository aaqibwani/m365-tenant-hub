import { buildList, text, words, type StoredItem, type StoredList } from './core';
import { person } from './users';

export interface Sku { id?: unknown; name: string; total: number; used: number; suspended?: unknown; warning?: unknown }

export interface LicenseError {
  key: string; userId: string; name?: unknown; upn?: unknown; sku: string; product: string; error: string; state: string; since: number;
}

const ERRORS: Record<string, string> = {
  CountViolation: 'Not enough seats',
  MutuallyExclusiveViolation: 'Conflicting service plans',
  DependencyViolation: 'Another license depends on this one, or is missing',
  ProhibitedInUsageLocationViolation: 'Not available in the usage location',
  UniquenessViolation: 'Duplicate proxy address',
};

/** One item per failure, like the KPI. The same user can be on the list for several products. */
export function licenseErrorList(rows: LicenseError[]): StoredList {
  return buildList('license-errors', rows.map((r): StoredItem => {
    const product = text(r.product) || 'Unknown license';
    const error = Object.hasOwn(ERRORS, r.error) ? ERRORS[r.error] : words(r.error);
    const since = new Date(r.since).toISOString().slice(0, 16).replace('T', ' ');
    return {
      id: r.key, live: r.userId, ...person(r.name, r.upn), tags: ['all'], cells: [product, error, since.slice(0, 10)],
      sections: [{
        title: 'License assignment', state: 'ready', fields: [
          { label: 'License', value: product },
          { label: 'Error', value: error },
          { label: 'Error code', value: text(r.error) },
          { label: 'State', value: words(r.state) },
          { label: 'Since (UTC)', value: since },
        ],
      }],
    };
  }).sort((a, b) => a.cells[0].localeCompare(b.cells[0]) || a.cells[1].localeCompare(b.cells[1]) || a.title.localeCompare(b.title)), ['all']);
}

export function skuList(skus: Sku[], isLow: (s: Sku) => boolean, isOver: (s: Sku) => boolean): StoredList {
  const n = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US') : 'Unknown');
  const items = skus.flatMap((s, i): StoredItem[] => {
    const tags = [...(isLow(s) ? ['low'] : []), ...(isOver(s) ? ['over'] : [])];
    if (!tags.length) return [];
    return [{
      id: text(s.id) || `row-${i}`, title: text(s.name) || 'Unknown license', tags,
      cells: [`${n(s.used)} of ${n(s.total)}`, n(s.total - s.used)],
      sections: [{
        title: 'Seats', state: 'ready', fields: [
          { label: 'Enabled', value: n(s.total) },
          { label: 'Assigned', value: n(s.used) },
          { label: 'Available', value: n(s.total - s.used) },
          { label: 'In grace period', value: n(s.warning) },
          { label: 'Suspended', value: n(s.suspended) },
        ],
      }],
    }];
  });
  return buildList('skus', items.sort((a, b) => a.title.localeCompare(b.title)), ['low', 'over']);
}