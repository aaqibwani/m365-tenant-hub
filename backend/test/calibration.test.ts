import {
  calibrate, calibrationNote, coveredByKpi, exchangeCheckRows, exchangePageStatus, KPIS_IN_CALIBRATION, missingExchangeChecks, overviewCoverage, POSTURE_KPIS, serviceStatus,
  type ExchangeConfiguration, type Kpi, type PostureFinding, type ServiceSnapshot, type Status,
} from '@hub/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { safeError } from '../src/safeError';
import { CALIBRATED, calibrateAll, enableWarnings } from './calibrationState';

const shipped = [...KPIS_IN_CALIBRATION] as string[];
const LABEL = 'License assignment failures';
const card = (more: Partial<Kpi> = {}): Kpi => ({ label: LABEL, value: '5', status: 'wn', statusText: 'Fix', hint: 'Hint', action: 'Do it', listKey: 'license-errors', ...more });
const check = (more: Partial<PostureFinding> = {}): PostureFinding =>
  ({ id: 'x', title: 'Check', status: 'ok', state: 'ready', detail: '', coverage: '', action: '', refs: [], permissions: [], ...more });
const snap = (kpis: Kpi[], more: Partial<ServiceSnapshot> = {}): ServiceSnapshot =>
  ({ service: 'licensing', collectedAt: '2027-01-01T00:00:00Z', kpis, tables: [], ...more });

beforeEach(calibrateAll);

describe('calibration', () => {
  it('never holds back the two KPIs that report facts', () => {
    for (const label of ['Apps approaching credential expiry', 'Potential malicious inbox exposure']) {
      expect(shipped).not.toContain(label);
      for (const status of ['wn', 'cr'] as const) expect(calibrate(card({ label, status }))).toEqual(card({ label, status }));
    }
    for (const label of shipped) expect(CALIBRATED).toContain(label);
  });

  it.each([['wn', 'a warning'], ['cr', 'critical']] as const)('holds back %s and keeps the value, the list and the severity', (status, text) => {
    const held = calibrate(card({ status }));
    expect(held).toMatchObject({ value: '5', status: 'in', statusText: 'Calibrating', listKey: 'license-errors', action: 'Do it', calibrating: { status, statusText: 'Fix' } });
    expect(calibrationNote(held)).toBe(`Calibrating: this does not warn yet. It would be ${text} (Fix).`);
    expect(held.hint).toBe(`Hint\n${calibrationNote(held)}`);
    expect(calibrate(held)).toEqual(held);
    enableWarnings();
    expect(calibrate(card({ status }))).toEqual(card({ status }));
  });

  it('leaves healthy, informational and n/a cards alone, and keeps an n/a reason that would warn', () => {
    for (const same of [card({ status: 'ok' }), card({ status: 'in' }), card({ value: 'n/a', status: 'in', statusText: 'No access' })]) {
      expect(calibrate(same)).toEqual(same);
      expect(calibrationNote(same)).toBeUndefined();
    }
    expect(calibrate(card({ value: 'n/a', status: 'cr', statusText: 'Low space, confirm again' })))
      .toMatchObject({ value: 'n/a', status: 'in', statusText: 'Low space, confirm again', calibrating: { status: 'cr' } });
  });

  it('never makes a page healthy by holding back a warning', () => {
    const healthy = card({ label: 'Other', status: 'ok' });
    expect(serviceStatus(snap([healthy, calibrate(card())]))).toBe('in');
    expect(serviceStatus(snap([healthy, calibrate(card({ status: 'ok' }))]))).toBe('ok');
    expect(serviceStatus(snap([healthy], { posture: [check({ state: 'delayed', status: 'in' })] }))).toBe('in');
    enableWarnings();
    expect(serviceStatus(snap([healthy, calibrate(card())]))).toBe('wn');
  });

  it('hides no posture check behind a KPI in calibration', () => {
    for (const { kpis } of Object.values(POSTURE_KPIS)) for (const label of kpis) expect(CALIBRATED).not.toContain(label);
    const label = 'Apps approaching credential expiry';
    const app = check({ id: 'appRegistrations', status: 'wn' });
    expect(coveredByKpi(app, snap([calibrate(card({ label }))], { service: 'entra' }))).toBe(true);
    expect(coveredByKpi(app, snap([card({ label, status: 'in' })], { service: 'entra' }))).toBe(false);
  });
});

