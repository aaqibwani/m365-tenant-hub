import {
  detailList, pageDetailItems, platformCounts, type DetailListKey, type DetailListPage, type DetailListQuery, type DetailSection, type DetailSource, type EntityDetail,
} from '@hub/shared';
import { ApiError } from '../api';

// Fictional Contoso items behind the demo counts. Most are generated, so that each list has as many items as its count.

const dateAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

interface DemoItem {
  title: string; subtitle?: string; cells: string[]; tags: string[]; link?: EntityDetail['link']; sections: DetailSection[];
}

type Fields = Record<string, string>;
const section = (title: string, fields: Fields): DetailSection =>
  ({ title, state: 'ready', fields: Object.entries(fields).map(([label, value]) => ({ label, value })) });
const values = (title: string, items: string[]): DetailSection => ({ title, state: 'ready', values: items });
const range = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
const pick = <T>(from: readonly T[], i: number) => from[i % from.length];
/** Marks exactly `count` of `total` positions, evenly spread. */
const spread = (i: number, count: number, total: number) => Math.floor(((i + 1) * count) / total) > Math.floor((i * count) / total);
const byTitle = (a: DemoItem, b: DemoItem) => a.title.localeCompare(b.title);
const newestFirst = (a: DemoItem, b: DemoItem) => b.cells[1].localeCompare(a.cells[1]) || byTitle(a, b);

const FIRST = 'Adele Alex Amara Anton Bianca Brent Carla Cora Dario Diego Elena Emil Farah Felix Grady Greta Hana Hugo Ines Isaac Jonas Joni Kai Kira Lena Lidia Lynne Marco Megan Mira Nadia Nestor Olga Omar Patti Petra Quinn Rafael Rosa Samir Sofia Tomas Uma Viktor Wanda Yara Yusuf Zoe'.split(' ');
const LAST = 'Abrams Archie Baptiste Bowen Calder Castell Dahl Dumont Eklund Farrow Fernandez Gale Hallberg Holloway Ibarra Jansen Kessler Lindqvist Lorenz Marsh Moreau Navarro Nyberg Okafor Petrov Quist Reyes Robbins Siciliani Solberg Tanaka Ulrich Vance Weller Wilke Yilmaz'.split(' ');
const DEPARTMENTS = ['Finance', 'Marketing', 'Engineering', 'Retail', 'Warehouse', 'Human Resources', 'IT Support', 'Legal'];

const person = (i: number) => {
  const name = `${pick(FIRST, i)} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}`;
  return { name, user: name.toLowerCase().replace(' ', '.') };
};
const upn = (i: number) => `${person(i).user}@contoso.com`;

/** Age in days that puts exactly the given number of items in the 30, 90 and 180 day windows. */
const ageOf = (i: number, [d30, d90, d180]: readonly number[]) =>
  (i < d30 ? i % 30 : i < d90 ? 30 + (i % 60) : i < d180 ? 90 + (i % 90) : 180 + (i % 400));
const windows = (age: number) => [30, 90, 180].map((d) => `${age < d ? 'active' : 'inactive'}-${d}`);

const account = (department: string, more: Fields = {}) => section('Account', {
  'Sign-in': 'Enabled', Department: department, 'Job title': 'Not set', Created: dateAgo(420), 'Synced from on-premises': 'No', ...more,
});

