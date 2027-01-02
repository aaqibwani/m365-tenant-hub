import { z } from 'zod';
import { DLP_AGE, INCIDENT_AGE } from '../collectors/queue';
import type { PostureCheck } from './types';

const day = 86_400_000;
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const key = z.string().trim().min(1);
const timestamp = z.string().datetime({ offset: true }).transform(Date.parse).pipe(z.number().finite());

function check(valid: boolean): asserts valid {
  if (!valid) throw new Error('Incomplete Graph evidence for Defender');
}

const DLP = 'dataLossPrevention';
const QUEUES = {
  alerts: {
    id: 'defenderAlerts', service: 'defender', title: 'Open Defender alerts: age and assignment', ref: 'ZTA.41121', unassignedAge: 0,
    path: "/security/alerts_v2?$filter=status ne 'resolved'", noun: 'alerts', portal: 'Defender',
    coverage: 'All retained open items across Defender services, without DLP alerts, which have a check under Purview.',
  },
  incidents: {
    id: 'defenderIncidents', service: 'defender', title: 'Open Defender incidents: age and assignment', ref: 'ZTA.41061', unassignedAge: INCIDENT_AGE.critical,
    path: "/security/incidents?$filter=status ne 'resolved' and status ne 'redirected'", noun: 'incidents', portal: 'Defender',
    coverage: 'All retained open items across Defender services.',
  },
  dlp: {
    id: 'dlpAlerts', service: 'purview', title: 'Open DLP alerts: age and assignment', ref: undefined, unassignedAge: DLP_AGE.critical,
    path: `/security/alerts_v2?$filter=serviceSource eq '${DLP}' and status ne 'resolved'`, noun: 'DLP alerts', portal: 'Purview',
    coverage: 'All retained open DLP alerts.',
  },
} as const;

/** `unassignedAge` is when an unassigned high-severity item becomes critical, the same as on its KPI. */
function queue(kind: keyof typeof QUEUES): PostureCheck {
  const { id, service, title, ref, unassignedAge, path, noun, portal, coverage } = QUEUES[kind];
  const alerts = kind !== 'incidents';
  const open = alerts ? ['new', 'inProgress'] : ['active', 'inProgress', 'awaitingAction'];
  const severities = ['high', 'medium', 'low', 'informational'] as const;
  const item = z.object({
    id: key, createdDateTime: timestamp, assignedTo: z.string().trim().nullable(),
    severity: z.enum(severities), status: key, serviceSource: z.string().nullish(),
  });
  return {
    id, service, title,
    refs: ref ? [ref] : [],
    permissions: [alerts ? 'SecurityAlert.Read.All' : 'SecurityIncident.Read.All'],
    async run(g, now) {
      const items = item.array().parse(await g.list(`${path}&$top=100`))
        .filter((entry) => kind !== 'alerts' || entry.serviceSource !== DLP);
      const ids = new Set<string>();
      const rows: string[][] = [];
      let unassigned = 0, aged = 0, critical = false;
      for (const severity of severities) {
        let count = 0, missing = 0, overdue = 0, oldest = 0;
        for (const entry of items) {
          if (entry.severity !== severity) continue;
          const age = now - entry.createdDateTime;
          check(open.includes(entry.status) && age >= 0 && !ids.has(entry.id));
          ids.add(entry.id);
          count++;
          if (!entry.assignedTo) missing++;
          if (age >= day) overdue++;
          if (severity === 'high' && (age >= day || (!entry.assignedTo && age >= unassignedAge))) critical = true;
          oldest = Math.max(oldest, age);
        }
        if (!count) continue;
        rows.push([severity, String(count), String(missing), String(overdue), `${Math.floor(oldest / 3_600_000)}h`]);
        unassigned += missing;
        aged += overdue;
      }
      return {
        status: critical ? 'cr' : unassigned || aged ? 'wn' : items.length ? 'in' : 'ok',
        detail: `Open ${noun}: ${items.length}; ${unassigned} unassigned; ${aged} at least 24h old.`,
        action: `Assign owners in ${portal} and review the oldest high-severity ${noun} first.`,
        coverage: `${coverage} Age is since creation; 24h is a review threshold.`,
        table: rows.length ? {
          title: `Open ${noun} by severity`, columns: ['Severity', 'Open', 'Unassigned', '≥24h', 'Oldest'], rows,
        } : undefined,
      };
    },
  };
}

