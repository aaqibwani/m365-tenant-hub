import type { PostureFinding, Status } from '@hub/shared';
import { restrictedBy, ruleTiming, type InboundConnector, type RemoteDomain, type Results, type SourceResult, type TransportRule } from './config';

const PERMISSIONS = ['Exchange.ManageAsApp', 'View-Only Configuration (Exchange role)'];
const TABLE_ROWS = 50;

type Meta = Pick<PostureFinding, 'id' | 'title' | 'refs'> & { noun: string; action: string };
/** `unknown`: a setting that decides the result could not be read. */
type Verdict = { level: 'cr' | 'wn' | 'unknown'; reason: string } | undefined;

const LEVEL = { cr: 'Critical', wn: 'Warning', unknown: 'Not assessed' };
const ORDER = { cr: 0, wn: 1, unknown: 2 };
const name = (v: string | null | undefined) => v ?? 'Unnamed';
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

const base = ({ id, title, refs }: Meta) => ({ id, title, refs, permissions: PERMISSIONS });

function unavailable(meta: Meta, status: 'denied' | 'failed'): PostureFinding {
  return {
    ...base(meta), status: 'in', state: 'unavailable', coverage: 'Not measured',
    detail: status === 'denied' ? 'Exchange denied access to this source.' : 'Exchange did not return a usable result.',
    action: status === 'denied'
      ? 'Check that the app is in a role group with View-Only Configuration. A new role can take time to apply.'
      : 'Refresh Exchange. If it keeps failing, check the API log for the status.',
  };
}

const possiblyMore = 'Exchange returned a warning, or a full page without a link to more, so items can be missing.';

/** A problem is reported even if other items are unread. Healthy needs every item, and every item read. */
function judge<T extends { Name?: string | null }>(
  meta: Meta, result: Extract<SourceResult<T>, { status: 'available' }>, scope: string, assess: (row: T) => Verdict,
): PostureFinding {
  const found = result.rows
    .flatMap((row) => {
      const verdict = assess(row);
      return verdict ? [{ ...verdict, name: name(row.Name) }] : [];
    })
    .sort((a, b) => ORDER[a.level] - ORDER[b.level]);
  const count = (level: keyof typeof ORDER) => found.filter((f) => f.level === level).length;
  const [critical, warning, unknown] = [count('cr'), count('wn'), count('unknown')];
  const gaps = unknown > 0 || result.incomplete;
  const status: Status = critical ? 'cr' : warning ? 'wn' : gaps ? 'in' : 'ok';
  const problems = critical + warning;
  return {
    ...base(meta), status, state: status === 'in' ? 'incomplete' : 'ready',
    detail: [
      problems ? `${plural(problems, meta.noun)} to review, ${critical} critical.` : gaps ? 'No problem was found in what could be read.' : 'No problem was found.',
      unknown ? `${plural(unknown, meta.noun)} could not be assessed.` : '',
    ].filter(Boolean).join(' '),
    coverage: [`${plural(result.rows.length, meta.noun)} read. ${scope}`, result.incomplete ? possiblyMore : ''].filter(Boolean).join(' '),
    action: meta.action,
    ...(found.length ? {
      table: {
        title: found.length > TABLE_ROWS ? `First ${TABLE_ROWS} of ${found.length} items` : 'Affected items',
        columns: ['Name', 'Result', 'Reason'],
        rows: found.slice(0, TABLE_ROWS).map((f) => [f.name, LEVEL[f.level], f.reason]),
      },
    } : {}),
  };
}

/** A disabled connector or rule handles no mail. If the state is unknown, a problem counts as not assessed. */
function whenActive(active: boolean | undefined, verdict: Verdict): Verdict {
  if (active === false || !verdict) return undefined;
  return active ? verdict : { level: 'unknown', reason: `The state could not be read. If active: ${verdict.reason}` };
}

const NAME_WITHOUT_TLS = "A certificate name is set, but TLS is not required. Microsoft's documentation does not say whether the name still limits this connector. Check it in Exchange.";

function connector(c: InboundConnector): Verdict {
  const { ip, certificate } = restrictedBy(c);
  const restricted = ip || certificate ? true : ip === undefined || certificate === undefined ? undefined : false;
  const internal = c.TreatMessagesAsInternal;
  // No domain at all sets no limit either.
  const allDomains = c.SenderDomains && (!c.SenderDomains.length || c.SenderDomains.includes('*'));
  const onPremises = c.ConnectorType === 'OnPremises';
  const nameWithoutTls = onPremises && !!c.TlsSenderCertificateName && c.RequireTls === false;

  if (internal && restricted === false) {
    return { level: 'cr', reason: 'Mail is treated as internal without an IP address or certificate restriction.' };
  }
  const reasons = [
    internal && `Mail is treated as internal.${restricted === undefined && !nameWithoutTls ? ' The restriction could not be read.' : ''}`,
    allDomains && restricted === false && 'Accepts all sender domains without an IP address or certificate restriction.',
    nameWithoutTls && NAME_WITHOUT_TLS,
    onPremises && certificate === false && 'On-premises connector without a certificate name.',
  ].filter(Boolean);
  if (reasons.length) {
    if (internal === undefined) reasons.push('Whether mail is treated as internal could not be read.');
    return { level: 'wn', reason: reasons.join(' ') };
  }

  const unread = internal === undefined || !c.ConnectorType
    || (allDomains !== false && restricted === undefined) || (allDomains === undefined && restricted === false)
    || (onPremises && certificate === undefined);
  return unread ? { level: 'unknown', reason: 'A setting that this check needs could not be read.' } : undefined;
}