// The KPI, chart and list all use these rows. Admins first and then by name, as the API sorts them.
const NO_MFA: { name: string; user: string; admin?: boolean; department: string; reset?: boolean; groups: string[] }[] = [
  { name: 'Backup Service Admin', user: 'svc-backup-admin', admin: true, department: 'IT Operations', groups: ['Exchange Administrator', 'Service accounts'] },
  { name: 'Temp Helpdesk', user: 'temp.helpdesk', admin: true, department: 'IT Support', groups: ['Helpdesk Administrator', 'IT Support'] },
  { name: 'Adele Marsh', user: 'adele.marsh', department: 'Retail', groups: ['All Employees', 'Retail'] },
  { name: 'Brent Okafor', user: 'brent.okafor', department: 'Warehouse', groups: ['All Employees', 'Warehouse'] },
  { name: 'Carla Nyberg', user: 'carla.nyberg', department: 'Marketing', reset: true, groups: ['All Employees', 'Marketing'] },
  { name: 'Diego Siciliani', user: 'diego.siciliani', department: 'Finance', reset: true, groups: ['All Employees', 'Finance'] },
  { name: 'Hana Petrov', user: 'hana.petrov', department: 'Retail', groups: ['All Employees', 'Retail'] },
  { name: 'Johanna Lorenz', user: 'johanna.lorenz', department: 'Engineering', groups: ['All Employees', 'Engineering'] },
  { name: 'Lobby Kiosk', user: 'kiosk.lobby', department: 'Facilities', groups: ['Shared devices'] },
  { name: 'Megan Bowen', user: 'megan.bowen', department: 'Marketing', reset: true, groups: ['All Employees', 'Marketing'] },
  { name: 'Nestor Wilke', user: 'nestor.wilke', department: 'Engineering', groups: ['All Employees', 'Engineering'] },
  { name: 'Omar Lindqvist', user: 'omar.lindqvist', department: 'Warehouse', groups: ['All Employees', 'Warehouse'] },
  { name: 'Patti Fernandez', user: 'patti.fernandez', department: 'Human Resources', reset: true, groups: ['All Employees', 'HR'] },
  { name: 'Training Room 2', user: 'training.room2', department: 'Facilities', groups: ['Shared devices'] },
];
export const DEMO_NO_MFA = { total: NO_MFA.length, admins: NO_MFA.filter((u) => u.admin).length };

/** Quarantined messages per day, oldest first. The chart and the list both use it. */
export const DEMO_QUARANTINED = [13, 16, 17, 14, 17, 8, 7, 16, 17, 21, 16, 14, 9, 8, 17, 19, 18, 15, 17, 9, 8, 17, 21, 24, 19, 18, 10, 11, 44, 58];

const portal = (path: string) => ({ label: 'Open in Microsoft portal', url: `https://security.microsoft.com/${path}` });

const alert = (title: string, severity: string, age: number, tags: string[], assigned: string, about: string): DemoItem => ({
  title, tags, link: portal('alerts'), cells: [severity, dateAgo(age)],
  sections: [
    section('At last collection', { Severity: severity, Status: 'New', Created: dateAgo(age), 'Last updated': dateAgo(0) }),
    section('Current state', { 'Status now': 'New', 'Assigned to': assigned, Classification: 'Unknown', Determination: 'Unknown', 'Last updated': dateAgo(0), Description: about }),
  ],
});

const usage = (title: string, used: string, limitLabel: string, limit: string, age: number, tag: string, live: DetailSection[]): DemoItem => ({
  title, tags: [tag], cells: [used, dateAgo(age)],
  sections: [section('Storage and activity', { Used: used, [limitLabel]: limit, 'Last activity': dateAgo(age) }), ...live],
});
const mailboxLive = (i: number, replies: string) =>
  [account(pick(DEPARTMENTS, i)), section('Mailbox settings', { 'Mailbox type': 'User', 'Automatic replies': replies, 'Time zone': 'W. Europe Standard Time' })];
const driveLive = (i: number, used: string, state: string) =>
  [account(pick(DEPARTMENTS, i)), section('OneDrive now', { Used: used, Quota: '1.0 TB', 'Quota state': state, 'Last changed': dateAgo(1) })];

const BIG_SITES = ['MediaAssets', 'ProductEngineering', 'CustomerMigrations', 'BrandDesign', 'FieldOperations', 'LegalDiscovery'];
const SITE_AREAS = ['Benefits', 'Budget', 'Campaigns', 'Compliance', 'Contracts', 'Events', 'Facilities', 'Handbook', 'Inventory', 'Logistics', 'Onboarding', 'Partners', 'Payroll', 'Research', 'Roadmap', 'Safety', 'Suppliers', 'Training'];
const siteLink = (name: string) => ({ label: 'Open site', url: `https://contoso.sharepoint.com/sites/${name}` });
const siteLive = (name: string, age: number) =>
  section('Site', { Name: name, Created: dateAgo(900), 'Last modified': dateAgo(age), Description: 'Not set' });