const points = z.number().finite().nonnegative();
const snapshot = z.object({
  createdDateTime: timestamp, currentScore: points, maxScore: points.positive(),
  controlScores: z.array(z.object({ controlName: key, score: points })).nonempty(),
});
const profile = z.object({
  id: key, maxScore: points.nullable(), deprecated: z.boolean(),
  controlStateUpdates: z.array(z.object({ state: key, updatedDateTime: timestamp })).nullish(),
});
const deferred = new Set(['ignored', 'thirdparty', 'reviewed', 'riskaccepted', 'alternatemitigation']);

const score: PostureCheck = {
  id: 'secureScoreBacklog', service: 'defender', title: 'Secure Score improvement backlog',
  refs: ['MT.1264'], permissions: ['SecurityEvents.Read.All'],
  async run(g, now) {
    // Graph returns newest first. Only profiles provide the per-control maximum.
    const { value: [latest] } = z.object({ value: snapshot.array().length(1) })
      .parse(await g.get('/security/secureScores?$top=1'));
    check(latest.createdDateTime <= now && now - latest.createdDateTime <= 3 * day && latest.currentScore <= latest.maxScore);
    const profiles = profile.array().nonempty().parse(await g.list('/security/secureScoreControlProfiles'));
    const byName = new Map(profiles.map(p => [p.id.toLowerCase(), p]));
    check(byName.size === profiles.length);
    const seen = new Set<string>();
    const backlog: { name: string; earned: number; max: number }[] = [];
    let excluded = 0;
    for (const { controlName, score: earned } of latest.controlScores) {
      const name = controlName.toLowerCase();
      check(!seen.has(name));
      seen.add(name);
      const p = byName.get(name);
      const update = p?.controlStateUpdates?.sort((a, b) => b.updatedDateTime - a.updatedDateTime)[0];
      if (update) check(update.updatedDateTime <= now);
      const state = update?.state.toLowerCase() ?? 'default';
      if (!p || p.deprecated || !p.maxScore || deferred.has(state)) {
        excluded++;
        continue;
      }
      check((state === 'default' || state === 'planned') && earned <= p.maxScore);
      if (earned < p.maxScore) backlog.push({ name: controlName, earned, max: p.maxScore });
    }
    backlog.sort((a, b) => (b.max - b.earned) - (a.max - a.earned));
    const assessed = seen.size - excluded;
    // A tenant-level shortfall with no matching control is not evidence of completion.
    const full = latest.currentScore === latest.maxScore && excluded === 0;
    return {
      status: backlog.length ? 'wn' : full ? 'ok' : 'in',
      detail: `${backlog.length} of ${assessed} assessed controls below full points; ${excluded} excluded. Score: ${latest.currentScore}/${latest.maxScore}.`,
      coverage: `Secure Score on ${date(latest.createdDateTime)}. Only scored controls with active, matched profiles; exceptions excluded.`,
      action: 'Review the largest point gaps and confirm excluded controls in Defender Secure Score.',
      table: backlog.length ? {
        title: 'Largest point gaps', columns: ['Control', 'Earned', 'Maximum'],
        rows: backlog.slice(0, 8).map(({ name, earned, max }) => [
          /^[a-zA-Z][a-zA-Z0-9_.-]{0,99}$/.test(name) ? name : 'Other control', String(earned), String(max),
        ]),
      } : undefined,
    };
  },
};

const simulation: PostureCheck = {
  id: 'attackSimulation', service: 'defender', title: 'Last completed attack simulation',
  refs: ['ZTA.41036'], permissions: ['AttackSimulation.Read.All'],
  async run(g, now) {
    const campaigns = z.array(z.object({
      status: z.enum(['draft', 'running', 'scheduled', 'succeeded', 'failed', 'canceled', 'cancelled', 'excluded']),
      completionDateTime: timestamp.nullish(),
    })).parse(await g.list('/security/attackSimulation/simulations?$select=status,completionDateTime'));
    let last: number | undefined;
    for (const { status, completionDateTime } of campaigns) {
      if (status !== 'succeeded') continue;
      check(typeof completionDateTime === 'number' && completionDateTime <= now);
      last = Math.max(last ?? completionDateTime, completionDateTime);
    }
    const cutoff = new Date(now);
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
    const recent = last !== undefined && last >= cutoff.getTime();
    return {
      status: recent ? 'ok' : 'wn',
      detail: last === undefined ? 'No successful simulation reported.'
        : `Last successful simulation: ${date(last)} (${Math.floor((now - last) / day)} days ago).`,
      coverage: 'Successful Defender simulations in the last 12 months; external training is not measured.',
      action: recent ? 'Review training outcomes and schedule the next exercise.'
        : 'Schedule a baseline exercise in Defender Attack simulation training.',
    };
  },
};

