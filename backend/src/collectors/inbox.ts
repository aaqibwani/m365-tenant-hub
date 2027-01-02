import { KPI_ACTIONS, type Kpi } from '@hub/shared';
import { z } from 'zod';
import type { StoredList } from '../details';
import { opens } from '../details/core';
import { inboxList, INBOX_MAX } from '../details/security';
import type { Graph } from '../graph';
import { attempt, kpi, unread } from './kit';

const LABEL = 'Potential malicious inbox exposure';
const LICENSE = 'Needs ThreatHunting.Read.All and Defender for Office 365 Plan 2';

// Fixed text without parameters. Both queries share the same rule, so the count and the list match.
const MAIL = `EmailEvents
| where Timestamp >= ago(24h)
| where EmailDirection =~ "Inbound"
| summarize arg_max(Timestamp, *) by NetworkMessageId, RecipientEmailAddress
| extend loc = iff(isnotempty(LatestDeliveryLocation), LatestDeliveryLocation, DeliveryLocation)
| extend phishConf = tostring(parse_json(ConfidenceLevel).Phish)
| extend exposed = loc startswith "Inbox"
    and (ThreatTypes has "Malware" or (ThreatTypes has "Phish" and phishConf =~ "High"))
    and not(OrgLevelPolicy has "Phishing simulation")`;
export const INBOX_COUNT_QUERY = `${MAIL}
| summarize Inbound = count(), Exposed = countif(exposed)`;
export const INBOX_LIST_QUERY = `${MAIL}
| where exposed
| project Timestamp, NetworkMessageId, SenderFromAddress, RecipientEmailAddress, Subject, ThreatTypes, Location = loc
| order by Timestamp desc
| take ${INBOX_MAX}`;

const count = z.coerce.number().int().safe().nonnegative();
const counts = z.array(z.object({ Inbound: count, Exposed: count })).length(1);

export async function inboxExposure(g: Graph): Promise<{ card: Kpi; list?: StoredList }> {
  const read = await attempt(async () => counts.parse(await g.hunt<unknown>(INBOX_COUNT_QUERY))[0]);
  // Without the license, the table can be missing, which Graph reports as a bad request.
  if (read.failed === 'incomplete') return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', `The Defender query failed. ${LICENSE}. Refresh the service to try again.`) };
  if (read.failed) return { card: unread(LABEL, read.failed, LICENSE) };
  const { Inbound, Exposed } = read.data;
  // An unlicensed tenant can return an empty table, which is not the same as no exposure.
  if (!Inbound) return { card: kpi(LABEL, 'n/a', 'in', 'No data', `No inbound mail was recorded in the last 24 hours, so nothing can be confirmed. ${LICENSE}.`) };
  const hint = `Of ${Inbound.toLocaleString('en-US')} inbound deliveries in the last 24 hours: malware or high-confidence phishing last seen in the Inbox. Phishing simulations are left out.`;
  const rows = Exposed ? await attempt(() => g.hunt<unknown>(INBOX_LIST_QUERY)) : { data: [] };
  const list = rows.data && (() => {
    try {
      return inboxList(rows.data, Exposed);
    } catch {
      return null;
    }
  })();
  // The two queries run a moment apart. The list is the newer answer unless it is capped.
  const total = list ? list.totals.all : Exposed;
  const card = kpi(LABEL, total, total ? 'wn' : 'ok', total ? 'Investigate' : 'Healthy', hint);
  const shown = total ? { ...card, action: KPI_ACTIONS.inbox } : card;
  return list ? { card: opens(shown, 'emails-inbox-threats'), list } : { card: { ...shown, hint: `${hint} The list of messages could not be read.` } };
}
