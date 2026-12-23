import { z } from 'zod';
import type { Graph } from '../graph';
import type { PostureCheck } from './types';

export const mailboxDirectory = '/users?$select=id,accountEnabled,mail,userType&$top=999';
const directoryUser = z.object({
  id: z.string().uuid(), accountEnabled: z.boolean(), mail: z.string().nullable(), userType: z.string().nullable(),
});
const purpose = z.object({ value: z.enum(['shared', 'user', 'linked', 'equipment', 'room', 'others']) });
const recipient = z.object({ emailAddress: z.object({ address: z.string().email() }) });
const rules = z.array(z.object({
  isEnabled: z.boolean(),
  actions: z.object({
    forwardTo: z.array(recipient).nullish(), redirectTo: z.array(recipient).nullish(),
    forwardAsAttachmentTo: z.array(recipient).nullish(),
  }),
}));
const domain = z.object({ id: z.string().trim().min(1), isVerified: z.boolean() });

// Bound the number of per-user reads. Large directories rotate through stable ID
// ranges; each snapshot describes its own slice, never the whole tenant.
async function mailboxes(g: Graph, now: number, signIn: boolean) {
  const eligible = z.array(directoryUser).parse(await g.list(mailboxDirectory))
    .filter(u => u.mail && u.userType === 'Member' && (!signIn || u.accountEnabled))
    .map(u => u.id).sort();
  if (new Set(eligible).size !== eligible.length) throw new Error('Incomplete Graph directory');
  const limit = 200;
  const parts = Math.ceil(eligible.length / limit);
  const start = parts ? (Math.floor(now / 3600_000) % parts) * limit : 0;
  const ids = eligible.slice(start, start + limit);
  const paths = ids.map(id => `/users/${id}/${signIn ? 'mailboxSettings/userPurpose' : 'mailFolders/inbox/messageRules'}`);
  const responses = paths.length ? await g.batch<unknown>(paths) : [];
  if (paths.length && paths.every((_, i) => [401, 403].includes(responses[i]?.status))) throw new Error('Graph 403');
  return { ids, paths, responses, total: eligible.length };
}

const mailboxPermissions = ['User.Read.All', 'MailboxSettings.Read'];
export const sharedSignIn: PostureCheck = {
  id: 'sharedSignIn', service: 'exchange', title: 'Shared mailboxes with sign-in enabled',
  refs: ['CIS.M365.1.2.2'], permissions: mailboxPermissions,
  async run(g, now) {
    const { ids, responses, total } = await mailboxes(g, now, true);
    let measured = 0;
    const shared: string[][] = [];
    for (const [index, id] of ids.entries()) {
      const response = responses[index];
      if (response?.status !== 200) continue;
      const parsed = purpose.safeParse(response.body);
      if (!parsed.success) continue;
      measured++;
      if (parsed.data.value === 'shared') shared.push([id]);
    }
    return {
      status: shared.length ? 'cr' : measured && measured === total ? 'ok' : 'in',
      detail: measured ? `${shared.length} shared mailboxes have an enabled directory account in the checked set.`
        : 'No mailbox purposes could be confirmed.',
      coverage: `${measured} of ${total} enabled mail-addressed members checked · ${ids.length - measured} unreadable · ${total - ids.length} outside this hourly slice`,
      action: 'Verify mailbox purpose and sign-in dependencies in Entra before blocking direct sign-in. Check mailbox scope for unreadable accounts.',
      table: shared.length ? { title: 'Enabled shared mailbox accounts (up to 8)', columns: ['Entra object ID'], rows: shared.slice(0, 8) } : undefined,
    };
  },
};