const identity: PostureCheck = {
  id: 'identityHealth', service: 'defender', title: 'Defender for Identity health issues',
  refs: ['MT.1059'], permissions: ['SecurityIdentitiesHealth.Read.All'],
  async run(g) {
    const issues = z.array(z.object({
      id: key, status: z.enum(['open', 'closed', 'suppressed']), severity: z.enum(['low', 'medium', 'high']),
    })).parse(await g.list('/security/identities/healthIssues?$select=id,status,severity'));
    check(new Set(issues.map(issue => issue.id)).size === issues.length);
    const open = issues.filter(issue => issue.status === 'open');
    const high = open.filter(issue => issue.severity === 'high').length;
    const suppressed = issues.filter(issue => issue.status === 'suppressed').length;
    return {
      status: high ? 'cr' : open.length ? 'wn' : suppressed || !issues.length ? 'in' : 'ok',
      detail: `Open issues: ${open.length} (${high} high severity); ${suppressed} suppressed.`,
      coverage: 'Reported Defender for Identity issues only. No issues does not establish sensor coverage.',
      action: 'Resolve open issues in Defender, review suppressions and verify sensor coverage.',
    };
  },
};

// Keep nonmatching traffic as evidence of telemetry, not just days with a positive count.
const volumeQuery = `EmailEvents
| where Timestamp >= startofday(ago(7d)) and Timestamp < startofday(now())
| summarize Records = count(),
    Sent = countif(EmailDirection =~ "Outbound"),
    Missing = countif(EmailDirection !in~ ("Inbound", "Outbound", "Intra-org") or (EmailDirection =~ "Outbound" and isempty(SenderMailFromDomain)))
  by Day = format_datetime(Timestamp, "yyyy-MM-dd"), Domain = iff(SenderMailFromDomain endswith ".onmicrosoft.com", tolower(SenderMailFromDomain), "")
| summarize Events = sum(Records), Outbound = sum(Sent), Unknown = sum(Missing),
    DefaultDomain = max(iff(isnotempty(Domain), Sent, 0)) by Day
| order by Day desc`;
const count = z.number().int().safe().nonnegative();
const outbound: PostureCheck = {
  id: 'defaultDomainOutbound', service: 'exchange', title: 'Outbound mail from .onmicrosoft.com',
  refs: ['MT.1074'], permissions: ['ThreatHunting.Read.All'],
  async run(g, now) {
    const days = z.array(z.object({
      Day: z.string(), Events: count.positive(), Outbound: count, DefaultDomain: count, Unknown: z.literal(0),
    })).length(7).parse(await g.hunt(volumeQuery));
    for (const [i, row] of days.entries()) {
      check(row.Day === date(now - (i + 1) * day) && row.DefaultDomain <= row.Outbound && row.Outbound <= row.Events);
    }
    const over = days.filter(row => row.DefaultDomain >= 100).length;
    const peak = Math.max(...days.map(row => row.DefaultDomain));
    return {
      status: over ? 'wn' : days.some(row => row.Outbound) ? 'ok' : 'in',
      detail: `${over} of 7 days with at least 100 outbound events from one .onmicrosoft.com domain; daily peak ${peak}.`,
      coverage: 'EmailEvents by envelope sender domain, seven closed UTC days. Not the rolling 24-hour Exchange recipient limit.',
      action: 'Use a verified custom domain for routine outbound mail and review sending volume in Exchange.',
      table: {
        title: 'Outbound recipient events', columns: ['UTC day', 'Highest .onmicrosoft.com domain count', 'All outbound'],
        rows: days.map(row => [row.Day, String(row.DefaultDomain), String(row.Outbound)]),
      },
    };
  },
};

export const defender: PostureCheck[] = [queue('alerts'), queue('incidents'), queue('dlp'), score, simulation, identity, outbound];
