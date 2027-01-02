import { z } from 'zod';
import { buildList, day, portalLink, text, words, type StoredItem, type StoredList } from './core';
import type { LiveKind } from './live';

const newestFirst = (a: StoredItem, b: StoredItem) => b.cells[1].localeCompare(a.cells[1]) || a.title.localeCompare(b.title);
const linked = (url: unknown) => {
  const link = portalLink(url);
  return link ? { link } : {};
};

function severityItem(row: any, i: number, noun: string, tags: string[], link: unknown): StoredItem {
  const id = text(row.id);
  return {
    id: id || `row-${i}`, ...(id ? { live: id } : {}), ...linked(link), tags,
    title: text(row.displayName ?? row.title) || `Untitled ${noun}`,
    cells: [words(row.severity), day(row.createdDateTime)],
    sections: [{
      title: 'At last collection', state: 'ready', fields: [
        { label: 'Severity', value: words(row.severity) },
        { label: 'Status', value: words(row.status) },
        { label: 'Created', value: day(row.createdDateTime) },
        { label: 'Last updated', value: day(row.lastUpdateDateTime) },
      ],
    }],
  };
}

/**
 * At the limit, the total of a narrower list is a minimum too. When nothing was found, the KPI is
 * n/a, so the list has no total and cannot open as an empty, complete-looking list.
 */
function queueList(source: 'incidents' | 'mail-alerts' | 'dlp-alerts', items: StoredItem[], tags: string[], notes: StoredList['notes'], truncated: boolean): StoredList {
  const list = buildList(source, items, tags, { notes });
  if (truncated) for (const tag of tags) if (!list.totals[tag]) delete list.totals[tag];
  return list;
}

/** `unassigned` has the rows that the unassigned card counts. Without it, that card has no list. */
export const incidentList = (open: any[], notes: StoredList['notes'] = [], truncated = false, unassigned?: Set<any>): StoredList => queueList(
  'incidents',
  open.map((row, i) => severityItem(row, i, 'incident',
    ['all', ...(row.severity === 'high' ? ['high'] : []), ...(unassigned?.has(row) ? ['unassigned'] : [])], row.incidentWebUrl)).sort(newestFirst),
  ['all', 'high', ...(unassigned ? ['unassigned'] : [])], notes, truncated,
);

export const alertList = (
  source: 'mail-alerts' | 'dlp-alerts', open: any[], notes: StoredList['notes'], truncated: boolean,
  isStale?: (row: any) => boolean, unassigned?: Set<any>,
): StoredList => queueList(
  source,
  open.map((row, i) => severityItem(row, i, 'alert',
    ['all', ...(isStale?.(row) ? ['stale'] : []), ...(unassigned?.has(row) ? ['unassigned'] : [])], row.alertWebUrl)).sort(newestFirst),
  ['all', ...(isStale ? ['stale'] : []), ...(unassigned ? ['unassigned'] : [])], notes, truncated,
);

export const caseList = (active: any[], isOld: (row: any) => boolean): StoredList => buildList(
  'cases',
  active.map((row, i): StoredItem => {
    const id = text(row.id);
    return {
      id: id || `row-${i}`, ...(id ? { live: id } : {}),
      title: text(row.displayName) || 'Untitled case',
      tags: isOld(row) ? ['all', 'old'] : ['all'],
      cells: [day(row.createdDateTime), day(row.lastModifiedDateTime)],
      sections: [{
        title: 'Case', state: 'ready', fields: [
          { label: 'Status', value: words(row.status) },
          { label: 'Created', value: day(row.createdDateTime) },
          { label: 'Last changed', value: day(row.lastModifiedDateTime) },
          { label: 'Description', value: text(row.description, 500) || 'Not set' },
        ],
      }],
    };
  }).sort((a, b) => a.cells[0].localeCompare(b.cells[0]) || a.title.localeCompare(b.title)),
  ['all', 'old'],
);

export const QUARANTINE_MAX = 5000;

// Fixed text without parameters. Uses the same location rule and period as the QUARANTINED count.
export const QUARANTINE_QUERY = `EmailEvents
| where Timestamp >= ago(30d)
| extend loc = iff(isnotempty(LatestDeliveryLocation), LatestDeliveryLocation, DeliveryLocation)
| where loc =~ "Quarantine"
| project Timestamp, NetworkMessageId, SenderFromAddress, RecipientEmailAddress, Subject, ThreatTypes, EmailDirection
| order by Timestamp desc
| take ${QUARANTINE_MAX}`;

const stamp = (value: string) => `${day(value)} ${/T(\d{2}:\d{2})/.exec(value)?.[1] ?? ''}`.trim();

export const INBOX_MAX = 5000;
const exposed = z.object({
  Timestamp: z.string(), NetworkMessageId: z.string().nullish(), SenderFromAddress: z.string().nullish(),
  RecipientEmailAddress: z.string().nullish(), Subject: z.string().nullish(), ThreatTypes: z.string().nullish(), Location: z.string().nullish(),
});

