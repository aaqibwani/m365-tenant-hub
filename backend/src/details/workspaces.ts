import { z } from 'zod';
import type { DormantRow, OwnershipRow, Scope, Workspace } from '../collectors/workspaces';
import { buildList, isConcealed, portalLink, text, type StoredItem, type StoredList } from './core';
import { siteTitle } from './storage';

const uuid = z.string().uuid();
const date = (at: number) => new Date(at).toISOString().slice(0, 10);
const byTitle = (a: StoredItem, b: StoredItem) => a.title.localeCompare(b.title);

/** A team opens by its group. A group site opens by its site, and keeps the group as a field. */
function identity(scope: Scope, { id, name, site }: Workspace) {
  const link = portalLink(site?.url);
  const group = isConcealed(name) ? 'Concealed name' : text(name) || (scope === 'teams' ? 'Unnamed team' : 'Unnamed group');
  return {
    group,
    item: scope === 'teams' || !site
      ? { id, ...(uuid.safeParse(id).success ? { live: id } : {}), title: group, ...(link ? { link } : {}) }
      : { id: site.id, live: site.id, ...siteTitle(site.url), ...(link ? { link } : {}) },
  };
}

export function ownershipList(scope: Scope, rows: OwnershipRow[]): StoredList {
  return buildList(scope === 'teams' ? 'team-ownership' : 'site-ownership', rows.map(({ space, owners, since }): StoredItem => {
    const { group, item } = identity(scope, space);
    return {
      ...item, tags: ['all'], cells: [owners ? 'One' : 'None', date(since)],
      sections: [{
        title: 'Ownership', state: 'ready', fields: [
          { label: scope === 'teams' ? 'Team' : 'Connected group', value: group },
          { label: 'Enabled internal owners', value: owners ? 'One' : 'None' },
          { label: 'First seen', value: date(since) },
        ],
        note: 'Guests, disabled accounts and apps do not count as enabled internal owners.',
      }],
    };
  }).sort((a, b) => b.cells[0].localeCompare(a.cells[0]) || byTitle(a, b)), ['all']);
}

export function dormantList(scope: Scope, rows: DormantRow[]): StoredList {
  return buildList(scope === 'teams' ? 'dormant-teams' : 'dormant-sites', [...rows].sort((a, b) => a.last - b.last).map(({ space, last, guests }): StoredItem => {
    const { group, item } = identity(scope, space);
    return {
      ...item, tags: ['all'], cells: [date(last), guests.toLocaleString('en-US')],
      sections: [{
        title: 'Activity and guests', state: 'ready', fields: [
          { label: scope === 'teams' ? 'Team' : 'Connected group', value: group },
          { label: 'Last known activity', value: date(last) },
          ...(typeof space.teamsLast === 'number' ? [{ label: 'Last Teams activity', value: date(space.teamsLast) }] : []),
          { label: 'Direct guests', value: guests.toLocaleString('en-US') },
        ],
      }],
    };
  }), ['all']);
}
