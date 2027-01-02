import { z } from 'zod';
import { buildList, CONCEALED_NOTE, day, isConcealed, portalLink, rowId, text, words, type StoredItem, type StoredList } from './core';
import type { LiveKind } from './live';
import { accountSection } from './users';

export interface UsageRow { owner: string; used: number; quota: number; last?: string; tags: string[]; live?: string; siteId?: unknown }

/** Concealed reports can use a zero GUID for every site, which identifies none of them. */
const usableId = (id: unknown) => (typeof id === 'string' && !/^[0-]*$/.test(id.trim()) ? id.trim().toLowerCase() : undefined);

const size = (b: number) => (!Number.isFinite(b) || b < 0 ? 'Unknown' : b >= 1024 ** 4 ? `${(b / 1024 ** 4).toFixed(1)} TB` : `${(b / 1024 ** 3).toFixed(1)} GB`);
const percent = (r: UsageRow) => (Number.isFinite(r.used) && r.quota > 0 ? `${Math.round((r.used / r.quota) * 100)}%` : '');

/** A readable name for a site URL: its last path segment, or the host for a root site. */
export function siteTitle(url: string): { title: string; subtitle?: string } {
  const link = portalLink(url);
  if (!link) return { title: text(url) || 'Unknown site' };
  const { hostname, pathname } = new URL(link);
  const last = pathname.split('/').filter(Boolean).pop();
  let title = last ?? hostname;
  try {
    title = decodeURIComponent(title);
  } catch { /* keep the encoded form */ }
  return { title: text(title), subtitle: `${hostname}${pathname}`.replace(/\/$/, '') };
}

const NOUN = { mailboxes: 'mailbox', drives: 'account', 'site-storage': 'site' } as const;

/** Rows of a usage report that are near their limit or inactive. */
export function usageList(source: keyof typeof NOUN, rows: UsageRow[], tags: string[]): StoredList {
  const site = source === 'site-storage';
  let concealed = false;
  const items = rows.map((r, i): StoredItem => {
    const masked = isConcealed(r.owner);
    const hidden = masked || !text(r.owner) || r.owner === 'Unavailable';
    if (masked) concealed = true;
    const used = [size(r.used), percent(r)].filter(Boolean).join(' · ');
    return {
      id: masked ? rowId(r.owner.trim().toLowerCase()) : hidden ? rowId(usableId(r.siteId) ?? [r.used, r.quota, r.last]) : r.owner.toLowerCase(),
      ...(hidden ? {} : site ? (r.live ? { live: r.live } : {}) : { live: r.owner }),
      ...(hidden ? { title: `${masked ? 'Concealed' : 'Unnamed'} ${NOUN[source]} ${i + 1}` } : site ? siteTitle(r.owner) : { title: text(r.owner) }),
      ...(site && !hidden && portalLink(r.owner) ? { link: portalLink(r.owner) } : {}),
      tags: r.tags,
      cells: [used, day(r.last, 'Never')],
      sections: [{
        title: 'Storage and activity', state: 'ready', fields: [
          { label: 'Used', value: used },
          { label: site ? 'Reported allocation' : 'Quota', value: r.quota > 0 ? size(r.quota) : 'Unknown' },
          { label: 'Last activity', value: day(r.last, 'Never') },
        ],
      }],
    };
  });
  return buildList(source, items, tags, { notes: concealed ? [{ text: CONCEALED_NOTE }] : [] });
}

/** A mailbox or site at a capacity threshold, or estimated to reach one soon. */
export interface CapacityRow { id: string; label: string; used: string; end: string; fields: { label: string; value: string }[]; live?: string; tags?: string[] }

export function capacityList(source: 'mailbox-capacity' | 'site-growth', rows: CapacityRow[], tags: string[] = ['review']): StoredList {
  const items = rows.map((r): StoredItem => {
    const link = source === 'site-growth' ? portalLink(r.label) : undefined;
    return {
      id: r.id,
      ...(r.live ? { live: r.live } : {}),
      ...(source === 'mailbox-capacity' ? { title: text(r.label) } : link ? siteTitle(link) : { title: 'Unnamed site', subtitle: text(r.id) }),
      ...(link ? { link } : {}),
      tags: r.tags ?? ['review'],
      cells: [r.used, r.end],
      sections: [{ title: 'Capacity estimate', state: 'ready', fields: r.fields }],
    };
  });
  return buildList(source, items, tags);
}

export interface OwnerlessSite { id: string; url: string; group?: string }

/** Microsoft 365 group sites whose group has no user as an owner. */
export function ownerlessSites(sites: OwnerlessSite[]): StoredList {
  const items = sites.map((s): StoredItem => {
    const link = portalLink(s.url);
    const group = text(s.group) || 'Unnamed group';
    return {
      id: s.id, live: s.id, ...siteTitle(s.url), ...(link ? { link } : {}), tags: ['all'], cells: [group],
      sections: [{
        title: 'Ownership', state: 'ready', fields: [
          { label: 'Connected group', value: group },
          { label: 'User owners', value: 'None' },
        ],
      }],
    };
  });
  return buildList('ownerless-sites', items.sort((a, b) => a.title.localeCompare(b.title)), ['all']);
}