/** One item per message and recipient. Like the quarantine list, this source needs Hub.TraceReader. */
export function inboxList(raw: unknown[], counted: number): StoredList {
  const rows = exposed.array().max(INBOX_MAX).parse(raw);
  const items = rows.map((m, i): StoredItem => ({
    id: `${text(m.NetworkMessageId) || `row-${i}`}:${text(m.RecipientEmailAddress)}`,
    title: text(m.Subject) || 'No subject',
    subtitle: `${text(m.SenderFromAddress) || 'Unknown sender'} to ${text(m.RecipientEmailAddress) || 'unknown recipient'}`,
    tags: ['all'],
    cells: [text(m.ThreatTypes) || 'Unknown', day(m.Timestamp)],
    sections: [{
      title: 'Message', state: 'ready', fields: [
        { label: 'From', value: text(m.SenderFromAddress) || 'Unknown' },
        { label: 'To', value: text(m.RecipientEmailAddress) || 'Unknown' },
        { label: 'Received (UTC)', value: stamp(m.Timestamp) },
        { label: 'Threat', value: text(m.ThreatTypes) || 'Unknown' },
        { label: 'Last recorded location', value: text(m.Location) || 'Unknown' },
      ],
    }],
  }));
  return buildList('inbox-threats', items, ['all'], rows.length < INBOX_MAX ? {} : { totals: { all: Math.max(counted, rows.length) } });
}

const quarantined = z.object({
  Timestamp: z.string(), NetworkMessageId: z.string().nullish(), SenderFromAddress: z.string().nullish(),
  RecipientEmailAddress: z.string().nullish(), Subject: z.string().nullish(), ThreatTypes: z.string().nullish(), EmailDirection: z.string().nullish(),
});

/** Sender, recipient and subject are stored here only, and this source needs Hub.TraceReader. */
export function quarantineList(raw: unknown[], total: number): StoredList {
  const rows = quarantined.array().max(QUARANTINE_MAX).parse(raw);
  const items = rows.map((m, i): StoredItem => ({
    id: `${text(m.NetworkMessageId) || `row-${i}`}:${text(m.RecipientEmailAddress)}`,
    title: text(m.Subject) || 'No subject',
    subtitle: `${text(m.SenderFromAddress) || 'Unknown sender'} to ${text(m.RecipientEmailAddress) || 'unknown recipient'}`,
    tags: ['all'],
    cells: [text(m.ThreatTypes) || 'None', day(m.Timestamp)],
    sections: [{
      title: 'Message', state: 'ready', fields: [
        { label: 'From', value: text(m.SenderFromAddress) || 'Unknown' },
        { label: 'To', value: text(m.RecipientEmailAddress) || 'Unknown' },
        { label: 'Received (UTC)', value: stamp(m.Timestamp) },
        { label: 'Threat', value: text(m.ThreatTypes) || 'None' },
        { label: 'Direction', value: text(m.EmailDirection) || 'Unknown' },
      ],
    }],
  }));
  const gap = rows.length < QUARANTINE_MAX && rows.length !== total;
  return buildList('quarantine', items, ['all'], {
    totals: { all: total },
    notes: gap ? [{ text: `The count and this list come from two queries a moment apart. The list has ${rows.length.toLocaleString('en-US')} messages.` }] : [],
  });
}

const state = z.object({
  status: z.string().nullish(), assignedTo: z.string().nullish(), classification: z.string().nullish(), determination: z.string().nullish(),
  lastUpdateDateTime: z.string().nullish(), description: z.string().nullish(), recommendedActions: z.string().nullish(),
});
const stateFields = (body: unknown) => {
  const s = state.parse(body);
  return {
    s,
    fields: [
      { label: 'Status now', value: words(s.status) },
      { label: 'Assigned to', value: text(s.assignedTo) || 'Nobody' },
      { label: 'Classification', value: words(s.classification) },
      { label: 'Determination', value: words(s.determination) },
      { label: 'Last updated', value: day(s.lastUpdateDateTime) },
    ],
  };
};

export const incidentKind: LiveKind = {
  id: z.string().regex(/^\d{1,20}$/),
  base: '/security/incidents',
  gone: 'This incident no longer exists in Defender.',
  sections: [{
    title: 'Current state', permission: 'SecurityIncident.Read.All', path: '',
    read: (body) => ({ fields: stateFields(body).fields }),
  }],
};

export const alertKind: LiveKind = {
  id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  base: '/security/alerts_v2',
  gone: 'This alert no longer exists in Defender.',
  sections: [{
    // Evidence is dropped because it names people, devices and files.
    title: 'Current state', permission: 'SecurityAlert.Read.All', path: '',
    read(body) {
      const { s, fields } = stateFields(body);
      return {
        fields: [
          ...fields,
          { label: 'Description', value: text(s.description, 1000) || 'Not provided' },
          { label: 'Recommended actions', value: text(s.recommendedActions, 1000) || 'Not provided' },
        ],
      };
    },
  }],
};

const holds = z.object({ value: z.array(z.object({ displayName: z.string().nullish(), isEnabled: z.boolean().nullish() })) });

export const caseKind: LiveKind = {
  id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
  base: '/security/cases/ediscoveryCases',
  gone: 'This case no longer exists.',
  sections: [{
    title: 'Legal holds', permission: 'eDiscovery.Read.All', path: '/legalHolds',
    read(body) {
      const { value } = holds.parse(body);
      if (!value.length) return { note: 'This case has no legal holds.' };
      return { values: value.slice(0, 20).map((h) => `${text(h.displayName) || 'Unnamed hold'} · ${h.isEnabled === true ? 'on' : h.isEnabled === false ? 'off' : 'state unknown'}`),
        ...(value.length > 20 ? { note: `Showing 20 of ${value.length}.` } : {}) };
    },
  }],
};