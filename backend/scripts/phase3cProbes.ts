// Phase 3C source probes. Each one tests whether a Microsoft source can feed a planned KPI.
// Usage and setup: docs/source-probes.md.
//
// Responses hold addresses, subjects, phone numbers and IP addresses. Only these may be printed:
// fixed text, HTTP status, counts, ages and field names from the fixed lists below. Never print a
// value, a name taken from a response, a response body or an error message from a service.
import { z } from 'zod';
import { ExchangeError, exchangeFor, type QuarantineSample } from '../src/exchange/client';
import { credential } from '../src/graph';

export type Outcome = 'pass' | 'inconclusive' | 'fail';
type Row = Record<string, unknown>;
type Probe = (tid: string) => Promise<Outcome>;

const GRAPH = 'https://graph.microsoft.com';
const TIMEOUT_MS = 30_000;
const MAX_BYTES = 5 * 1024 * 1024;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// A pass needs at least this share of rows with every needed value in the same row.
const MIN_PERCENT = 90;
// Microsoft says that stream values can be missing, so fewer streams are enough.
const MIN_STREAM_PERCENT = 50;
const AUDIO_ACKNOWLEDGEMENT = '--acknowledge-organization-wide-call-records';
// Microsoft's message trace application. It must exist in the tenant; the probe only looks for it.
const MESSAGE_TRACE_APP = '8bd644d1-64a1-4d4b-ae52-2e0cbf64e373';

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const print = (text: string) => console.log(`  ${text}`);

function finish(outcome: Outcome, text: string): Outcome {
  print(`${{ pass: 'PASS', inconclusive: 'INCONCLUSIVE', fail: 'FAIL' }[outcome]}  ${text}`);
  return outcome;
}

// ---------------------------------------------------------------- Graph access

async function graphToken(tid: string): Promise<{ token: string; roles: string[] } | undefined> {
  try {
    const token = (await credential(tid).getToken(`${GRAPH}/.default`, { abortSignal: AbortSignal.timeout(TIMEOUT_MS) }))?.token;
    if (!token) return undefined;
    // Read for display and to skip calls that cannot succeed. It authorizes nothing.
    const claims: unknown = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    if (!isRow(claims)) return undefined;
    return { token, roles: Array.isArray(claims.roles) ? claims.roles.filter((r): r is string => typeof r === 'string') : [] };
  } catch {
    // Identity and parser errors can quote the tenant or the token.
    return undefined;
  }
}

/** Returns a token that holds at least one of the permissions, and prints which ones it holds. */
async function authorize(tid: string, permissions: string[]) {
  const access = await graphToken(tid);
  if (!access) {
    finish('fail', 'No usable Graph token. Check the tenant ID, admin consent and the app credential. No calls were made.');
    return undefined;
  }
  for (const p of permissions) print(`permission ${p}: ${access.roles.includes(p) ? 'held' : 'NOT held'}`);
  if (!permissions.some((p) => access.roles.includes(p))) {
    finish('fail', 'MISSING PERMISSION. Grant it with admin consent, then run again. No calls were made.');
    return undefined;
  }
  return access;
}

interface Reply {
  status?: number;
  body?: unknown;
  retryAfter?: number;
  tooLarge?: boolean;
  // The status arrived, but the connection ended before the whole body did.
  cutOff?: boolean;
  // What the error text mentioned. The text itself is dropped.
  hint?: 'license' | 'messageTraceApp';
}

// Only these statuses can mean that setup or a license is missing. A server error can mention either by chance.
const SETUP_STATUSES = new Set([400, 401, 403, 404]);

async function readText(res: Response): Promise<{ text?: string; tooLarge?: boolean; cutOff?: boolean }> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) return { tooLarge: true };
      chunks.push(chunk);
    }
  } catch {
    return { cutOff: true };
  }
  return { text: Buffer.concat(chunks).toString('utf8') };
}

