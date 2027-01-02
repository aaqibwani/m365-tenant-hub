import Fastify from 'fastify';
import {
  afterSave, assessStorage, CHANGES_LABEL, EDIT_CONFLICT, isOwnerName, MESSAGES_LABEL, STORAGE_LABEL, STORAGE_PANEL, teamsChanges, withChangesKpi,
  type CapacityRecord, type ChangeRecord, type LicenseBasis, type MessageCenterItem, type ServiceSnapshot, type StoragePool,
} from '@hub/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  latest: vi.fn(), loadChanges: vi.fn(), loadCapacity: vi.fn(), saveChange: vi.fn(), saveCapacity: vi.fn(), savePoints: vi.fn(), readPoints: vi.fn(),
}));
vi.mock('../src/store', () => ({ latest: db.latest }));
vi.mock('../src/operatorStore', () => ({
  loadChanges: db.loadChanges, loadCapacity: db.loadCapacity, saveChange: db.saveChange, saveCapacity: db.saveCapacity,
}));
vi.mock('../src/insights/history', () => ({ savePoints: db.savePoints, readPoints: db.readPoints, deviceKey: String }));

import type { User } from '../src/auth';
import { licenseBasis, storagePool } from '../src/collectors/storagePool';
import { OUT_OF_DATE, present } from '../src/insights/evidence';
import { operatorRoutes, withOperatorKpis } from '../src/operatorRoutes';
import { calibrateAll, enableWarnings } from './calibrationState';

const DAY = 86_400_000;
const GB = 1024 ** 3;
const NOW = Date.parse('2027-01-01T12:00:00Z');
const TID = '11111111-1111-4111-8111-111111111111';
const OID = '33333333-3333-4333-8333-333333333333';
const SKU = '44444444-4444-4444-8444-444444444444';
const iso = (at: number) => new Date(at).toISOString();
const day = (daysAgo: number) => iso(NOW - daysAgo * DAY).slice(0, 10);

const message = (id: string, due: string | undefined, services = ['Microsoft Teams']): MessageCenterItem =>
  ({ id, title: `Title ${id}`, services, category: 'planForChange', ...(due ? { actionRequiredByDateTime: due } : {}) });
const record = (messageId: string, more: Partial<ChangeRecord> = {}): ChangeRecord =>
  ({ messageId, owner: null, state: 'open', dueOn: null, version: 1, updatedAt: iso(NOW), ...more });
const health = (messages: MessageCenterItem[], more: Partial<ServiceSnapshot> = {}): ServiceSnapshot => ({
  service: 'health', collectedAt: iso(NOW), tables: [], healthItems: { issues: [], messages },
  kpis: [
    { label: 'Active incidents', value: '0', status: 'ok', statusText: 'Healthy', hint: '' },
    { label: MESSAGES_LABEL, value: String(messages.length), status: messages.length ? 'wn' : 'ok', statusText: 'Plan', hint: 'Hint', listKey: 'health-changes' },
  ], ...more,
});
const changeKpi = (s: ServiceSnapshot, records: ChangeRecord[] | null = [], now = NOW) =>
  withChangesKpi(s, records, now).kpis.find((k) => k.label === CHANGES_LABEL)!;