const TEAM_AREAS = ['Aurora', 'Beacon', 'Cobalt', 'Delta', 'Evergreen', 'Falcon', 'Granite', 'Harbor', 'Indigo', 'Juniper', 'Keystone', 'Lighthouse', 'Meridian', 'Northwind', 'Orchard', 'Pinnacle', 'Quartz', 'Riverside', 'Summit', 'Tundra', 'Umbra', 'Vertex', 'Willow'];
const TEAM_KINDS = ['Project', 'Sales', 'Support', 'Operations', 'Design', 'Finance', 'Research', 'Events'];

const OWNERLESS_SITES = ['Events2005', 'Partners2004', 'Suppliers2006'];
const groupOf = (site: string) => site.replace(/(\d+)$/, ' $1');
const siteItem = (name: string) => ({ title: name, subtitle: `contoso.sharepoint.com/sites/${name}`, link: siteLink(name) });

const weakOwnership = (owners: 'None' | 'One', since: number, label: string, group: string): Pick<DemoItem, 'cells' | 'tags' | 'sections'> => ({
  cells: [owners, dateAgo(since)], tags: ['all', ...(owners === 'None' ? ['none'] : [])],
  sections: [{
    ...section('Ownership', { [label]: group, 'Enabled internal owners': owners, 'First seen': dateAgo(since) }),
    note: 'Guests, disabled accounts and apps do not count as enabled internal owners.',
  }],
});
const dormant = (last: string, guests: string, label: string, group: string, tags: string[]): Pick<DemoItem, 'cells' | 'tags' | 'sections'> => ({
  cells: [last, guests], tags: ['all', ...(tags.includes('inactive-180') ? ['long'] : [])],
  sections: [section('Activity and guests', { [label]: group, 'Last known activity': last, 'Direct guests': guests })],
});
const noneFirst = (a: DemoItem, b: DemoItem) => Number(b.tags.includes('none')) - Number(a.tags.includes('none')) || byTitle(a, b);
const oldestFirst = (a: DemoItem, b: DemoItem) => a.cells[0].localeCompare(b.cells[0]) || byTitle(a, b);