/** One attempt, so throttling is reported rather than hidden by a retry. */
async function call(token: string, path: string, options: { body?: object; prefer?: string } = {}): Promise<Reply> {
  let status: number | undefined;
  try {
    const res = await fetch(`${GRAPH}${path}`, {
      method: options.body ? 'POST' : 'GET',
      redirect: 'manual',
      headers: {
        Authorization: `Bearer ${token}`, Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.prefer ? { Prefer: options.prefer } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = res.status;
    const { text, ...problem } = await readText(res);
    if (!res.ok) {
      const wait = res.headers.get('retry-after') ?? '';
      const hint = !SETUP_STATUSES.has(status) ? undefined
        : text?.includes(MESSAGE_TRACE_APP) ? 'messageTraceApp'
          : /licen[cs]e|subscription|not applicable to target tenant/i.test(text ?? '') ? 'license' : undefined;
      return { status, hint, retryAfter: /^\d{1,6}$/.test(wait) ? Number(wait) : undefined };
    }
    if (text === undefined) return { status, ...problem };
    return { status, body: JSON.parse(text) as unknown };
  } catch {
    return { status };
  }
}

/** The rows of a collection, or undefined when the call failed or the response had no list. */
const rowsOf = (reply: Reply): Row[] | undefined =>
  isRow(reply.body) && Array.isArray(reply.body.value) && reply.body.value.every(isRow) ? reply.body.value : undefined;
const hasNext = (reply: Reply) => isRow(reply.body) && isText(reply.body['@odata.nextLink']);

function explain({ status, hint, retryAfter, tooLarge, cutOff }: Reply): string {
  if (tooLarge) return 'The response was larger than 5 MB and was not read.';
  if (cutOff) return 'The service answered, but the response stopped before it was complete: network error or 30-second timeout.';
  if (status === undefined) return 'No response: network error or 30-second timeout.';
  if (status === 429) return `THROTTLED. Retry-After: ${retryAfter === undefined ? 'not given' : `${retryAfter} s`}. Wait and run again.`;
  if (hint === 'messageTraceApp') return 'SETUP INCOMPLETE. Microsoft\'s message trace service principal is missing or still being provisioned.';
  if (hint === 'license') return 'MISSING LICENSE OR SERVICE. The service says that the tenant is not licensed or set up for it.';
  if (status === 401 || status === 403) return 'ACCESS DENIED although the token holds a listed permission. Consent may be new, or the service needs another permission, role or license.';
  if (status >= 300 && status < 400) return 'REDIRECTED. The service answered with a redirect, which probes never follow. The endpoint may have moved, or the tenant may be in another cloud.';
  if (status === 404) return 'NOT FOUND. The service may not be set up in this tenant.';
  if (status >= 500) return 'SERVICE ERROR. Run again later.';
  if (status >= 200 && status < 300) return 'The response did not have the documented shape.';
  return 'The request was rejected.';
}

const WARNED = 'Exchange added a warning, so rows can be missing and an empty result proves nothing. Run again later. If it stays, an administrator can read the warning in PowerShell.';
const FIRST_PAGE_EMPTY = 'FIRST PAGE EMPTY. Access works and the service offers more pages, but probes read only one. This does not mean that there is no data.';

// ---------------------------------------------------------------- Fields and values

// The only field names that can be printed. Anything else in a response is counted.
// Graph and Intune names are the documented properties.
const FIELDS = {
  mail: ['id', 'messageId', 'receivedDateTime', 'status', 'senderAddress', 'recipientAddress', 'subject', 'size', 'fromIP', 'toIP'],
  // Microsoft documents only the PermissionTo* output. The other names are expected, not documented.
  quarantine: ['Identity', 'MessageId', 'ReceivedTime', 'Expires', 'ReleaseStatus', 'Released', 'SystemReleased', 'ReleasedUser', 'ReleasedBy',
    'QuarantinedUser', 'SenderAddress', 'RecipientAddress', 'RecipientCount', 'RecipientTag', 'Subject', 'Size', 'Type', 'QuarantineTypes',
    'PolicyType', 'PolicyName', 'TagName', 'EntityType', 'Direction', 'Organization', 'Reported', 'DeletedForRecipients',
    'PermissionToAllowSender', 'PermissionToBlockSender', 'PermissionToDelete', 'PermissionToDownload', 'PermissionToPreview',
    'PermissionToRelease', 'PermissionToRequestRelease', 'PermissionToViewHeader'],
  report: ['PolicyId', 'PolicyName', 'PolicyType', 'UnifiedPolicyType', 'PolicyBaseTypeName', 'PolicyPlatformType', 'UnifiedPolicyPlatformType',
    'NumberOfNotApplicableDevices', 'NumberOfCompliantDevices', 'NumberOfNonCompliantDevices', 'NumberOfErrorDevices', 'NumberOfConflictDevices',
    'NumberOfNonCompliantOrErrorDevices', 'NumberOfInProgressDevices', 'NumberOfRemovedDevices', 'TemplateVersion', 'ProfileSource'],
  directRouting: ['id', 'correlationId', 'callType', 'successfulCall', 'finalSipCode', 'finalSipCodePhrase', 'callEndSubReason',
    'inviteDateTime', 'startDateTime', 'endDateTime', 'failureDateTime', 'duration', 'trunkFullyQualifiedDomainName', 'mediaBypassEnabled',
    'mediaPathLocation', 'signalingLocation', 'callerNumber', 'calleeNumber', 'userId', 'userPrincipalName', 'userDisplayName'],
  callRecord: ['id', 'type', 'version', 'modalities', 'startDateTime', 'endDateTime', 'lastModifiedDateTime', 'joinWebUrl',
    'organizer', 'participants', 'organizer_v2', 'participants_v2', 'sessions'],
  stream: ['streamId', 'streamDirection', 'startDateTime', 'endDateTime', 'audioCodec', 'averageAudioDegradation', 'averageJitter', 'maxJitter',
    'averageAudioNetworkJitter', 'maxAudioNetworkJitter', 'averagePacketLossRate', 'maxPacketLossRate', 'averageRoundTripTime', 'maxRoundTripTime',
    'averageRatioOfConcealedSamples', 'maxRatioOfConcealedSamples', 'packetUtilization', 'averageBandwidthEstimate',
    'isAudioForwardErrorCorrectionUsed', 'postForwardErrorCorrectionPacketLossRate', 'wasMediaBypassed', 'videoCodec', 'averageFreezeDuration',
    'rmsFreezeDuration', 'averageReceivedFrameRate', 'averageVideoFrameLossPercentage', 'averageVideoFrameRate', 'averageVideoPacketLossRate',
    'lowFrameRateRatio', 'lowVideoProcessingCapabilityRatio'],
};
// Guesses: Microsoft does not document a field for the time of a release request.
const REQUEST_TIMES = ['ReleaseRequestedTime', 'ReleaseRequestTime', 'ReleaseRequestedDateTime', 'ReleaseRequestDateTime', 'ReleaseRequestedDate',
  'ReleaseRequestDate', 'RequestedTime', 'RequestTime', 'RequestedDateTime', 'RequestDateTime', 'RequestedDate', 'RequestDate'];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const namesIn = (rows: Row[]) => [...new Set(rows.flatMap((r) => Object.keys(r)))];

function printFields(label: string, rows: Row[], known: string[]) {
  const names = namesIn(rows);
  const listed = known.filter((k) => names.some((n) => same(n, k)));
  const withheld = names.filter((n) => !known.some((k) => same(n, k))).length;
  print(`${label} fields: ${listed.join(', ') || 'none expected'}${withheld ? ` (${withheld} unlisted name(s) withheld)` : ''}`);
}

/** A value by field name. Services differ in letter case. */
function valueOf(row: Row, name: string): unknown {
  const key = Object.keys(row).find((k) => same(k, name));
  return key === undefined ? undefined : row[key];
}

type Check = (v: unknown) => boolean;
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isCount: Check = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
// Average jitter is far below an hour, so only minutes and seconds are accepted.
const isJitter: Check = (v) => typeof v === 'string' && /^PT(?=\d)(?:\d+M)?(?:\d+(?:\.\d+)?S)?$/.test(v);

/** Milliseconds, or NaN. Date.parse alone accepts text such as "1". A time without an offset is read as UTC. */
function timeOf(v: unknown): number {
  const match = typeof v === 'string' ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/i.exec(v) : null;
  return match ? Date.parse(match[1] ? match[0] : `${match[0]}Z`) : Number.NaN;
}
/** A date between `past` ago and `future` from now. This also rejects the year 0001, which Graph uses for "no date". */
const dateWithin = (past: number, future = 5 * MINUTE): Check => (v) => {
  const t = timeOf(v);
  return t >= Date.now() - past && t <= Date.now() + future;
};

/**
 * Prints how many rows have a usable value for each needed field, and for all of them together.
 * True when enough rows have them all.
 */
function printUsable(rows: Row[], needed: Record<string, Check>, percent = MIN_PERCENT): boolean {
  const checks = Object.entries(needed);
  const count = (test: (r: Row) => boolean) => rows.filter(test).length;
  const all = count((r) => checks.every(([name, ok]) => ok(valueOf(r, name))));
  print(`usable values: ${checks.map(([name, ok]) => `${name} ${count((r) => ok(valueOf(r, name)))}/${rows.length}`).join(', ')}`);
  print(`rows with every needed value: ${all}/${rows.length} (a pass needs ${percent}%)`);
  return rows.length > 0 && all * 100 >= rows.length * percent;
}

const TOO_FEW = 'Readable, but too few rows have every value the KPI needs. See the usable values above.';

const duration = (ms: number) => (Math.abs(ms) < HOUR ? `${Math.round(ms / MINUTE)} min` : `${(ms / HOUR).toFixed(1)} h`);
const times = (rows: Row[], name: string) => rows.map((r) => timeOf(valueOf(r, name))).filter((t) => t > Date.UTC(2000, 0, 1));

function printAges(rows: Row[], name: string, more: boolean) {
  const found = times(rows, name);
  if (!found.length) return print(`age by ${name}: no readable dates`);
  const scope = more ? ' (this page only, not the whole window)' : '';
  print(`age by ${name}: newest ${duration(Date.now() - Math.max(...found))}, oldest ${duration(Date.now() - Math.min(...found))}${scope}`);
}

function printCall(label: string, reply: Reply, rows?: Row[]) {
  print(`${label}: HTTP ${reply.status ?? 'none'}${rows ? `, ${rows.length} row(s), next page: ${hasNext(reply) ? 'yes' : 'no'}` : ''}`);
}

const isoSeconds = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

// ---------------------------------------------------------------- 1. Mail delivery

const TRACE_STATUSES = new Set(['gettingStatus', 'pending', 'failed', 'delivered', 'expanded', 'quarantined', 'filteredAsSpam', 'recalled', 'unknownFutureValue'].map((s) => s.toLowerCase()));

async function mailDelivery(tid: string): Promise<Outcome> {
  const access = await authorize(tid, ['ExchangeMessageTrace.Read.All']);
  if (!access) return 'fail';
  const principal = await call(access.token, `/v1.0/servicePrincipals(appId='${MESSAGE_TRACE_APP}')?$select=id`);
  const found = principal.status === 200 ? 'present'
    : principal.status === 404 ? 'MISSING. An administrator must create it; this probe does not'
      : 'unknown (checking needs Application.Read.All)';
  print(`message trace service principal: HTTP ${principal.status ?? 'none'}, ${found}`);

  let more = false;
  for (const hours of [2, 48]) {
    const now = Date.now();
    // The end must not be in the future, so allow for a small clock difference.
    const filter = `receivedDateTime ge ${isoSeconds(now - hours * HOUR)} and receivedDateTime le ${isoSeconds(now - MINUTE)}`;
    const reply = await call(access.token, `/v1.0/admin/exchange/tracing/messageTraces?$top=50&$filter=${encodeURIComponent(filter)}`);
    const rows = rowsOf(reply);
    printCall(`last ${hours} h`, reply, rows);
    if (!rows) {
      const missing = principal.status === 404 && (reply.status === 401 || reply.status === 403);
      const cause: Reply = missing ? { ...reply, hint: 'messageTraceApp' } : reply;
      const waiting = reply.status === 401 && cause.hint !== 'messageTraceApp'
        ? ' Message trace setup may also still be in progress: Microsoft returns 401 until it finishes, which can take several hours.' : '';
      return finish('fail', `${explain(cause)}${waiting}`);
    }
    more ||= hasNext(reply);
    if (!rows.length) continue;
    printFields('message trace', rows, FIELDS.mail);
    printAges(rows, 'receivedDateTime', hasNext(reply));
    return printUsable(rows, {
      status: (v) => isText(v) && TRACE_STATUSES.has(v.toLowerCase()),
      receivedDateTime: dateWithin((hours + 1) * HOUR),
      recipientAddress: (v) => isText(v) && /^[^\s@]+@[^\s@]+$/.test(v),
    }) ? finish('pass', 'Message traces are readable with the values the KPI needs.') : finish('inconclusive', TOO_FEW);
  }
  return finish('inconclusive', more ? FIRST_PAGE_EMPTY : 'EMPTY. Access works, but there was no mail in the last 48 hours.');
}

// ---------------------------------------------------------------- 2. Quarantine release requests

async function quarantineRequests(tid: string): Promise<Outcome> {
  const exchange = exchangeFor(tid);
  try {
    const held = await exchange.hasAppRole();
    print(`permission Exchange.ManageAsApp: ${held ? 'held' : 'NOT held'}`);
    if (!held) return finish('fail', 'MISSING PERMISSION. Complete the Exchange setup first. No Exchange calls were made.');
  } catch {
    return finish('fail', 'No usable Exchange token. Check the tenant ID, admin consent and the app credential. No Exchange calls were made.');
  }

  let emptyPage = false;
  let warned = false;
  const read = async (sample: QuarantineSample, label: string): Promise<Row[] | undefined> => {
    try {
      const { rows, status, more, warned: warning } = await exchange.quarantineSample(sample);
      print(`${label}: HTTP ${status}, ${rows.length} row(s), more pages likely: ${more ? 'yes' : 'no'}`);
      if (warning) print(`${label}: Exchange added a warning (text withheld)`);
      warned ||= warning;
      emptyPage ||= more && rows.length === 0;
      return rows;
    } catch (e) {
      const { status, message } = e instanceof ExchangeError ? e : { status: undefined, message: '' };
      print(`${label}: HTTP ${status ?? 'none'}`);
      finish('fail', status === 401 || status === 403 ? 'MISSING ROLE. The app\'s Exchange or Entra role does not allow Get-QuarantineMessage.'
        : status === 400 || status === 404 ? 'REJECTED. Usually the app\'s role lacks the cmdlet or a parameter. If --exchange also fails, the route or setup is the cause.'
          : status === 429 ? 'THROTTLED. Wait and run again.'
            : status !== undefined && status >= 300 && status < 400 ? explain({ status })
            : status === undefined || status >= 500 ? 'No usable response: network error, timeout or service error.'
              // The client's own fixed text, compared and not printed.
              : message === 'Exchange request failed' ? explain({ status, cutOff: true })
                : message === 'Exchange response too large' ? explain({ status, tooLarge: true })
                  : 'The response could not be read or did not have the expected shape.');
      return undefined;
    }
  };

  const requested = await read('requested', 'waiting for release');
  if (!requested) return 'fail';
  const any = await read('any', 'any quarantined message');
  if (!any) return 'fail';
  // After a warning no result can be trusted, so the details are printed but the verdict is fixed.
  const conclude = (outcome: Outcome, text: string) => (warned ? finish('inconclusive', WARNED) : finish(outcome, text));
  const rows = [...requested, ...any];
  if (!rows.length) {
    return conclude('inconclusive', emptyPage ? FIRST_PAGE_EMPTY : 'EMPTY. The role works, but quarantine returned nothing, so the fields are unproven.');
  }
  printFields('quarantine', rows, [...FIELDS.quarantine, ...REQUEST_TIMES]);
  if (!requested.length) {
    return conclude('inconclusive', emptyPage ? FIRST_PAGE_EMPTY : 'The role works, but no release request is waiting. Create a test request and run again.');
  }

  // Everything below looks only at the filtered rows. Other messages prove nothing about a request.
  const statuses = requested.map((r) => valueOf(r, 'ReleaseStatus'));
  if (statuses.some((s) => isText(s) && !same(s, 'Requested'))) {
    return conclude('fail', 'The release status filter returned messages with another status, so the count cannot be trusted.');
  }
  // Microsoft keeps quarantined messages for at most 30 days.
  const needed: Record<string, Check> = { ReleaseStatus: isText, Expires: dateWithin(DAY, 31 * DAY) };
  const plausibleRequest = dateWithin(31 * DAY);
  const count = (name: string) => requested.filter((r) => plausibleRequest(valueOf(r, name))).length;
  const requestTime = REQUEST_TIMES.filter((n) => count(n) > 0).sort((a, b) => count(b) - count(a))[0];
  const unlisted = requested.some((r) => Object.entries(r).some(([k, v]) => /request|time|date/i.test(k) && plausibleRequest(v)
    && ![...FIELDS.quarantine, ...REQUEST_TIMES].some((n) => same(n, k))));
  const core = printUsable(requested, needed);
  const expiry = times(requested, 'Expires');
  if (expiry.length) print(`earliest expiry of a waiting request: in ${duration(Math.min(...expiry) - Date.now())}`);
  print(`release request time: ${requestTime ? `possible field ${requestTime}`
    : unlisted ? 'NOT in an expected field, but an unlisted field holds a recent time' : 'NOT returned'}`);
  if (!core) return conclude('inconclusive', 'The role works, but too few waiting requests have a readable status and expiry.');
  if (!requestTime) {
    return conclude('inconclusive', unlisted ? 'Count and expiry are usable. An unlisted time field exists; an administrator must check in PowerShell whether it is the request time.'
      : 'Count and expiry are usable. "Waiting 4 business hours" is not, because no request time is returned.');
  }
  return printUsable(requested, { ...needed, [requestTime]: plausibleRequest })
    ? conclude('pass', 'Waiting requests, expiry and a possible request time are readable.')
    : conclude('inconclusive', 'Count and expiry are usable, but too few waiting requests have a readable request time.');
}

// ---------------------------------------------------------------- 3. Policy deployment

/** Turns an Intune report (column list plus value arrays, sometimes base64) into rows. */
function reportRows(body: unknown): { rows: Row[]; total?: number } | undefined {
  let report = body;
  if (isRow(report) && typeof report.value === 'string') {
    try {
      report = JSON.parse(Buffer.from(report.value, 'base64').toString('utf8')) as unknown;
    } catch {
      return undefined;
    }
  }
  if (!isRow(report) || !Array.isArray(report.Schema) || !Array.isArray(report.Values)) return undefined;
  const columns = report.Schema.map((c: unknown) => (isRow(c) && typeof c.Column === 'string' ? c.Column : ''));
  const rows = report.Values.filter(Array.isArray).map((v: unknown[]) => Object.fromEntries(columns.map((c, i) => [c, v[i]])));
  const total = report.TotalRowCount;
  // A total below the rows received is wrong, so it counts as unknown.
  return { rows, total: typeof total === 'number' && Number.isInteger(total) && total >= rows.length ? total : undefined };
}

async function policyDeployment(tid: string): Promise<Outcome> {
  const access = await authorize(tid, ['DeviceManagementConfiguration.Read.All']);
  if (!access) return 'fail';
  const canWrite = access.roles.some((r) => /^DeviceManagement\w*\.ReadWrite\./.test(r));
  if (canWrite) print('warning: the token also holds an Intune write permission, so this run cannot prove that read access is enough');
  for (const other of ['DeviceManagementManagedDevices.Read.All', 'DeviceManagementApps.Read.All']) {
    if (access.roles.includes(other)) print(`note: the report also accepts ${other}, which is held, so this run cannot show which permission opened it`);
  }

  const catalog = await call(access.token, '/beta/deviceManagement/configurationPolicies?$select=id,isAssigned&$top=100');
  const catalogRows = rowsOf(catalog);
  printCall('Settings Catalog policies (beta)', catalog, catalogRows);
  if (!catalogRows) print(`  ${explain(catalog)}`);
  const profiles = await call(access.token, '/v1.0/deviceManagement/deviceConfigurations?$select=id&$top=100');
  const profileRows = rowsOf(profiles);
  printCall('device configuration profiles', profiles, profileRows);
  if (!profileRows) print(`  ${explain(profiles)}`);

  // A POST by design, but it returns the report directly. It creates no export job.
  const reply = await call(access.token, '/v1.0/deviceManagement/reports/getConfigurationPolicyNonComplianceSummaryReport',
    { body: { skip: 0, top: 200 } });
  const report = reportRows(reply.body);
  const more = report?.total === undefined ? 'unknown' : report.total > report.rows.length ? 'yes' : 'no';
  print(`policy status report: HTTP ${reply.status ?? 'none'}${report ? `, ${report.rows.length} row(s), more rows: ${more}` : ''}`);
  if (!report) return finish('fail', explain(reply));
  const { rows } = report;
  if (!rows.length) return finish('inconclusive', more === 'yes' ? FIRST_PAGE_EMPTY : 'EMPTY. Access works, but the report has no policies.');

  printFields('report', rows, FIELDS.report);
  const needed = { PolicyId: isText, NumberOfErrorDevices: isCount, NumberOfConflictDevices: isCount };
  const idOf = (v: unknown) => (isText(v) ? v.toLowerCase() : undefined);
  const inReport = (policy: Row) => {
    const id = idOf(policy.id);
    return id === undefined ? [] : rows.filter((r) => idOf(valueOf(r, 'PolicyId')) === id);
  };
  const assigned = (catalogRows ?? []).filter((r) => r.isAssigned === true);
  const catalogMatches = assigned.map(inReport).filter((m) => m.length);
  const profileMatches = (profileRows ?? []).map(inReport).filter((m) => m.length);
  if (catalogRows) print(`assigned Settings Catalog policies found in the report: ${catalogMatches.length} of ${assigned.length}`);
  if (profileRows) print(`device configuration profiles found in the report: ${profileMatches.length} of ${profileRows.length} (includes unassigned; a pass needs ${MIN_PERCENT}%)`);

  if (!catalogRows) return finish('inconclusive', 'The report works, but Settings Catalog coverage could not be checked.');
  if (!assigned.length) {
    return finish('inconclusive', !catalogRows.length && hasNext(catalog) ? FIRST_PAGE_EMPTY : 'The report works, but this sample has no assigned Settings Catalog policy.');
  }
  if (catalogMatches.length < assigned.length) {
    const unreadable = assigned.some((r) => !isText(r.id)) || rows.some((r) => !isText(valueOf(r, 'PolicyId')));
    return more !== 'no' || unreadable
      ? finish('inconclusive', 'Some assigned Settings Catalog policies were not found, but the report sample is incomplete or has unreadable policy IDs.')
      : finish('fail', 'The report does not cover every assigned Settings Catalog policy.');
  }
  // Only the matched policies count. Values on other rows prove nothing about them.
  print('matched Settings Catalog policies:');
  const catalogUsable = printUsable(catalogMatches.flat(), needed, 100);
  if (!catalogUsable) return finish('inconclusive', 'Every assigned Settings Catalog policy is in the report, but not each has readable error and conflict counts.');
  if (!profileRows) return finish('inconclusive', 'Settings Catalog is covered, but device configuration profiles could not be read, so their coverage is unproven.');
  if (!profileMatches.length) {
    return finish('inconclusive', !profileRows.length && hasNext(profiles) ? FIRST_PAGE_EMPTY
      : 'Settings Catalog is covered, but no device configuration profile was found in the report, so their coverage is unproven.');
  }
  if (profileMatches.length * 100 < profileRows.length * MIN_PERCENT) {
    return finish('inconclusive', 'Settings Catalog is covered, but too few device configuration profiles were found in the report. The missing ones may be unassigned, which is normal, or not covered; the probe cannot tell which.');
  }
  print('matched device configuration profiles:');
  if (!printUsable(profileMatches.flat(), needed, 100)) {
    return finish('inconclusive', 'Settings Catalog is covered, but not each matched device configuration profile has readable error and conflict counts.');
  }
  if (canWrite) return finish('inconclusive', 'Coverage is good, but an Intune write permission is held. Remove it and run again to prove that read access is enough.');
  return finish('pass', `Every assigned Settings Catalog policy and at least ${MIN_PERCENT}% of device configuration profiles in the sample are in the report with error and conflict counts.`);
}

// ---------------------------------------------------------------- 4. Direct Routing

async function directRouting(tid: string): Promise<Outcome> {
  const narrow = 'CallRecord-PstnCalls.Read.All';
  const broad = 'CallRecords.Read.All';
  const access = await authorize(tid, [narrow, broad]);
  if (!access) return 'fail';
  const both = access.roles.includes(narrow) && access.roles.includes(broad);
  const onlyNarrow = access.roles.includes(narrow) && !both;
  // Ends every verdict on a log that could be read.
  const readWith = `Read with ${onlyNarrow ? `${narrow} alone` : both ? 'both permissions held' : `${broad} alone`}.`;
  if (both) print(`warning: both are held, so this run cannot show that ${narrow} is enough`);

  let more = false;
  for (const days of [1, 7]) {
    const now = Date.now();
    const range = `fromDateTime=${isoSeconds(now - days * DAY)},toDateTime=${isoSeconds(now)}`;
    const reply = await call(access.token, `/v1.0/communications/callRecords/getDirectRoutingCalls(${range})`);
    const rows = rowsOf(reply);
    printCall(`last ${days} day(s)`, reply, rows);
    if (!rows) {
      const denied = reply.status === 401 || reply.status === 403;
      return finish('fail', onlyNarrow && denied && reply.hint === undefined
        ? `ACCESS DENIED with ${narrow} only. This supports Microsoft's API page, which lists ${broad}. If consent is new, run again later before concluding.`
        : explain(reply));
    }
    more ||= hasNext(reply);
    if (!rows.length) continue;
    printFields('Direct Routing', rows, FIELDS.directRouting);
    printAges(rows, 'inviteDateTime', hasNext(reply));
    return printUsable(rows, {
      finalSipCode: (v) => isCount(v) && Number(v) < 700,
      trunkFullyQualifiedDomainName: isText,
      callType: isText,
      successfulCall: (v) => typeof v === 'boolean',
      inviteDateTime: dateWithin((days + 1) * DAY),
    }) ? finish('pass', `The log has the values the KPI needs. ${readWith}`)
      : finish('inconclusive', `${TOO_FEW} ${readWith}`);
  }
  return finish('inconclusive', more ? `${FIRST_PAGE_EMPTY} ${readWith}`
    : `EMPTY. Access works, but there were no calls in 7 days. The tenant may not use Direct Routing. ${readWith}`);
}

// ---------------------------------------------------------------- 5. Audio quality

const listOf = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(isRow) : []);

async function audioQuality(tid: string): Promise<Outcome> {
  const access = await authorize(tid, ['CallRecords.Read.All']);
  if (!access) return 'fail';
  const now = Date.now();
  // Records can take 150 minutes to appear, so the newest calls are left out.
  const filter = `startDateTime ge ${isoSeconds(now - 27 * HOUR)} and startDateTime lt ${isoSeconds(now - 3 * HOUR)}`;
  // $select leaves out the organizer and participants.
  const list = await call(access.token,
    `/v1.0/communications/callRecords?$select=id,modalities,startDateTime,endDateTime,lastModifiedDateTime&$filter=${encodeURIComponent(filter)}`,
    { prefer: 'odata.maxpagesize=10' });
  const records = rowsOf(list);
  printCall('call records, 24 h', list, records);
  if (!records) return finish('fail', explain(list));
  if (!records.length) return finish('inconclusive', hasNext(list) ? FIRST_PAGE_EMPTY : 'EMPTY. Access works, but there were no calls in the window.');
  printFields('call record', records, FIELDS.callRecord);
  printAges(records, 'endDateTime', hasNext(list));
  const delays = records.flatMap((r) => {
    const [end] = times([r], 'endDateTime');
    const [changed] = times([r], 'lastModifiedDateTime');
    return end !== undefined && changed !== undefined ? [changed - end] : [];
  });
  if (delays.length) print(`last update after call end: ${duration(Math.min(...delays))} to ${duration(Math.max(...delays))}`);

  const audio = records.filter((r) => Array.isArray(r.modalities) && r.modalities.includes('audio'))
    .flatMap((r) => (typeof r.id === 'string' && z.string().uuid().safeParse(r.id).success ? [r.id] : [])).slice(0, 3);
  const streams: Row[] = [];
  let notFound = 0;
  let emptyPage = false;
  for (const [i, id] of audio.entries()) {
    const reply = await call(access.token, `/v1.0/communications/callRecords/${id}/sessions?$expand=segments`, { prefer: 'odata.maxpagesize=10' });
    const sessions = rowsOf(reply);
    printCall(`sessions of sample call ${i + 1}`, reply, sessions);
    if (reply.status === 404) {
      print('  NOT FOUND for this one call. The list was readable, so the service works; this record may be unavailable.');
      notFound++;
      continue;
    }
    if (!sessions) return finish('fail', explain(reply));
    emptyPage ||= sessions.length === 0 && hasNext(reply);
    for (const segment of sessions.flatMap((s) => listOf(s.segments))) {
      for (const media of listOf(segment.media)) {
        // Video and screen sharing are left out. The label is compared, never printed.
        if (typeof media.label === 'string' && /audio/i.test(media.label)) streams.push(...listOf(media.streams));
      }
    }
  }
  print(`audio streams: ${streams.length} in ${audio.length - notFound} readable sample call(s)`);
  if (!streams.length) {
    return finish('inconclusive', emptyPage ? FIRST_PAGE_EMPTY
      : notFound > 0 && notFound === audio.length ? 'Call records are readable, but the sessions of every sampled call were not found. Run again later.'
        : 'Call records are readable, but the sample has no audio streams.');
  }
  printFields('stream', streams, FIELDS.stream);
  return printUsable(streams, { averageJitter: isJitter }, MIN_STREAM_PERCENT) ? finish('pass', 'Audio streams are readable with average jitter.')
    : finish('inconclusive', 'Streams are readable, but too few report a usable averageJitter. Microsoft says that stream values can be missing.');
}

// ---------------------------------------------------------------- Command line

const PROBES = new Map<string, { title: string; run: Probe }>([
  ['--mail-delivery', { title: 'mail delivery', run: mailDelivery }],
  ['--quarantine-requests', { title: 'quarantine release requests', run: quarantineRequests }],
  ['--policy-deployment', { title: 'policy deployment', run: policyDeployment }],
  ['--direct-routing', { title: 'Direct Routing', run: directRouting }],
  // Needs the acknowledgement as well. There is no option that runs all probes.
  [`--audio-quality ${AUDIO_ACKNOWLEDGEMENT}`, { title: 'audio quality', run: audioQuality }],
]);
export const SOURCE_PROBE_USAGE = [...PROBES.keys()];

/** The probe for these exact flags, or undefined when they are not exactly one known command. */
export function sourceProbeFor(flags: string[]): Probe | undefined {
  const probe = PROBES.get(flags.join(' '));
  if (!probe || flags.some((f) => f.includes(' '))) return undefined;
  return async (tid) => {
    if (!z.string().uuid().safeParse(tid).success) throw new Error('Invalid tenant ID');
    console.log(`\n${probe.title}`);
    try {
      return await probe.run(tid.toLowerCase());
    } catch {
      // The error could quote response data, so nothing from it is printed.
      return finish('fail', 'UNEXPECTED ERROR in the probe. Nothing was proven. Report this line.');
    }
  };
}