export interface SiteRecord { id: string; url?: string; last?: number; live: boolean; tags: string[] }

export function siteList(sites: SiteRecord[], tags: string[]): StoredList {
  let concealed = false;
  const items = sites.map((s, i): StoredItem => {
    const hidden = !s.url || isConcealed(s.url);
    if (isConcealed(s.url)) concealed = true;
    const link = hidden ? undefined : portalLink(s.url);
    const last = s.last === undefined ? 'Unknown' : new Date(s.last).toISOString().slice(0, 10);
    return {
      id: s.live ? s.id : rowId(usableId(s.id) ?? [s.url, s.last]),
      ...(s.live ? { live: s.id } : {}),
      ...(hidden ? { title: `Unnamed site ${i + 1}` } : siteTitle(s.url!)),
      ...(link ? { link } : {}),
      tags: s.tags,
      cells: [last],
      sections: [{
        title: 'Activity', state: 'ready', fields: [
          { label: 'Last activity', value: last },
          { label: 'Source', value: s.live ? 'Live site inventory' : 'Usage report' },
        ],
      }],
    };
  });
  return buildList('sites', items.sort((a, b) => a.title.localeCompare(b.title)), tags, { notes: concealed ? [{ text: CONCEALED_NOTE }] : [] });
}

// Only plain sign-in names go into a path. Anything else shows stored fields only.
const address = z.string().max(256).regex(/^[A-Za-z0-9][A-Za-z0-9._'+!-]*@[A-Za-z0-9.-]+$/);

const settings = z.object({
  timeZone: z.string().nullish(), userPurpose: z.unknown(),
  automaticRepliesSetting: z.object({ status: z.string().nullish() }).nullish(),
});

export const mailboxKind: LiveKind = {
  id: address,
  base: '/users',
  gone: 'This mailbox or account no longer exists.',
  sections: [accountSection, {
    // The response also has the automatic reply text. Only its on/off state is read.
    title: 'Mailbox settings', permission: 'MailboxSettings.Read', path: '/mailboxSettings',
    read(body) {
      const s = settings.parse(body);
      const purpose = typeof s.userPurpose === 'string' ? s.userPurpose : (s.userPurpose as { value?: unknown } | null)?.value;
      const replies = s.automaticRepliesSetting?.status;
      return {
        fields: [
          { label: 'Mailbox type', value: words(purpose) },
          { label: 'Automatic replies', value: replies === 'disabled' ? 'Off' : replies === 'alwaysEnabled' ? 'On' : replies === 'scheduled' ? 'Scheduled' : 'Unknown' },
          { label: 'Time zone', value: text(s.timeZone) || 'Not set' },
        ],
      };
    },
  }],
};

const drives = z.object({ value: z.array(z.object({
  driveType: z.string().nullish(), lastModifiedDateTime: z.string().nullish(),
  quota: z.object({ used: z.number().nullish(), total: z.number().nullish(), state: z.string().nullish() }).nullish(),
})) });

export const driveKind: LiveKind = {
  id: address,
  base: '/users',
  gone: 'This account or its OneDrive no longer exists.',
  sections: [accountSection, {
    title: 'OneDrive now', permission: 'Files.Read.All or Sites.Read.All', path: '/drives',
    read(body) {
      const { value } = drives.parse(body);
      const drive = value.find((d) => d.driveType === 'business') ?? value[0];
      if (!drive) return { note: 'This account has no OneDrive.' };
      return {
        fields: [
          { label: 'Used', value: size(drive.quota?.used ?? NaN) },
          { label: 'Quota', value: size(drive.quota?.total ?? NaN) },
          { label: 'Quota state', value: words(drive.quota?.state) },
          { label: 'Last changed', value: day(drive.lastModifiedDateTime) },
        ],
      };
    },
  }],
};

const site = z.object({
  displayName: z.string().nullish(), description: z.string().nullish(), createdDateTime: z.string().nullish(), lastModifiedDateTime: z.string().nullish(),
});

export const siteKind: LiveKind = {
  id: z.string().max(256).regex(/^[a-z0-9.-]+,[0-9a-f-]{36},[0-9a-f-]{36}$/i),
  base: '/sites',
  gone: 'This site no longer exists.',
  sections: [{
    title: 'Site', permission: 'Sites.Read.All', path: '',
    read(body) {
      const s = site.parse(body);
      return {
        fields: [
          { label: 'Name', value: text(s.displayName) || 'Not set' },
          { label: 'Created', value: day(s.createdDateTime) },
          { label: 'Last modified', value: day(s.lastModifiedDateTime) },
          { label: 'Description', value: text(s.description, 500) || 'Not set' },
        ],
      };
    },
  }],
};