const SOURCES: Record<DetailSource, () => DemoItem[]> = {
  users: () => range(1482, (i) => {
    const { name, user } = person(i);
    const guest = spread(i, 142, 1482);
    const disabled = i >= 1394;
    const age = ageOf(i, [1184, 1246, 1318]);
    const last = disabled || i >= 1318 ? 'Unknown' : dateAgo(age);
    const type = guest ? 'Guest' : 'Member';
    const signIn = disabled ? 'Blocked' : 'Enabled';
    return {
      title: name, subtitle: guest ? `${user}@fabrikam.example` : `${user}@contoso.com`, cells: [type, last],
      tags: ['all', ...(guest ? ['guest'] : []), ...(disabled ? ['disabled'] : i < 1318 ? windows(age) : [])],
      sections: [
        section('Directory record', { 'User type': type, 'Sign-in': signIn, 'Last successful sign-in': last }),
        account(guest ? 'Not set' : pick(DEPARTMENTS, i), { 'Sign-in': signIn }),
        values('Authentication methods', guest ? ['Microsoft Authenticator'] : ['Microsoft Authenticator', 'Password']),
        values('Groups and roles', guest ? ['External partners'] : ['All Employees', pick(DEPARTMENTS, i)]),
      ],
    };
  }).sort(byTitle),

  'users-without-mfa': () => NO_MFA.map((u) => ({
    title: u.name, subtitle: `${u.user}@contoso.com`, cells: [u.admin ? 'Yes' : 'No'], tags: u.admin ? ['all', 'admins'] : ['all'],
    sections: [
      section('MFA registration', {
        'Admin role': u.admin ? 'Yes' : 'No', 'User type': 'Member', 'MFA capable': 'No', 'Registered methods': u.reset ? 'Email' : 'None',
        'Password reset enabled': 'Yes', 'Password reset registered': u.reset ? 'Yes' : 'No', 'Report updated': dateAgo(1),
      }),
      account(u.department),
      values('Authentication methods', ['Password', ...(u.reset ? ['Email (password reset only)'] : [])]),
      values('Groups and roles', u.groups),
    ],
  })),

  'risky-users': () => [7, 31].map((n, i) => ({
    title: person(n).name, subtitle: upn(n), cells: [dateAgo(i)], tags: ['all'],
    sections: [
      section('Risk', { 'Risk level': 'High', 'Risk state': 'At risk', 'Risk detail': 'None', 'Risk updated': dateAgo(i) }),
      account(pick(DEPARTMENTS, n)),
      values('Authentication methods', ['Password', 'Phone']),
      values('Groups and roles', ['All Employees', pick(DEPARTMENTS, n)]),
    ],
  })),

  credentials: () => ([['Travel Booking Import', 'Secret', -9], ['ERP Invoice Sync', 'Secret', 6], ['HR Onboarding Connector', 'Secret', 14], ['Legacy SharePoint Exporter', 'Certificate', 22], ['Badge Printer Service', 'Secret', 28]] as const)
    .map(([title, type, left], i) => ({
      title, cells: [type, dateAgo(-left)], tags: [left <= 0 ? 'expired' : 'expiring'],
      sections: [section('Credential', { Type: type, Expires: dateAgo(-left), Status: left <= 0 ? 'Expired' : `${left} days left` }), values('Owners', [`${person(i + 60).name} · ${upn(i + 60)}`])],
    })),

  teams: () => range(184, (i) => {
    const age = ageOf(i, [119, 138, 162]);
    const isPublic = spread(i, 29, 184);
    const guests = spread(i, 24, 184) ? 2 + (i % 7) : 0;
    const shared = spread(i, 8, 184) ? 1 + (i % 2) : 0;
    const ownerless = spread(i, 5, 184);
    const single = !ownerless && i % 29 === 3;
    const visibility = isPublic ? 'Public' : 'Private';
    return {
      title: `${pick(TEAM_AREAS, i)} ${TEAM_KINDS[Math.floor(i / TEAM_AREAS.length)]}`, cells: [dateAgo(age), visibility],
      tags: ['all', ...windows(age), ...(isPublic ? ['public'] : []), ...(guests ? ['guests'] : []), ...(shared ? ['shared'] : []), ...(ownerless ? ['ownerless'] : []), ...(single ? ['single-owner'] : [])],
      sections: [
        section('Activity', {
          'Last activity': dateAgo(age), Visibility: visibility, 'Active users, 180 days': String(3 + (i % 28)), 'Guests, 180 days': String(guests),
          'Active shared channels, 180 days': String(shared), ...(ownerless ? { Owner: 'None at last collection' } : {}),
        }),
        section('Team', { 'Visibility now': visibility, Created: dateAgo(300 + i), Description: 'Not set' }),
        ownerless ? { title: 'Owners', state: 'ready', note: 'No owners are assigned.' } : values('Owners', [i + 200, ...(single ? [] : [i + 700])].map((n) => `${person(n).name} · ${upn(n)}`)),
      ],
    } satisfies DemoItem;
  }).sort(byTitle),

  'teams-apps': () => [['Shift Swap Helper', '1.2.0'], ['Visitor Check-in', '2.0.1']].map(([title, version]) => ({
    title, cells: [version], tags: ['all'],
    sections: [section('Submission', { Version: version, State: 'Submitted for review', Description: 'Internal Contoso app' })],
  })),

  devices: () => range(19, (i) => {
    const [os, version, model] = i < 2 ? ['iOS', '17.4', 'iPhone 14'] : i < 7 ? ['macOS', '14.3', 'MacBook Air'] : ['Windows', '10.0.22631', 'Latitude 7440'];
    // The Windows devices synced today, like the version with the compliance drop.
    const checkIn = dateAgo(i < 7 ? i : 0);
    return {
      title: `CONTOSO-${{ iOS: 'IP', macOS: 'MB', Windows: 'LT' }[os]}-${1040 + i * 7}`, subtitle: upn(i + 90), cells: [os, checkIn], tags: ['all', 'platform'],
      sections: [
        section('Device', { Platform: `${os} ${version}`, Compliance: 'Noncompliant', 'Last check-in': checkIn, User: `${person(i + 90).name} · ${upn(i + 90)}` }),
        section('Current state', { 'Compliance now': 'Noncompliant', 'Last check-in': checkIn, Enrolled: dateAgo(200 + i), Encrypted: i % 4 ? 'Yes' : 'No', Ownership: 'Company', Model: model }),
      ],
    };
  }),

  'grace-devices': () => [5, 10, 20, 27, 33, 45].map((hours, i) => {
    const [os, version] = i % 3 === 2 ? ['iOS', '17.4'] : ['Windows', '10.0.26100'];
    const ends = new Date(Date.now() + hours * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
    return {
      title: `CONTOSO-${os === 'iOS' ? 'IP' : 'LT'}-${1310 + i * 7}`, subtitle: upn(i + 130), cells: [os, ends], tags: ['all'],
      sections: [
        section('Device', { 'Grace ends (UTC)': ends, Platform: `${os} ${version}`, Compliance: 'In grace period', 'Last check-in': dateAgo(i % 3), User: `${person(i + 130).name} · ${upn(i + 130)}` }),
        section('Current state', { 'Compliance now': 'In grace period', 'Last check-in': dateAgo(i % 3), Enrolled: dateAgo(150 + i), Ownership: 'Company' }),
      ],
    };
  }),

  incidents: () => ([['Multi-stage phishing against Finance', 'High', 1, ['all', 'high'], 'secops@contoso.com'], ['Suspicious inbox rule on two mailboxes', 'High', 0, ['all', 'high', 'unassigned'], 'Nobody'], ['Unusual download volume from SharePoint', 'Medium', 0, ['all'], 'secops@contoso.com']] as const)
    .map(([title, severity, age, tags, assigned]) => ({
      ...alert(title, severity, age, [...tags], assigned, ''), link: portal('incidents'),
      sections: [
        section('At last collection', { Severity: severity, Status: 'Active', Created: dateAgo(age), 'Last updated': dateAgo(0) }),
        section('Current state', { 'Status now': 'Active', 'Assigned to': assigned, Classification: 'Unknown', Determination: 'Unknown', 'Last updated': dateAgo(0) }),
      ],
    })).sort(newestFirst),

  'mail-alerts': () => [
    alert('Phishing messages delivered before removal', 'High', 1, ['all'], 'secops@contoso.com', 'Messages were removed after delivery.'),
    alert('User reported a message as phishing', 'Medium', 0, ['all'], 'Nobody', 'A user reported a message from Outlook.'),
    alert('User clicked a link that was later blocked', 'Medium', 1, ['all'], 'secops@contoso.com', 'The link was blocked after the click.'),
    alert('Unusual volume of external mail', 'Medium', 2, ['all'], 'Nobody', 'One sender sent more external mail than usual.'),
  ].sort(newestFirst),

  quarantine: () => DEMO_QUARANTINED.flatMap((count, day) => range(count, (n) => ({ day, n }))).reverse().map(({ day, n }, i) => {
    const threat = i % 11 === 0 ? 'Malware' : i % 3 ? 'Spam' : 'Phish';
    const title = pick(['Your parcel is waiting', 'Invoice overdue', 'Password expires today', 'You have won a voucher', 'Shared document', 'Payment confirmation', 'Voicemail received'], i);
    const from = `${pick(['billing', 'notice', 'support', 'offers'], i)}@sender${1 + (i % 23)}.example`;
    const to = upn(i * 5);
    const received = dateAgo(29 - day);
    return {
      title, subtitle: `${from} to ${to}`, cells: [threat, received], tags: ['all'],
      sections: [section('Message', { From: from, To: to, 'Received (UTC)': `${received} ${String(n % 24).padStart(2, '0')}:15`, Threat: threat, Direction: 'Inbound' })],
    };
  }),

  'dlp-alerts': () => [
    alert('Card numbers shared outside the organization', 'Medium', 5, ['all', 'stale'], 'Nobody', 'Matched the Payment card data policy.'),
    alert('Customer list sent to a personal address', 'High', 2, ['all', 'unassigned'], 'Nobody', 'Matched the Customer data policy.'),
    alert('Passport numbers in a shared file', 'Low', 1, ['all'], 'compliance@contoso.com', 'Matched the Identity documents policy.'),
    alert('Confidential label removed from a file', 'Low', 0, ['all'], 'Nobody', 'Matched the Sensitivity label policy.'),
  ].sort(newestFirst),

  cases: () => ([['Supplier dispute 2026', 210], ['Employment matter 14', 95], ['Data subject request 07', 21]] as const).map(([title, age], i) => ({
    title, cells: [dateAgo(age), dateAgo(4 + i)], tags: ['all'],
    sections: [section('Case', { Status: 'Active', Created: dateAgo(age), 'Last changed': dateAgo(4 + i), Description: 'Not set' }), values('Legal holds', ['Custodian mailboxes · on'])],
  })),

  mailboxes: () => [
    ...range(7, (i) => {
      const percent = i < 2 ? 100 : 98 - i;
      return usage(upn(i + 400), `${percent}.0 GB · ${percent}%`, 'Quota', '100.0 GB', i, 'near', mailboxLive(i, i % 3 ? 'Off' : 'On'));
    }),
    ...range(43, (i) => usage(upn(i + 500), `${(1.2 + (i % 13) * 0.5).toFixed(1)} GB · ${1 + Math.floor((i % 13) / 2)}%`, 'Quota', '100.0 GB', 420 - i * 7, 'idle', mailboxLive(i, 'Off'))),
  ],

  sites: () => range(418, (i) => {
    const age = ageOf(i, [248, 302, 356]);
    const name = i < BIG_SITES.length ? BIG_SITES[i] : `${pick(SITE_AREAS, i)}${2003 + Math.floor(i / SITE_AREAS.length)}`;
    return {
      title: name, subtitle: `contoso.sharepoint.com/sites/${name}`, cells: [dateAgo(age)], tags: ['all', ...windows(age)], link: siteLink(name),
      sections: [section('Activity', { 'Last activity': dateAgo(age), Source: 'Live site inventory' }), siteLive(name, age)],
    };
  }).sort(byTitle),

  'ownerless-sites': () => OWNERLESS_SITES.map((name, i) => {
    const group = groupOf(name);
    return {
      title: name, subtitle: `contoso.sharepoint.com/sites/${name}`, cells: [group], tags: ['all'], link: siteLink(name),
      sections: [section('Ownership', { 'Connected group': group, 'User owners': 'None' }), siteLive(name, 40 + i)],
    };
  }),

  'site-storage': () => ([['4.2 TB · 100%', '4.2 TB'], ['3.1 TB · 94%', '3.3 TB'], ['1.8 TB · 91%', '2.0 TB']] as const).map(([used, limit], i) => ({
    ...usage(BIG_SITES[i], used, 'Reported allocation', limit, i, 'near', [siteLive(BIG_SITES[i], i)]),
    subtitle: `contoso.sharepoint.com/sites/${BIG_SITES[i]}`, link: siteLink(BIG_SITES[i]),
  })),

  // The same mailboxes as the first five in the 90% list.
  'mailbox-capacity': () => ([['100 GiB', '0.3 GiB', 'Reached', 'Reached', 'Reached'], ['100 GiB', '0.1 GiB', 'Reached', 'Reached', 'Reached'], ['96 GiB', '0.5 GiB', '~4 d', '~6 d', '~8 d'], ['95 GiB', '0.2 GiB', '~15 d', '~20 d', '~25 d'], ['94 GiB', '0.22 GiB', '~19 d', '~23 d', '~28 d']] as const)
    .map(([used, growth, warn, send, receive], i) => ({
      title: upn(i + 400), cells: [used, `${send} · ${receive}`], tags: i < 3 ? ['review', 'enforced'] : ['review'],
      sections: [
        section('Capacity estimate', { Used: used, 'Median growth/day': growth, 'Warning · ETA': `98 GiB · ${warn}`, 'Prohibit send · ETA': `99 GiB · ${send}`, 'Prohibit receive · ETA': `100 GiB · ${receive}`, 'Report date': dateAgo(1) }),
        ...mailboxLive(i, i % 3 ? 'Off' : 'On'),
      ],
    })),
  'site-growth': () => ([['MediaAssets', '4.2 TiB', '4 GiB', '100%', '4.2 TiB · Reached'], ['ProductEngineering', '3.1 TiB', '13.2 GiB', '94%', '3.3 TiB · ~16 d'], ['Campaigns2004', '22 GiB', '0.15 GiB', '88%', '25 GiB · ~20 d'], ['Research2004', '43 GiB', '0.3 GiB', '86%', '50 GiB · ~24 d'], ['CustomerMigrations', '1.8 TiB', '7.5 GiB', '91%', '2 TiB · ~28 d']] as const)
    .map(([name, used, growth, share, end], i) => ({
      title: name, subtitle: `contoso.sharepoint.com/sites/${name}`, cells: [used, end], tags: ['review'], link: siteLink(name),
      sections: [
        section('Capacity estimate', { Used: used, 'Median growth/day': growth, '% allocated': share, 'Reported allocation · ETA': end, 'Report date': dateAgo(1) }),
        siteLive(name, i),
      ],
    })),

  drives: () => [
    usage('grady.archie@contoso.com', '972.8 GB · 95%', 'Quota', '1.0 TB', 0, 'near', driveLive(0, '972.8 GB', 'Critical')),
    usage('lynne.robbins@contoso.com', '931.8 GB · 91%', 'Quota', '1.0 TB', 1, 'near', driveLive(1, '931.8 GB', 'Nearing')),
    ...range(68, (i) => {
      const used = `${(2.1 + (i % 15) * 0.6).toFixed(1)} GB`;
      return usage(upn(i + 600), `${used} · ${i % 15 > 5 ? 1 : 0}%`, 'Quota', '1.0 TB', 500 - i * 6, 'idle', driveLive(i, used, 'Normal'));
    }),
  ],

  skus: () => ([['M365_COPILOT', 250, 246], ['SPE_E5', 700, 688]] as const).map(([title, total, used]) => ({
    title, cells: [`${used} of ${total}`, String(total - used)], tags: ['low'],
    sections: [section('Seats', { Enabled: String(total), Assigned: String(used), Available: String(total - used), 'In grace period': '0', Suspended: '0' })],
  })),

  'license-errors': () => range(8, (i): DemoItem => {
    const [product, error, code] = i < 6
      ? ['SPE_E5', 'Not available in the usage location', 'ProhibitedInUsageLocationViolation']
      : ['PROJECTPREMIUM', 'Conflicting service plans', 'MutuallyExclusiveViolation'];
    const since = dateAgo(i < 6 ? 2 : 11);
    return {
      title: person(i + 240).name, subtitle: upn(i + 240), cells: [product, error, since], tags: ['all'],
      sections: [
        section('License assignment', { License: product, Error: error, 'Error code': code, State: 'Error', 'Since (UTC)': `${since} 08:20` }),
        account(pick(DEPARTMENTS, i)),
      ],
    };
  }),

  // Legacy SharePoint Exporter also has an expiring certificate, but a newer one is already in place.
  'expiring-apps': () => SOURCES.credentials().filter((c) => c.tags.includes('expiring') && c.title !== 'Legacy SharePoint Exporter').map((c) => ({
    ...c, tags: ['all'], sections: c.sections.map((s) => (s.title === 'Credential' ? { ...s, title: 'Last valid credential' } : s)),
  })),

  'team-ownership': () => SOURCES.teams().filter((t) => t.tags.includes('ownerless') || t.tags.includes('single-owner'))
    .map((t, i) => {
      const weak = weakOwnership(t.tags.includes('ownerless') ? 'None' : 'One', 9 + i * 2, 'Team', t.title);
      return { title: t.title, ...weak, sections: [...weak.sections, ...t.sections.filter((s) => s.title === 'Owners')] };
    }).sort(noneFirst),

  'site-ownership': () => [...OWNERLESS_SITES, 'Budget2007', 'Handbook2009', 'Research2010', 'Safety2005'].map((name, i) => ({
    ...siteItem(name), ...weakOwnership(i < OWNERLESS_SITES.length ? 'None' : 'One', 12 + i * 3, 'Connected group', groupOf(name)),
  })).sort(noneFirst),

  'dormant-teams': () => SOURCES.teams().filter((t) => t.tags.includes('guests') && t.tags.includes('inactive-90')).map((t) => ({
    title: t.title,
    ...dormant(t.cells[0], t.sections[0].fields?.find((f) => f.label === 'Guests, 180 days')?.value ?? '1', 'Team', t.title, t.tags),
  })).sort(oldestFirst),

  'dormant-sites': () => SOURCES.sites().filter((s) => s.tags.includes('inactive-90')).filter((_, i) => i % 40 === 5).map((s, i) => ({
    ...siteItem(s.title), ...dormant(s.cells[0], String(1 + i * 2), 'Connected group', groupOf(s.title), s.tags),
  })).sort(oldestFirst),

  'inbox-threats': () => ([['Updated bank details for invoice 4471', 'Phish', 3], ['Shared document: Q4 bonus plan', 'Phish', 7], ['Delivery note attached', 'Malware', 12]] as const)
    .map(([title, threat, hours], i) => {
      const from = `${pick(['accounts', 'hr', 'dispatch'], i)}@sender${41 + i}.example`;
      const to = upn(i * 9 + 4);
      const received = new Date(Date.now() - hours * 3_600_000).toISOString();
      return {
        title, subtitle: `${from} to ${to}`, cells: [threat, received.slice(0, 10)], tags: ['all'],
        sections: [section('Message', { From: from, To: to, 'Received (UTC)': received.slice(0, 16).replace('T', ' '), Threat: threat, 'Last recorded location': 'Inbox/Folder' })],
      };
    }),

  'enrollment-failures': () => [{
    title: 'iOS · Enrollment restrictions enforced', cells: ['7', '1'], tags: ['all'],
    sections: [
      section('Last 24 hours', {
        Platform: 'iOS', 'Failure category': 'Enrollment restrictions enforced', 'Affected users': '7', 'Failed attempts': '11',
        'Usual users per day, 14-day median': '1', 'Last failure (UTC)': new Date(Date.now() - 2 * 3_600_000).toISOString().slice(0, 16).replace('T', ' '),
      }),
      values('Affected users', range(7, (i) => `${person(i + 310).name} · ${upn(i + 310)}`)),
    ],
  }],
};

const cache = new Map<DetailSource, (DemoItem & { ref: string })[]>();
function itemsOf(key: DetailListKey) {
  const { source, tag } = detailList(key);
  let items = cache.get(source);
  if (!items) cache.set(source, items = SOURCES[source]().map((item, i) => ({ ...item, ref: `demo-${source}-${i + 1}` })));
  return items.filter((item) => item.tags.includes(tag));
}

/** Cards take their count from here, so a demo count cannot differ from its list. */
export const demoCount = (key: DetailListKey, tag = 'all') => itemsOf(key).filter((item) => item.tags.includes(tag)).length;

export function demoList(key: DetailListKey, { platform, ...query }: DetailListQuery, collectedAt: string): DetailListPage {
  const items = itemsOf(key);
  const page = pageDetailItems(platform === undefined ? items : items.filter((item) => item.cells[0] === platform), query);
  return {
    ...page, key, state: 'ready', collectedAt, total: items.length, truncated: false,
    ...(detailList(key).source === 'devices' ? { platforms: platformCounts(items) } : {}),
    items: page.items.map(({ ref, title, subtitle, cells }) => ({ ref, title, subtitle, cells })),
  };
}

export function demoItem(key: DetailListKey, ref: string, collectedAt: string): EntityDetail {
  const item = itemsOf(key).find((i) => i.ref === ref);
  if (!item) throw new ApiError('This item is no longer on the list.', 404);
  const { title, subtitle, link, sections } = item;
  return { ref, kind: detailList(key).kind, title, subtitle, link, collectedAt, sections };
}