const firstPage = z.object({ value: z.array(z.unknown()), '@odata.nextLink': z.string().nullable().optional() });
export const inboxForwarding: PostureCheck = {
  id: 'inboxForwarding', service: 'exchange', title: 'Inbox rules forwarding outside verified domains',
  refs: ['CIS.M365.6.2.1'], permissions: [...mailboxPermissions, 'Domain.Read.All'],
  async run(g, now) {
    const verified = new Set(z.array(domain).parse(await g.list('/domains?$select=id,isVerified'))
      .filter(d => d.isVerified).map(d => d.id.toLowerCase()));
    if (!verified.size) throw new Error('Incomplete Graph domains');
    const { ids, paths, responses, total } = await mailboxes(g, now, false);
    let measured = 0;
    const flagged: string[][] = [];
    for (const [index, id] of ids.entries()) {
      const response = responses[index];
      if (response?.status !== 200) continue;
      const page = firstPage.safeParse(response.body);
      if (!page.success) continue;
      // Restart paginated reads from the trusted path, using Graph's checked pager.
      const parsed = rules.safeParse(page.data['@odata.nextLink'] === undefined ? page.data.value : await g.list(paths[index]));
      if (!parsed.success) continue;
      const count = parsed.data.filter(({ isEnabled, actions: a }) =>
        isEnabled && [...(a.forwardTo ?? []), ...(a.redirectTo ?? []), ...(a.forwardAsAttachmentTo ?? [])]
          .some(r => !verified.has(r.emailAddress.address.split('@')[1].toLowerCase()))).length;
      measured++;
      if (count) flagged.push([id, String(count)]);
    }
    return {
      status: flagged.length ? 'wn' : measured && measured === total ? 'ok' : 'in',
      detail: measured ? `${flagged.length} checked mailboxes have enabled inbox rules targeting domains not verified in Entra.`
        : 'No inbox rule lists could be confirmed.',
      coverage: `${measured} of ${total} mail-addressed members checked · ${ids.length - measured} unreadable · ${total - ids.length} outside this hourly slice`,
      action: 'Review destinations and approved exceptions in Exchange. Entra domains are not Exchange accepted domains. This does not assess transport rules or outbound policy.',
      table: flagged.length ? { title: 'Forwarding inboxes (up to 8)', columns: ['Entra object ID', 'Rules'], rows: flagged.slice(0, 8) } : undefined,
    };
  },
};

const email = z.object({
  id: z.string().min(1), loggedDateTime: z.string().datetime({ offset: true }),
  overrideSources: z.array(z.string()).nullable(), forwardingDetail: z.string().nullable(),
  spamConfidenceLevel: z.string().nullable(), exchangeTransportRules: z.array(z.object({})).nullable(),
});
export const mailOverrides: PostureCheck = {
  id: 'mailOverrides', service: 'exchange', title: 'Observed message overrides and forwarding',
  refs: ['MT.1043', 'CIS.M365.6.2.1'], permissions: ['SecurityAnalyzedMessage.Read.All'],
  async run(g, now) {
    const end = Math.floor(now / 3600_000) * 3600_000;
    const start = end - 3600_000;
    const range = `startTime=${new Date(start).toISOString()}&endTime=${new Date(end).toISOString()}`;
    const data = await g.list<unknown>(`/security/collaboration/analyzedEmails?${range}&$top=100`);
    const seen = new Set<string>();
    let overrides = 0, forwards = 0, bypass = 0, withRule = 0;
    for (const raw of data) {
      const item = email.parse(raw);
      const time = Date.parse(item.loggedDateTime);
      if (time === end || seen.has(item.id)) continue;
      if (time < start || time > end) throw new Error('Incomplete Graph time window');
      seen.add(item.id);
      if (item.overrideSources?.length) overrides++;
      if (item.forwardingDetail?.trim()) forwards++;
      if (item.spamConfidenceLevel === '-1') {
        bypass++;
        if (item.exchangeTransportRules?.length) withRule++;
      }
    }
    return {
      status: bypass || forwards ? 'wn' : 'in',
      detail: seen.size ? `${overrides} records mention overrides, ${forwards} include forwarding details and ${bypass} show SCL −1 (${withRule} also mention a transport rule).`
        : 'No analyzed messages were returned in this window.',
      coverage: `${seen.size} unique Defender records in the hour ending ${new Date(end).toISOString()}`,
      action: 'Review affected messages in Defender. These observations do not establish rule causality, destination, or policy configuration.',
    };
  },
};
