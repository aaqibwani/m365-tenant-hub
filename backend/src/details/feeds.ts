import { buildList, day, text, type StoredItem, type StoredList } from './core';

function timeOf(value: unknown): number {
  const match = typeof value === 'string' ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/i.exec(value) : null;
  if (!match) return Number.NaN;
  const t = Date.parse(match[1] ? match[0] : `${match[0]}Z`);
  return t > Date.UTC(2000, 0, 1) ? t : Number.NaN;
}

const field = (row: Record<string, unknown>, name: string) => {
  const key = Object.keys(row).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : row[key];
};

const ago = (now: number, t: number) => {
  if (!Number.isFinite(t)) return '—';
  const min = Math.round((now - t) / 60_000);
  return min < 120 ? `${min} min` : `${(min / 60).toFixed(1)} h`;
};

export function mailDeliveryList(rows: { recipientAddress?: string; status: string; receivedDateTime: string }[]): StoredList {
  const now = Date.now();
  const items: StoredItem[] = rows.map((r, i): StoredItem => ({
    id: r.recipientAddress?.toLowerCase() ?? `row-${i}`,
    title: text(r.recipientAddress, 120) || 'Recipient unavailable',
    subtitle: r.status,
    cells: [text(r.status, 32), ago(now, timeOf(r.receivedDateTime))],
    tags: ['all'],
    sections: [],
  }));
  return buildList('mail-delivery', items, ['all'], { totals: { all: items.length } });
}

export function quarantineRequestList(rows: Record<string, unknown>[], now: number): StoredList {
  const items: StoredItem[] = rows.map((r, i): StoredItem => {
    const user = text(field(r, 'QuarantinedUser') ?? field(r, 'RecipientAddress'), 120) || `Request ${i + 1}`;
    const expires = timeOf(field(r, 'Expires'));
    return {
      id: text(field(r, 'Identity') ?? field(r, 'MessageId'), 120) || `row-${i}`,
      title: user,
      subtitle: 'Requested release',
      cells: ['Requested', expires > now ? `in ${Math.round((expires - now) / 3_600_000)} h` : 'Expired'],
      tags: ['all'],
      sections: [],
    };
  });
  return buildList('quarantine-requests', items, ['all'], { totals: { all: items.length } });
}

export function policyDeploymentList(rows: Record<string, unknown>[]): StoredList {
  const count = (row: Record<string, unknown>, name: string) => {
    const v = field(row, name);
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
  };
  const items: StoredItem[] = rows.map((r, i): StoredItem => {
    const errors = count(r, 'NumberOfErrorDevices');
    const conflicts = count(r, 'NumberOfConflictDevices');
    return {
      id: text(field(r, 'PolicyId'), 80) || `policy-${i}`,
      title: text(field(r, 'PolicyName'), 160) || 'Policy',
      subtitle: `${errors + conflicts} affected`,
      cells: [String(errors), String(conflicts)],
      tags: ['all'],
      sections: [],
    };
  });
  return buildList('policy-deployment', items, ['all'], { totals: { all: items.length } });
}

export function directRoutingList(
  failed: { finalSipCode?: number; trunkFullyQualifiedDomainName?: string; callType?: string; inviteDateTime?: string }[],
  grouped: Map<string, typeof failed>,
): StoredList {
  const items: StoredItem[] = [...grouped.entries()].flatMap(([key, rows]) => rows.slice(0, 20).map((r, i): StoredItem => ({
    id: `${key}-${i}`,
    title: key,
    subtitle: `SIP ${r.finalSipCode ?? '—'}`,
    cells: [String(r.finalSipCode ?? '—'), day(r.inviteDateTime)],
    tags: ['all'],
    sections: [],
  })));
  return buildList('direct-routing', items, ['all'], { totals: { all: failed.length } });
}

export function audioQualityList(samples: { id: string; jitterMs: number }[]): StoredList {
  const items: StoredItem[] = samples.map((s, i): StoredItem => ({
    id: `${s.id}-${i}`,
    title: `Call ${s.id.slice(0, 8)}…`,
    subtitle: `${s.jitterMs.toFixed(1)} ms jitter`,
    cells: [`${s.jitterMs.toFixed(1)} ms`, 'Audio'],
    tags: ['all'],
    sections: [],
  }));
  return buildList('audio-quality', items, ['all'], { totals: { all: items.length } });
}