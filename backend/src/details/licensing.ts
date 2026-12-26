import { buildList, text, type StoredItem, type StoredList } from './core';

export interface Sku { id?: unknown; name: string; total: number; used: number; suspended?: unknown; warning?: unknown }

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