// The rules are tested with their warnings enabled. Tests of the calibration call calibrateAll.
beforeEach(() => { enableWarnings(); vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

describe('Unassigned upcoming changes', () => {
  it.each([
    ['2027-01-15T23:59:00Z', '1', 'wn', 'Assign owner'], // 14 days
    ['2027-01-16T00:00:00Z', '0', 'ok', 'Healthy'],
    ['2027-01-05T00:00:00Z', '1', 'wn', 'Assign owner'], // 4 days
    ['2027-01-04T23:59:00Z', '1', 'cr', '1 within 3 days'],
    ['2027-01-01T13:00:00Z', '1', 'cr', '1 within 3 days'],
    ['2027-01-01T12:00:00Z', '1', 'cr', '1 overdue'],
    ['2026-12-02T12:00:00Z', '1', 'cr', '1 overdue'], // exactly 30 days
    ['2026-12-02T11:59:59Z', '0', 'ok', 'Healthy'],
  ])('rates a change due %s as %s %s', (due, value, status, statusText) => {
    expect(changeKpi(health([message('MC1', due)]))).toMatchObject({ value, status, statusText, listKey: 'health-unassigned-changes' });
  });

  it('counts only Teams changes with a date', () => {
    const due = '2027-01-03T00:00:00Z';
    const found = health([message('MC1', due, ['Exchange Online']), message('MC2', undefined), message('MC3', 'soon'), message('MC4', due, ['SharePoint Online', 'Microsoft Teams'])]);
    expect(changeKpi(found).value).toBe('1');
  });

  it('removes changes with an owner or marked as done, and keeps them on the list', () => {
    const due = '2027-01-03T00:00:00Z';
    const messages = [message('MC1', due), message('MC2', due), message('MC3', due)];
    const records = [record('MC1', { owner: 'Adele' }), record('MC2', { state: 'done' }), record('MC3', { state: 'inProgress' })];
    expect(changeKpi(health(messages), records)).toMatchObject({ value: '1', status: 'cr' });
    const items = teamsChanges(messages, records, NOW);
    expect(items.map((c) => [c.id, c.unassigned])).toEqual([['MC1', false], ['MC2', false], ['MC3', true]]);
  });

  it('uses the earlier of the two dates, so an operator cannot push the deadline back', () => {
    const at = (due: string, dueOn: string) => teamsChanges([message('MC1', due)], [record('MC1', { dueOn })], NOW)[0];
    expect(at('2027-02-20T00:00:00Z', '2027-01-04')).toMatchObject({
      due: '2027-01-04T23:59:59.999Z', dueFrom: 'operator', daysLeft: 3, unassigned: true, microsoftDue: '2027-02-20T00:00:00.000Z',
    });
    expect(at('2027-01-03T00:00:00Z', '2027-06-01')).toMatchObject({ dueFrom: 'microsoft', daysLeft: 2, unassigned: true });
    // An operator's date lasts all day.
    expect(at('2027-02-20T00:00:00Z', '2027-01-01')).toMatchObject({ daysLeft: 0, overdue: false });
    expect(at('2027-02-20T00:00:00Z', '2026-12-31')).toMatchObject({ daysLeft: -1, overdue: true });
  });

  it('leaves one warning per change', () => {
    const due = '2027-01-10T00:00:00Z';
    const old = (messages: MessageCenterItem[], records: ChangeRecord[] | null = []) =>
      withChangesKpi(health(messages), records, NOW).kpis.find((k) => k.label === MESSAGES_LABEL)!;
    expect(old([message('MC1', due)])).toMatchObject({ value: '1', status: 'in' });
    expect(old([message('MC1', due), message('MC2', due, ['Exchange Online'])])).toMatchObject({ value: '2', status: 'wn' });
    // The warning stays when nothing else can give it.
    expect(old([message('MC1', due)], null)).toMatchObject({ status: 'wn' });
  });

  describe.each(['calibrating', 'enabled'] as const)('handover while %s', (state) => {
    const TEAMS = ['Microsoft Teams'];
    const BOTH = ['Exchange Online', 'Microsoft Teams'];
    const owned = { owner: 'Adele' };
    const done = { state: 'done' as const };
    // Days until the due date, services, record, and which card warns once the new one is enabled.
    it.each<[string, number, string[], Partial<ChangeRecord> | null, 'new' | 'old' | 'none']>([
      ['overdue', -5, TEAMS, null, 'new'],
      ['14 days', 14, TEAMS, null, 'new'],
      ['15 days', 15, TEAMS, null, 'old'],
      ['20 days', 20, TEAMS, null, 'old'],
      ['20 days, in progress', 20, TEAMS, { state: 'inProgress' }, 'old'],
      ['20 days, unreadable owner', 20, TEAMS, { owner: '\u200b' }, 'old'],
      ['20 days, with an earlier own date', 20, TEAMS, { dueOn: '2027-01-10' }, 'new'],
      ['10 days, owned', 10, TEAMS, owned, 'none'],
      ['20 days, owned', 20, TEAMS, owned, 'none'],
      ['10 days, done', 10, TEAMS, done, 'none'],
      ['20 days, done', 20, TEAMS, done, 'none'],
      ['10 days, several services', 10, BOTH, null, 'new'],
      ['20 days, several services', 20, BOTH, null, 'old'],
      ['20 days, several services, owned', 20, BOTH, owned, 'none'],
      ['20 days, another service', 20, ['Exchange Online'], null, 'old'],
    ])('%s', (_name, days, services, more, warns) => {
      if (state === 'calibrating') calibrateAll();
      const { kpis } = withChangesKpi(health([message('MC1', iso(NOW + days * DAY), services)]), more ? [record('MC1', more)] : [], NOW);
      const alerts = (label: string) => ['wn', 'cr'].includes(kpis.find((k) => k.label === label)!.status);
      expect({ old: alerts(MESSAGES_LABEL), new: alerts(CHANGES_LABEL) }).toEqual(state === 'calibrating'
        ? { old: true, new: false } : { old: warns === 'old', new: warns === 'new' });
    });

    it('does not warn about a change without a usable due date, which never counted', () => {
      if (state === 'calibrating') calibrateAll();
      const before = health([message('MC1', undefined), message('MC2', 'soon')]);
      before.kpis[1] = { ...before.kpis[1], value: '0', status: 'ok' };
      const { kpis } = withChangesKpi(before, [], NOW);
      expect(kpis.slice(1).map((k) => [k.value, k.status])).toEqual([['0', 'ok'], ['0', 'ok']]);
    });

    it('keeps warning about a later change next to an owned one, and when the records cannot be read', () => {
      if (state === 'calibrating') calibrateAll();
      const messages = [message('MC1', iso(NOW + 5 * DAY)), message('MC2', iso(NOW + 20 * DAY))];
      for (const records of [[record('MC1', owned)], null]) {
        expect(withChangesKpi(health(messages), records, NOW).kpis[1]).toMatchObject({ label: MESSAGES_LABEL, value: '2', status: 'wn' });
      }
    });
  });

  it('leaves the warning to the Message Center card during calibration', () => {
    calibrateAll();
    const before = health([message('MC1', '2027-01-03T00:00:00Z')]);
    const { kpis } = withChangesKpi(before, [], NOW);
    expect(kpis.find((k) => k.label === MESSAGES_LABEL)).toEqual(before.kpis[1]);
    expect(kpis.find((k) => k.label === CHANGES_LABEL)).toMatchObject({
      value: '1', status: 'in', statusText: 'Calibrating', calibrating: { status: 'cr', statusText: '1 within 3 days' }, listKey: 'health-unassigned-changes',
    });
    expect(changeKpi(before, null)).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
  });

  it('shows n/a with the reason when Message Center or the records cannot be read', () => {
    const denied = health([], {
      healthItems: { issues: [], messages: [], messagesUnavailable: 'Needs ServiceMessage.Read.All' },
      kpis: [{ label: MESSAGES_LABEL, value: 'n/a', status: 'in', statusText: 'No access', hint: '' }],
    });
    expect(changeKpi(denied)).toMatchObject({ value: 'n/a', status: 'in', statusText: 'No access', hint: 'Needs ServiceMessage.Read.All' });
    expect(changeKpi(health([], { healthItems: undefined }))).toMatchObject({ value: 'n/a', status: 'in' });
    expect(changeKpi(health([message('MC1', '2027-01-03T00:00:00Z')]), null)).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Incomplete' });
    expect(withChangesKpi(health([], { error: 'Graph 500', kpis: [] }), [], NOW).kpis).toEqual([]);
  });
});

describe('SharePoint storage runway', () => {
  const LICENSES: LicenseBasis = { [SKU]: 100 };
  const capacity = (capacityGb: number, more: Partial<CapacityRecord> = {}): CapacityRecord =>
    ({ capacityGb, confirmedAt: iso(NOW - DAY), licenses: LICENSES, version: 1, ...more });
  /** `n` report dates up to `last` days ago. `used` gives GB, with 0 as the newest date. */
  const pool = (n: number, used: (daysAgo: number) => number, last = 0): StoragePool =>
    ({ points: Array.from({ length: n }, (_, i) => ({ day: day(n - 1 - i + last), bytes: used(n - 1 - i) * GB })) });
  const growing = (n = 29, last = 0) => pool(n, (ago) => 1000 - ago, last); // 1 GB a day, 1,000 GB now
  const run = (p: StoragePool | undefined, r: CapacityRecord | null | undefined, l: LicenseBasis | null = LICENSES) => assessStorage(p, r, l, NOW);
  const kpi = (...args: Parameters<typeof run>) => run(...args).kpi;

  it('warns below 90 days and is critical below 30, in both newest reports', () => {
    // The report is half a day old, and the earlier check has one more day left.
    // 5,000 GB in use keeps the percentage out of the way at these limits.
    const big = pool(29, (ago) => 5000 - 20 * ago);
    expect(kpi(big, capacity(5000 + 20 * 90.5))).toMatchObject({ value: '90 days', status: 'ok', statusText: 'Healthy', listKey: STORAGE_PANEL });
    expect(kpi(big, capacity(5000 + 20 * 89))).toMatchObject({ value: '88 days', status: 'wn' });
    expect(kpi(big, capacity(5000 + 20 * 30.5))).toMatchObject({ value: '30 days', status: 'wn' });
    expect(kpi(big, capacity(5000 + 20 * 29))).toMatchObject({ value: '28 days', status: 'cr' });
  });

  it('warns below 10% free and is critical below 5%, also without growth', () => {
    const flat = pool(29, () => 900);
    expect(kpi(flat, capacity(1000))).toMatchObject({ value: '10% free', status: 'ok' });
    expect(kpi(flat, capacity(999))).toMatchObject({ value: '9.9% free', status: 'wn', statusText: 'Low space' });
    expect(kpi(pool(29, () => 950), capacity(1000)).status).toBe('wn');
    expect(kpi(pool(29, () => 951), capacity(1000)).status).toBe('cr');
    expect(kpi(pool(29, () => 1001), capacity(1000))).toMatchObject({ value: '0% free', status: 'cr', statusText: 'Over capacity' });
  });

  it('estimates no runway for flat or falling storage', () => {
    for (const used of [() => 500, (ago: number) => 500 + ago]) {
      const { kpi: card, facts } = run(pool(29, used), capacity(1000));
      expect(card).toMatchObject({ value: '50% free', status: 'ok' });
      expect(facts).not.toHaveProperty('runwayDays');
      expect(facts.growthGb).toBeLessThanOrEqual(0);
    }
  });

  it('sees growth in bursts and growth that began recently', () => {
    // 700 GB once a week. A typical day shows no growth, whenever the last burst was.
    for (const last of [0, 1, 2, 3, 4, 5, 6]) {
      const weekly = run(pool(29, (ago) => 10_000 - 700 * Math.floor((ago + last) / 7)), capacity(11_600));
      expect(weekly.kpi.status, `burst ${last} days ago`).toBe('cr');
      expect(weekly.facts.runwayDays).toBeGreaterThanOrEqual(14);
      expect(weekly.facts.runwayDays).toBeLessThanOrEqual(15);
    }
    // 200 GB a day that began 13 days ago. The average over the window gives about 16 days, but 8 remain.
    const recent = run(pool(29, (ago) => 10_000 - 200 * Math.min(ago, 13)), capacity(11_600));
    expect(recent.kpi).toMatchObject({ value: '7 days', status: 'cr' }); // 8 days from the report, which is half a day old
    expect(recent.facts).toMatchObject({ growthFrom: 'recent', growthGb: 200 });
    // The same bursts with plenty of room. The runway is long, but uncertain.
    expect(kpi(pool(29, (ago) => 10_000 - 700 * Math.floor(ago / 7)), capacity(40_000))).toMatchObject({ status: 'in', statusText: 'Uneven growth' });
  });

  it('uses the average over the window when the last week was quiet', () => {
    const { kpi: card, facts } = run(pool(29, (ago) => 10_000 - 270 * Math.max(0, Math.min(10, ago - 10))), capacity(12_000));
    expect(facts).toMatchObject({ growthFrom: 'net', growthGb: 100 });
    expect(card).toMatchObject({ value: '19 days', status: 'cr' });
  });

  it('treats a one-off upload as growth for a week, then as part of the average, then forgets it', () => {
    const upload = (daysAgo: number, size: number) => pool(29, (ago) => 5000 + (ago < daysAgo ? size : 0));
    // 700 GB with 7,000 GB left: 100 GB a day in the first week, so 70 days.
    expect(kpi(upload(2, 700), capacity(12_700))).toMatchObject({ value: '69 days', status: 'wn' });
    expect(kpi(upload(10, 700), capacity(12_700))).toMatchObject({ value: '269 days', status: 'in', statusText: 'Uneven growth' });
    expect(kpi(upload(28, 700), capacity(12_700))).toMatchObject({ value: '55.1% free', status: 'ok' });
    // Only the newest report has seen it.
    expect(kpi(upload(1, 700), capacity(12_700))).toMatchObject({ status: 'in', statusText: 'Not confirmed yet' });
  });

  it('measures recent growth across a gap in the reports', () => {
    const points = pool(29, (ago) => 10_000 - 200 * Math.min(ago, 13)).points.filter((_, i) => i < 19 || i > 23); // no reports 5 to 9 days ago
    expect(run({ points }, capacity(11_600)).facts).toMatchObject({ growthFrom: 'recent', growthGb: 200, dates: 23 });
  });

  it('needs 21 report dates in 28 days for a runway', () => {
    expect(kpi(growing(20), capacity(4000))).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Building history' });
    expect(kpi(growing(21), capacity(4000))).toMatchObject({ value: '>365 days', status: 'ok' });
    // Dates older than 28 days do not count.
    const gaps: StoragePool = { points: growing(40).points.filter((_, i) => i < 12 || i >= 20) };
    expect(run(gaps, capacity(4000)).facts.dates).toBe(20);
    // The percentage needs no history of growth, only two reports.
    expect(kpi(growing(2), capacity(1040))).toMatchObject({ status: 'cr', value: '3.8% free' });
  });

  it('waits for a second report below the limit', () => {
    expect(kpi(growing(1), capacity(1040))).toMatchObject({ status: 'in', statusText: 'Not confirmed yet' });
    const jump = pool(29, (ago) => (ago ? 500 : 960));
    expect(kpi(jump, capacity(1000))).toMatchObject({ status: 'in', statusText: 'Not confirmed yet' });
    // Two reports that disagree give the milder warning.
    expect(kpi(pool(29, (ago) => (ago ? 920 : 960)), capacity(1000)).status).toBe('wn');
    // At 21 dates, only the newest report has a runway. The next one confirms it.
    expect(kpi(pool(22, (ago) => 5000 - 20 * ago), capacity(5580))).toMatchObject({ value: '28 days', status: 'cr' });
    expect(kpi(pool(21, (ago) => 5000 - 20 * ago), capacity(5580))).toMatchObject({ value: '28 days', status: 'in', statusText: 'Not confirmed yet' });
    // Reports more than 7 days apart are not consecutive.
    expect(kpi({ points: [{ day: day(8), bytes: 960 * GB }, { day: day(0), bytes: 960 * GB }] }, capacity(1000)).statusText).toBe('Not confirmed yet');
  });

  it('counts days from today and refuses an old report', () => {
    const at = (last: number) => run(pool(29, (ago) => 5000 - 20 * ago, last), capacity(7000)).facts.runwayDays;
    expect(at(0)).toBe(99);
    expect(at(6)).toBe(93);
    expect(kpi(growing(29, 8), capacity(4000))).toMatchObject({ value: 'n/a', statusText: 'Delayed' });
  });

  it('asks for a confirmation when there is none, after 90 days and after a license change', () => {
    expect(kpi(growing(), null)).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Confirm capacity', listKey: STORAGE_PANEL });
    expect(kpi(growing(), capacity(4000, { confirmedAt: iso(NOW - 90 * DAY) })).status).toBe('ok');
    const expired = run(growing(), capacity(4000, { confirmedAt: iso(NOW - 90 * DAY - 1) }));
    expect(expired.kpi).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Confirm again' });
    expect(expired.facts).not.toHaveProperty('freeGb');
    for (const changed of [{ [SKU]: 101 }, {}, { ...LICENSES, other: 1 }] as LicenseBasis[]) {
      expect(kpi(growing(), capacity(4000), changed)).toMatchObject({ value: 'n/a', status: 'in', statusText: 'Confirm again' });
    }
  });

  it('keeps a low-space warning when the capacity must be confirmed again', () => {
    const expired = { confirmedAt: iso(NOW - 91 * DAY) };
    const moreSeats = { [SKU]: 101 };
    for (const [total, status] of [[1040, 'cr'], [1080, 'wn']] as const) {
      for (const { kpi: card, facts } of [run(growing(), capacity(total), moreSeats), run(growing(), capacity(total, expired))]) {
        expect(card).toMatchObject({ value: 'n/a', status, statusText: 'Low space, confirm again' });
        expect(card.hint).toContain('confirm it again');
        expect(card.action).toBeTruthy();
        // No free space or runway from a capacity that may be wrong.
        expect(facts).toMatchObject({ confirmAgain: true });
        expect(facts).not.toHaveProperty('freeGb');
        expect(facts).not.toHaveProperty('runwayDays');
      }
    }
    // One report is not enough, and an old report cannot support a warning.
    expect(kpi(growing(1), capacity(1040), moreSeats)).toMatchObject({ status: 'in', statusText: 'Confirm again' });
    expect(kpi(growing(29, 8), capacity(1040), moreSeats)).toMatchObject({ status: 'in', statusText: 'Confirm again' });
    expect(kpi({ points: [], reason: 'Denied' }, capacity(1040), moreSeats)).toMatchObject({ status: 'in', statusText: 'Confirm again' });
  });

  it('holds back its warning during calibration', () => {
    calibrateAll();
    expect(kpi(growing(), capacity(1040))).toMatchObject({ status: 'in', statusText: 'Calibrating', calibrating: { status: 'cr' } });
    expect(kpi(growing(), capacity(1040), { [SKU]: 101 })).toMatchObject({
      value: 'n/a', status: 'in', statusText: 'Low space, confirm again', calibrating: { status: 'cr' }, hint: expect.stringContaining('confirm it again'),
    });
    expect(kpi(growing(), null)).toMatchObject({ value: 'n/a', statusText: 'Confirm capacity' });
    expect(kpi(growing(), capacity(4000)).status).toBe('ok');
  });

  it('is never healthy when a license change would go unnoticed', () => {
    expect(kpi(growing(), capacity(4000), null)).toMatchObject({ status: 'in', statusText: 'Licenses unknown' });
    expect(kpi(growing(), capacity(4000, { licenses: null }))).toMatchObject({ status: 'in', statusText: 'Licenses unknown' });
    expect(kpi(growing(), capacity(1040), null).status).toBe('cr');
  });

  it('shows n/a when the total or the record cannot be read', () => {
    expect(kpi({ points: [], reason: 'Needs Reports.Read.All.' }, capacity(4000))).toMatchObject({ value: 'n/a', hint: 'Needs Reports.Read.All.' });
    expect(kpi(undefined, capacity(4000)).value).toBe('n/a');
    expect(kpi(growing(), undefined)).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
  });
});

describe('operator input', () => {
  it('accepts readable names in any script and refuses names that look empty or hide characters', () => {
    for (const name of [
      'Adele Vance', "O'Brien-Smith", 'José', 'Jose\u0301', '李小龍', '葛\u{e0100}城', '김민준', 'محمد', 'علی\u200cرضا', 'क्\u200dष', 'שרה', 'Team 7', '7',
      '\u182c\u1820\u1828\u180e\u1820', '\u1828\u180b\u180e\u1821 \u182d',
    ]) expect(isOwnerName(name), JSON.stringify(name)).toBe(true);
    for (const name of [
      '', ' ', '-', '...', '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff', '\u00ad', '\u3164', '\uffa0', '\u115f', '\u2800', '\ufe0f', '\u0301', '\u{e0041}',
      'Adele\u200b', 'Ad\u00adele', 'Adele\u3164', 'a\u202eb', 'a\u061cb', 'a\u2028b', 'a\u0000b', 'a\ud800',
      '\u180e', 'Ad\u180eele', 'Adele\u180e', '\u180e\u1820', '\u1828\u180e', '\u1828\u180e\u1828', '\u1828\u180e\u180e\u1820', '\u1828\u180e\u1820\u1828',
    ]) expect(isOwnerName(name), JSON.stringify(name)).toBe(false);
  });

  it('still warns when a stored owner cannot be read', () => {
    expect(changeKpi(health([message('MC1', '2027-01-03T00:00:00Z')]), [record('MC1', { owner: '\u200b' })])).toMatchObject({ value: '1', status: 'cr' });
  });

  it('keeps what was typed while a save was running', () => {
    const sent = { owner: ' Adele ', state: 'open', expectedVersion: 1 };
    const saved = { owner: 'Adele', state: 'open', expectedVersion: 2 };
    expect(afterSave({ ...sent }, sent, saved)).toBe(saved);
    expect(afterSave({ ...sent, owner: 'Adele Vance' }, sent, saved)).toEqual({ owner: 'Adele Vance', state: 'open', expectedVersion: 2 });
  });
});

describe('storage collection', () => {
  const row = (used: unknown, more: object = {}) => ({ isDeleted: false, storageUsedInBytes: used, reportRefreshDate: day(1), ...more });

  it('adds up the sites once per report date', async () => {
    db.readPoints.mockResolvedValue([{ at: Date.parse(day(2)), data: { bytes: 5 } }]);
    const out = await storagePool(TID, { data: [row(10), row(20), row(99, { isDeleted: true })] }, NOW);
    expect(out).toEqual({ points: [{ day: day(2), bytes: 5 }, { day: day(1), bytes: 30 }] });
    expect(db.savePoints).toHaveBeenCalledWith(TID, 'storage:sharepoint', [{ at: Date.parse(day(1)), data: { bytes: 30 } }]);
  });

  it('gives a reason and stores nothing when the total is not known', async () => {
    for (const data of [[row(10), row(null)], [row(10), row(5, { isDeleted: null })], [row(10, { reportRefreshDate: day(9) })], []]) {
      const out = await storagePool(TID, { data }, NOW);
      expect(out.points).toEqual([]);
      expect(out.reason).toBeTruthy();
    }
    expect(await storagePool(TID, { data: null, failed: 'denied' }, NOW)).toEqual({ points: [], reason: 'Needs Reports.Read.All.' });
    expect(db.savePoints).not.toHaveBeenCalled();
    db.savePoints.mockRejectedValue(new Error('down'));
    expect((await storagePool(TID, { data: [row(1)] }, NOW)).reason).toContain('database');
  });

  it('reads the seats of products that include SharePoint', () => {
    const sku = (plan: string, enabled: unknown, skuId = SKU) => ({ skuId, prepaidUnits: { enabled }, servicePlans: [{ servicePlanName: plan }] });
    expect(licenseBasis([sku('SHAREPOINTENTERPRISE', 5), sku('SHAREPOINTWAC', 9, TID), sku('EXCHANGE_S_ENTERPRISE', 9, OID)])).toEqual({ [SKU]: 5 });
    expect(licenseBasis([sku('SHAREPOINTSTANDARD', 0)])).toEqual({});
    expect(licenseBasis([sku('SHAREPOINTSTANDARD', undefined)])).toBeUndefined();
    expect(licenseBasis([{ skuId: SKU, prepaidUnits: { enabled: 1 } }])).toBeUndefined();
  });
});

describe('operator routes', () => {
  const CHANGE = '/api/services/health/changes/MC1';
  const STORAGE = '/api/services/sharepoint/storage-capacity';
  const reader: User = { tid: TID, name: 'reader@contoso.com', hasRole: true, oid: OID };
  const operator: User = { ...reader, name: 'op@contoso.com', hasOperatorRole: true };
  const change = { owner: ' Adele Vance ', state: 'open', dueOn: '2027-01-10', expectedVersion: 0 };
  const storage = { capacityGb: 20992.5, expectedVersion: 0 };
  let snapshots: Partial<Record<string, ServiceSnapshot>>;

  async function call(user: User, method: 'GET' | 'POST', url: string, payload?: unknown) {
    const app = Fastify();
    app.addHook('preHandler', async (req) => { (req as unknown as { user: User }).user = user; });
    await app.register(operatorRoutes);
    const res = await app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
    await app.close();
    return { status: res.statusCode, body: res.json() };
  }

  beforeEach(() => {
    snapshots = {
      health: health([message('MC1', '2027-01-05T00:00:00Z'), message('MC2', '2027-01-05T00:00:00Z', ['Exchange Online'])]),
      licensing: { service: 'licensing', collectedAt: iso(NOW), kpis: [], tables: [], licenseBasis: { [SKU]: 5 } },
    };
    db.latest.mockImplementation(async (tid: string, service: string) => (tid === TID ? snapshots[service] : undefined));
    db.loadChanges.mockResolvedValue([]);
    db.loadCapacity.mockResolvedValue(null);
    db.saveChange.mockImplementation(async (_tid, _actor, messageId, { expectedVersion, ...input }) => ({ record: { ...input, messageId, version: expectedVersion + 1, updatedAt: iso(NOW) } }));
    db.saveCapacity.mockImplementation(async (_tid, _actor, { licenses, capacityGb }) => ({ record: { capacityGb, licenses, confirmedAt: iso(NOW), version: 1 } }));
  });

  it('refuses every write without Hub.Operator and lets readers read', async () => {
    const users: User[] = [reader, { ...reader, hasTraceRole: true }, { ...operator, hasRole: false }, { ...operator, oid: undefined }];
    for (const user of users) {
      for (const [url, body] of [[CHANGE, change], [STORAGE, storage]] as const) expect((await call(user, 'POST', url, body)).status).toBe(403);
      expect((await call(user, 'GET', '/api/services/health/changes')).body.canEdit).toBe(false);
      expect((await call(user, 'GET', STORAGE)).body.canEdit).toBe(false);
    }
    expect(db.saveChange).not.toHaveBeenCalled();
    expect(db.saveCapacity).not.toHaveBeenCalled();
    expect((await call(operator, 'GET', '/api/services/health/changes')).body).toMatchObject({ canEdit: true, items: [{ id: 'MC1', record: null }] });
    expect((await call(operator, 'GET', STORAGE)).body).toMatchObject({ canEdit: true, capacity: null, kpi: { value: 'n/a' } });
  });

  it('takes the tenant and the actor from the session', async () => {
    const actor = { oid: OID, name: 'op@contoso.com' };
    expect(await call(operator, 'POST', CHANGE, change)).toMatchObject({ status: 200, body: { owner: 'Adele Vance', version: 1 } });
    expect(db.saveChange).toHaveBeenCalledWith(TID, actor, 'MC1', { ...change, owner: 'Adele Vance' });
    const saved = await call(operator, 'POST', STORAGE, storage);
    expect(saved.status).toBe(200);
    expect(saved.body).not.toHaveProperty('licenses');
    expect(db.saveCapacity).toHaveBeenCalledWith(TID, actor, { ...storage, licenses: { [SKU]: 5 } });
    for (const extra of [{ tid: OID }, { tenantId: OID }, { tenant_id: OID }, { actor: 'x' }, { oid: TID }, { confirmedAt: '2030-01-01' }, { licenses: {} }]) {
      expect((await call(operator, 'POST', CHANGE, { ...change, ...extra })).status).toBe(400);
      expect((await call(operator, 'POST', STORAGE, { ...storage, ...extra })).status).toBe(400);
    }
    expect(db.saveChange).toHaveBeenCalledOnce();
    expect(db.saveCapacity).toHaveBeenCalledOnce();
  });

  it('refuses invalid input', async () => {
    for (const bad of [
      { owner: '' }, { owner: '   ' }, { owner: 'x'.repeat(101) }, { owner: 'a\u0000b' }, { owner: 'a\nb' }, { owner: 'a\u202eb' }, { owner: '\u200b' }, { owner: '\u3164' }, { owner: '...' }, { owner: 5 }, { owner: undefined },
      { state: 'closed' }, { state: 'toString' }, { dueOn: '2027-02-30' }, { dueOn: '2027-1-5' }, { dueOn: '2019-12-31' }, { dueOn: '2100-01-01' }, { dueOn: '' },
      { expectedVersion: -1 }, { expectedVersion: 1.5 }, { expectedVersion: '0' }, { expectedVersion: undefined },
    ]) expect((await call(operator, 'POST', CHANGE, { ...change, ...bad })).status, JSON.stringify(bad)).toBe(400);
    for (const id of ['mc1', 'MC', 'MC12345678901', 'MC1x', "MC1'--", 'XX1']) {
      expect((await call(operator, 'POST', `/api/services/health/changes/${encodeURIComponent(id)}`, change)).status, id).toBe(400);
    }
    for (const bad of [{ capacityGb: 0 }, { capacityGb: -5 }, { capacityGb: 104_857_601 }, { capacityGb: '5' }, { capacityGb: null }, { capacityGb: 1.005 }, { expectedVersion: null }]) {
      expect((await call(operator, 'POST', STORAGE, { ...storage, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await call(operator, 'POST', CHANGE, { ...change, owner: 'x'.repeat(3000) })).status).toBe(413);
    expect(db.saveChange).not.toHaveBeenCalled();
    expect(db.saveCapacity).not.toHaveBeenCalled();
    expect((await call(operator, 'POST', CHANGE, { owner: null, state: 'done', dueOn: null, expectedVersion: 3 })).status).toBe(200);
  });

  it('accepts only current Teams changes of the tenant', async () => {
    for (const id of ['MC2', 'MC3']) expect((await call(operator, 'POST', `/api/services/health/changes/${id}`, change)).status).toBe(404);
    expect((await call({ ...operator, tid: OID }, 'POST', CHANGE, change)).status).toBe(409);
    snapshots.health = health([], { healthItems: { issues: [], messages: [], messagesUnavailable: 'Needs ServiceMessage.Read.All' } });
    expect((await call(operator, 'POST', CHANGE, change)).status).toBe(409);
    expect((await call(operator, 'GET', '/api/services/health/changes')).body).toEqual({ canEdit: false, unavailable: 'Needs ServiceMessage.Read.All', items: [] });
    expect(db.saveChange).not.toHaveBeenCalled();
  });

  it('reports a conflict and a revoked tenant', async () => {
    for (const [failed, status] of [['conflict', 409], ['inactive', 403]] as const) {
      db.saveChange.mockResolvedValue({ failed });
      db.saveCapacity.mockResolvedValue({ failed });
      for (const [url, body] of [[CHANGE, change], [STORAGE, storage]] as const) {
        const res = await call(operator, 'POST', url, body);
        expect(res.status).toBe(status);
        expect(res.body.code).toBe(failed === 'conflict' ? EDIT_CONFLICT : undefined);
      }
    }
  });

  it('shows an old or failed collection as out of date and refuses change edits, as the cards do', async () => {
    const CHANGES = '/api/services/health/changes';
    const old = iso(NOW - DAY);
    db.loadCapacity.mockResolvedValue({ capacityGb: 4000, confirmedAt: iso(NOW), licenses: { [SKU]: 5 }, version: 1 });
    snapshots.sharepoint = {
      service: 'sharepoint', collectedAt: iso(NOW), tables: [], kpis: [{ label: 'Total storage used', value: '1 GB', status: 'in', statusText: 'Info', hint: '' }],
      storagePool: { points: Array.from({ length: 29 }, (_, i) => ({ day: day(28 - i), bytes: GB })) },
    };
    expect((await call(operator, 'GET', STORAGE)).body).toMatchObject({ kpi: { status: 'ok' }, facts: { usedGb: 1 } });

    snapshots.health!.collectedAt = old;
    snapshots.sharepoint.collectedAt = old;
    expect((await call(operator, 'GET', CHANGES)).body).toEqual({ canEdit: false, unavailable: OUT_OF_DATE, items: [] });
    const refused = await call(operator, 'POST', CHANGE, change);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain(OUT_OF_DATE);
    expect(refused.body).not.toHaveProperty('code');
    expect(db.saveChange).not.toHaveBeenCalled();

    const panel = (await call(operator, 'GET', STORAGE)).body;
    expect(panel).toMatchObject({ canEdit: true, facts: {}, capacity: { capacityGb: 4000 } });
    const [page] = await withOperatorKpis(TID, [snapshots.sharepoint]);
    expect(panel.kpi).toEqual(present(page, TID).kpis.find((k) => k.label === STORAGE_LABEL));
    expect(panel.kpi).toMatchObject({ value: 'n/a', status: 'in', hint: OUT_OF_DATE });
    expect((await call(operator, 'POST', STORAGE, { ...storage, expectedVersion: 1 })).status).toBe(200);

    snapshots.health = { ...snapshots.health!, collectedAt: iso(NOW), error: 'Microsoft Graph returned 500' };
    expect((await call(operator, 'GET', CHANGES)).body).toMatchObject({ canEdit: false, unavailable: OUT_OF_DATE });
  });

  it('adds the cards when a page is read, without names or internal fields', async () => {
    db.loadChanges.mockResolvedValue([record('MC1', { owner: 'Adele Vance' })]);
    db.loadCapacity.mockResolvedValue({ capacityGb: 4000, confirmedAt: iso(NOW), licenses: { [SKU]: 5 }, version: 1 });
    const sharepoint: ServiceSnapshot = {
      service: 'sharepoint', collectedAt: iso(NOW), tables: [], kpis: [{ label: 'Total storage used', value: '1 GB', status: 'in', statusText: 'Info', hint: '' }],
      storagePool: { points: [{ day: day(1), bytes: GB }] },
    };
    const out = await withOperatorKpis(TID, [{ ...snapshots.health!, messageIds: ['MC1'] }, sharepoint, snapshots.licensing!]);
    expect(out[0].kpis.map((k) => k.label)).toEqual(['Active incidents', MESSAGES_LABEL, CHANGES_LABEL]);
    expect(out[0].kpis[2]).toMatchObject({ value: '0', status: 'ok' });
    expect(out[1].kpis[1]).toMatchObject({ label: STORAGE_LABEL, value: 'n/a', statusText: 'Building history' });
    expect(JSON.stringify(out)).not.toMatch(/Adele|storagePool|licenseBasis|messageIds/);
    // An old snapshot shows no number, even though the card is made now.
    expect(present({ ...out[0], collectedAt: iso(NOW - DAY) }, TID).kpis.every((k) => k.value === 'n/a')).toBe(true);
  });

  it('still shows the page when the records cannot be read, and logs no values', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.loadChanges.mockRejectedValue(Object.assign(new Error('bad value Adele Vance'), { code: '42501', detail: 'Adele Vance' }));
    const [out] = await withOperatorKpis(TID, [snapshots.health!]);
    expect(out.kpis[2]).toMatchObject({ value: 'n/a', statusText: 'Incomplete' });
    expect((await call(operator, 'GET', '/api/services/health/changes')).body).toMatchObject({ canEdit: false, items: [] });
    expect(log).toHaveBeenCalledWith('reading change records failed', 'Error 42501');
    expect(log.mock.calls.flat().join()).not.toContain('Adele');
    log.mockRestore();
  });
});