function spamBypass(r: TransportRule, now: number): Verdict {
  if (r.State === 'Disabled' || r.Mode === 'Audit' || r.Mode === 'AuditAndNotify') return undefined;
  const timing = ruleTiming(r, now);
  if (timing === 'expired' || timing === 'pending') return undefined;
  if (r.SetSCL !== undefined && r.SetSCL !== -1) return undefined;
  if (r.SetSCL === undefined) return { level: 'unknown', reason: 'The spam confidence level could not be read.' };
  const verdict: NonNullable<Verdict> = r.Conditions === undefined
    ? { level: 'unknown', reason: 'Skips spam filtering, but the conditions could not be read.' }
    : r.Conditions === 0
      ? { level: 'cr', reason: 'Skips spam filtering and has no conditions.' }
      : { level: 'wn', reason: `Skips spam filtering for mail that matches ${plural(r.Conditions, 'condition')}.` };
  if (timing === 'unknown') verdict.reason += ' Its activation or expiry date could not be read.';
  return whenActive(r.State && r.Mode ? true : undefined, verdict);
}

const inbound: Meta = {
  id: 'exoInboundConnectors', title: 'Inbound connector trust', refs: [], noun: 'connector',
  action: 'Confirm the owner and purpose of each connector. Restrict it to known IP addresses or a certificate, and treat mail as internal only when it is required. Remove connectors that are no longer used.',
};
const rules: Meta = {
  id: 'exoSpamBypass', title: 'Transport rules that skip spam filtering', refs: ['MT.1043', 'CIS.M365.6.2.2'], noun: 'rule',
  action: 'Remove the spam confidence level of -1, or limit the rule to senders that are verified by IP address or authentication result. A sender domain alone can be forged.',
};
const remote: Meta = {
  id: 'exoRemoteForwarding', title: 'Automatic forwarding to remote domains', refs: ['CISA.MS.EXO.1.1'], noun: 'remote domain',
  action: 'Turn off automatic forwarding for remote domains that do not need it, and review the outbound spam policy in Defender.',
};

function forwarding(result: Extract<SourceResult<RemoteDomain>, { status: 'available' }>): PostureFinding {
  const allowed = result.rows.filter((d) => d.AutoForwardEnabled);
  const unknown = result.rows.filter((d) => d.AutoForwardEnabled === undefined).length;
  return {
    ...base(remote), status: 'in', state: unknown || result.incomplete ? 'incomplete' : 'ready',
    detail: [
      `${plural(allowed.length, 'remote domain')} allow${allowed.length === 1 ? 's' : ''} automatic forwarding.`,
      unknown ? `${unknown} could not be assessed.` : '',
      'Exchange allows it by default, and the outbound spam policy can still block it. This check does not read that policy.',
    ].filter(Boolean).join(' '),
    coverage: [`${plural(result.rows.length, 'remote domain')} read.`, result.incomplete ? possiblyMore : ''].filter(Boolean).join(' '),
    action: remote.action,
    ...(allowed.length ? {
      table: {
        title: allowed.length > TABLE_ROWS ? `First ${TABLE_ROWS} of ${allowed.length} remote domains` : 'Remote domains that allow forwarding',
        columns: ['Name', 'Domain'],
        rows: allowed.slice(0, TABLE_ROWS).map((d) => [name(d.Name), d.DomainName ?? 'Unknown']),
      },
    } : {}),
  };
}

/** One finding per source that was tried. Nothing is reported while Exchange access is not configured. */
export function exchangeChecks({ inboundConnectors, transportRules, remoteDomains }: Pick<Results, 'inboundConnectors' | 'transportRules' | 'remoteDomains'>, now: number): PostureFinding[] {
  const findings: PostureFinding[] = [];
  if (inboundConnectors.status === 'available') {
    const disabled = inboundConnectors.rows.filter((c) => c.Enabled === false).length;
    findings.push(judge(inbound, inboundConnectors, `${disabled} disabled and not assessed, because a disabled connector handles no mail.`,
      (c) => whenActive(c.Enabled, connector(c))));
  } else if (inboundConnectors.status !== 'notConfigured') findings.push(unavailable(inbound, inboundConnectors.status));

  if (transportRules.status === 'available') {
    findings.push(judge(rules, transportRules, 'Only rules that are enabled, enforced and within their dates count. Other ways to skip filtering, such as allow lists, are not read.',
      (r) => spamBypass(r, now)));
  } else if (transportRules.status !== 'notConfigured') findings.push(unavailable(rules, transportRules.status));

  if (remoteDomains.status === 'available') findings.push(forwarding(remoteDomains));
  else if (remoteDomains.status !== 'notConfigured') findings.push(unavailable(remote, remoteDomains.status));
  return findings;
}