describe('Exchange checks outside the Exchange page', () => {
  const config = (status: Status, more: Partial<ExchangeConfiguration> = {}, finding: Partial<PostureFinding> = {}): ExchangeConfiguration => ({
    pending: false, stale: false, collectedAt: '2027-01-01T00:00:00Z',
    sections: [{ source: 'inboundConnectors', status: 'available', total: 1, incomplete: false, rows: [['secret connector']] }],
    findings: [check({ id: 'exoInboundConnectors', status, table: { title: 'Affected items', columns: ['Name'], rows: [['secret connector']] }, ...finding })], ...more,
  });
  const healthy = [snap([card({ label: 'Other', status: 'ok' })])];

  it('gives each result once, without the configuration', () => {
    const rows = exchangeCheckRows(config('cr'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'exoInboundConnectors', status: 'cr', state: 'ready' });
    expect(JSON.stringify(rows)).not.toContain('secret connector');
    expect(exchangeCheckRows(undefined)).toEqual([]);
    expect(exchangeCheckRows(config('ok', { findings: [] }))).toEqual([]);
  });

  it('keeps failed, denied, stale and incomplete results apart from healthy', () => {
    for (const state of ['unavailable', 'incomplete', 'delayed'] as const) {
      expect(exchangeCheckRows(config('in', {}, { state }))[0]).toMatchObject({ status: 'in', state });
      expect(overviewCoverage(healthy, config('in', {}, { state }), false)).toBe('partial');
    }
  });

  it('says All clear only when no Exchange check needs attention and all are known', () => {
    expect(overviewCoverage(healthy, config('ok'), false)).toBe('clear');
    for (const status of ['cr', 'wn'] as const) expect(overviewCoverage(healthy, config(status), false)).toBe('checks');
    expect(overviewCoverage(healthy, undefined, false)).toBe('partial');
    expect(overviewCoverage(healthy, config('ok'), true)).toBe('partial');
    expect(overviewCoverage(healthy, config('ok', { stale: true }), false)).toBe('partial');
    const notConfigured = config('ok', { findings: [], sections: [{ source: 'inboundConnectors', status: 'notConfigured', total: 0, incomplete: false, rows: [] }] });
    expect(overviewCoverage(healthy, notConfigured, false)).toBe('clear');
    expect(overviewCoverage([...healthy, snap([], { error: 'Graph 500' })], config('cr'), false)).toBe('unknown');
  });

  it('says why checks are missing, without counting Not configured as a problem', () => {
    const notConfigured = config('ok', { findings: [], sections: [{ source: 'inboundConnectors', status: 'notConfigured', total: 0, incomplete: false, rows: [] }] });
    expect(missingExchangeChecks(notConfigured, false)).toBe('notConfigured');
    expect(exchangePageStatus('ok', notConfigured, false)).toBe('ok');
    expect(exchangeCheckRows(notConfigured)).toEqual([]);
    expect(missingExchangeChecks(config('ok'), false)).toBeUndefined();
    expect(missingExchangeChecks(undefined, false)).toBeUndefined();
    expect(missingExchangeChecks(notConfigured, true)).toBe('failed');
    for (const pending of [true, false]) expect(missingExchangeChecks(config('ok', { findings: [], sections: [], pending }), false)).toBe(pending ? 'pending' : 'notCollected');
  });

  it('does not say All clear while a KPI in calibration would warn', () => {
    expect(overviewCoverage([snap([calibrate(card())])], config('ok'), false)).toBe('partial');
  });
});

describe('safeError', () => {
  const secret = 'Bearer eyJabc.def for adele@contoso.com at https://graph.microsoft.com/users/adele';

  it('keeps the kind, code, cause and place of an error', () => {
    expect(safeError(new Error('timeout exceeded when trying to connect'))).toMatch(/^Error timeout exceeded when trying to connect at calibration\.test\.ts:\d+$/);
    expect(safeError(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toContain('TimeoutError The operation was aborted due to timeout');
    const cause = Object.assign(new Error(`connect ${secret}`), { code: 'ECONNREFUSED' });
    expect(safeError(new TypeError('fetch failed', { cause }))).toMatch(/^TypeError fetch failed caused by Error ECONNREFUSED at /);
    expect(safeError(new Error(`Graph 503 for ${secret}`))).toMatch(/^Error Graph 503 at /);
  });

  it('keeps the collector that called the Graph client', () => {
    const e = new Error('Graph 403');
    e.stack = ['Error: Graph 403', ...['graph.ts:10', 'graph.ts:20', 'graph.ts:30', 'collectors/tenant.ts:187', 'collectors/index.ts:20'].map((at) => `    at read (/app/src/${at}:5)`)].join('\n');
    expect(safeError(e)).toBe('Error Graph 403 at graph.ts:10 < tenant.ts:187 < index.ts:20');
  });

  it('never repeats free text', () => {
    const named = new Error(secret);
    named.name = secret;
    const inStack = new Error(`${secret}\n    at adele (adele.contoso.js:1:1)`);
    for (const e of [new Error(secret), named, inStack, new Error('x', { cause: new Error(secret) }), Object.assign(new Error(secret), { code: secret }),
      Object.assign(new Error(secret), { code: '23514', detail: secret }), new Error('x', { cause: Object.assign(new Error(secret), { code: '23514' }) }), secret, { message: secret }]) {
      expect(safeError(e)).not.toMatch(/eyJ|adele|https|Bearer/i);
    }
    expect(safeError(Object.assign(new Error(secret), { code: '23514' }))).toBe('Error 23514');
    expect(safeError(secret)).toBe('Unknown error');
  });
});
