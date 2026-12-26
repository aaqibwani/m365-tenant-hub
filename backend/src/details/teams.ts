import { z } from 'zod';
import { buildList, day, isConcealed, text, words, type StoredItem, type StoredList } from './core';
import type { LiveKind } from './live';
import { ownersSection } from './users';

export interface TeamRecord {
  id: string; name?: string | null; tags: string[]; lastActivity?: string | null; visibility?: string | null;
  activeUsers?: number; guests?: number; sharedChannels?: number;
}

const uuid = z.string().uuid();

export function teamList(teams: TeamRecord[], tags: string[], notes: StoredList['notes']): StoredList {
  const items = teams.map((t): StoredItem => {
    const last = day(t.lastActivity);
    const visibility = words(t.visibility);
    const count = (n?: number) => (n === undefined ? 'Unknown' : n.toLocaleString('en-US'));
    return {
      id: t.id,
      ...(uuid.safeParse(t.id).success ? { live: t.id } : {}),
      title: isConcealed(t.name) ? 'Concealed team name' : text(t.name) || 'Unnamed team',
      tags: t.tags,
      cells: [last, visibility],
      sections: [{
        title: 'Activity', state: 'ready', fields: [
          { label: 'Last activity', value: last },
          { label: 'Visibility', value: visibility },
          { label: 'Active users, 180 days', value: count(t.activeUsers) },
          { label: 'Guests, 180 days', value: count(t.guests) },
          { label: 'Active shared channels, 180 days', value: count(t.sharedChannels) },
          ...(t.tags.includes('ownerless') ? [{ label: 'Owner', value: 'None at last collection' }] : []),
        ],
      }],
    };
  });
  return buildList('teams', items.sort((a, b) => a.title.localeCompare(b.title)), tags, { notes });
}

/** Apps with a version that waits for review. */
export function pendingApps(apps: any[]): StoredList {
  return buildList('teams-apps', apps.map((a, i): StoredItem => {
    const version = a.appDefinitions.find((d: any) => d?.publishingState === 'submitted');
    return {
      id: text(a.id) || `row-${i}`,
      title: text(version?.displayName) || text(a.displayName) || 'Unnamed app',
      tags: ['all'],
      cells: [text(version?.version) || 'Unknown'],
      sections: [{
        title: 'Submission', state: 'ready', fields: [
          { label: 'Version', value: text(version?.version) || 'Unknown' },
          { label: 'State', value: 'Submitted for review' },
          { label: 'Description', value: text(version?.shortDescription) || 'Not provided' },
        ],
      }],
    };
  }).sort((a, b) => a.title.localeCompare(b.title)), ['all']);
}

const group = z.object({
  description: z.string().nullish(), visibility: z.string().nullish(), createdDateTime: z.string().nullish(),
});

export const teamKind: LiveKind = {
  id: uuid,
  base: '/groups',
  gone: 'This team no longer exists.',
  sections: [
    {
      title: 'Team',
      permission: 'Group.Read.All',
      path: '?$select=description,visibility,createdDateTime',
      read(body) {
        const g = group.parse(body);
        return {
          fields: [
            { label: 'Visibility now', value: words(g.visibility) },
            { label: 'Created', value: day(g.createdDateTime) },
            { label: 'Description', value: text(g.description, 500) || 'Not set' },
          ],
        };
      },
    },
    ownersSection('Group.Read.All and User.Read.All'),
  ],
};