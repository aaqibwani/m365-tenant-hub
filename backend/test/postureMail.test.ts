import { describe, expect, it, vi } from 'vitest';
import type { Graph } from '../src/graph';
import { inboxForwarding, mailOverrides, sharedSignIn } from '../src/posture/mail';
import { sharing } from '../src/posture/sharing';

const now = Date.parse('2026-12-22T12:14:00Z');
const member = {
  id: '11111111-1111-4111-8111-111111111111', mail: 'person@example.org', userType: 'Member', accountEnabled: true,
};
const second = { ...member, id: '22222222-2222-4222-8222-222222222222' };
const mailboxGraph = (responses: unknown[], users = [member, second]) => ({
  list: vi.fn(async (path: string) => path.startsWith('/domains') ? [{ id: 'example.org', isVerified: true }] : users),
  batch: vi.fn(async () => responses),
}) as unknown as Graph;
const ok = (body: unknown) => ({ status: 200, body });

describe('Exchange Graph configuration signals', () => {
  it('matches only confirmed shared mailboxes with an enabled account, without saving mail addresses', async () => {
    const g = mailboxGraph([ok({ value: 'shared' })], [member, { ...second, accountEnabled: false }]);
    const result = await sharedSignIn.run(g, now);
    expect(g.batch).toHaveBeenCalledWith([`/users/${member.id}/mailboxSettings/userPurpose`]);
    expect(result.status).toBe('cr');
    expect(result.table?.rows).toEqual([[member.id]]);
    expect(JSON.stringify(result)).not.toContain(member.mail);
  });

  it('does not convert access denial, incomplete coverage, or unknown purpose to a healthy zero', async () => {
    for (const response of [{ status: 404 }, ok({ value: 'unknownFutureValue' }), undefined]) {
      const result = await sharedSignIn.run(mailboxGraph([ok({ value: 'user' }), response]), now);
      expect(result.status).toBe('in');
      expect(result.coverage).toContain('1 of 2');
    }
    await expect(sharedSignIn.run(mailboxGraph([{ status: 403 }], [member]), now)).rejects.toThrow('Graph 403');
  });

  it('bounds per-account reads and rotates the next slice without implying complete coverage', async () => {
    const users = Array.from({ length: 201 }, (_, i) => ({ ...member, id: `${String(i).padStart(8, '0')}${member.id.slice(8)}` }));
    const g = mailboxGraph(users.map(() => ok({ value: 'user' })), users);
    const first = await sharedSignIn.run(g, 0);
    const next = await sharedSignIn.run(g, 3600_000);
    expect(first.status).toBe('in');
    expect(first.coverage).toContain('200 of 201');
    expect(next.coverage).toContain('1 of 201');
    expect(g.batch).toHaveBeenLastCalledWith([`/users/${users[200].id}/mailboxSettings/userPurpose`]);
  });

  it('counts enabled redirects, forwards and attachments but not internal or disabled rules', async () => {
    const target = [{ emailAddress: { address: 'private@elsewhere.example' } }];
    const value = [
      ...['redirectTo', 'forwardTo', 'forwardAsAttachmentTo'].map(key => ({ isEnabled: true, actions: { [key]: target } })),
      { isEnabled: false, actions: { forwardTo: target } },
      { isEnabled: true, actions: { redirectTo: [{ emailAddress: { address: 'test@EXAMPLE.ORG' } }] } },
    ];
    const result = await inboxForwarding.run(mailboxGraph([ok({ value }), ok({ value: [] })]), now);
    expect(result.status).toBe('wn');
    expect(result.table?.rows).toEqual([[member.id, '3']]);
    expect(JSON.stringify(result)).not.toContain('private@');
  });

  it('restarts paged inbox reads from the trusted path and refuses unresolved addresses', async () => {
    const g = mailboxGraph([ok({ value: [], '@odata.nextLink': 'https://invalid.example' })], [member]);
    vi.mocked(g.list).mockResolvedValueOnce([{ id: 'example.org', isVerified: true }])
      .mockResolvedValueOnce([member]).mockResolvedValueOnce([{ isEnabled: true, actions: { redirectTo: [{}] } }]);
    expect((await inboxForwarding.run(g, now)).status).toBe('in');
    expect(g.list).toHaveBeenLastCalledWith(`/users/${member.id}/mailFolders/inbox/messageRules`);
  });

  it('counts observed metadata once, without storing recipient, rule or message content', async () => {
    const item = { id: 'a', loggedDateTime: '2026-12-22T11:30:00Z', overrideSources: ['policy'], forwardingDetail: member.mail,
      subject: 'sensitive', spamConfidenceLevel: '-1', exchangeTransportRules: [{ name: 'sensitive' }] };
    const g = { list: vi.fn(async () => [item, item]) } as unknown as Graph;
    const result = await mailOverrides.run(g, now);
    expect(result.coverage).toContain('1 unique');
    expect(result.detail).toContain('1 show SCL');
    expect(JSON.stringify(result)).not.toMatch(/sensitive|person@/);
    vi.mocked(g.list).mockResolvedValueOnce([{ ...item, loggedDateTime: '2026-12-20T11:30:00Z' }]);
    await expect(mailOverrides.run(g, now)).rejects.toThrow('time window');
  });
});

describe('SharePoint defaults', () => {
  const read = (fields: Record<string, unknown>) => sharing.run({ get: async () => ({
    sharingCapability: 'disabled', sharingDomainRestrictionMode: 'none',
    isLegacyAuthProtocolsEnabled: false, isResharingByExternalUsersEnabled: true, ...fields,
  }) } as unknown as Graph, now);
  it('does not warn about irrelevant guest controls when external sharing is disabled', async () => {
    expect((await read({})).status).toBe('ok');
    expect((await read({ isLegacyAuthProtocolsEnabled: true })).status).toBe('wn');
  });
  it('distinguishes allow lists, broad sharing, and unknown settings', async () => {
    const scoped = { sharingCapability: 'existingExternalUserSharingOnly', isResharingByExternalUsersEnabled: false,
      sharingDomainRestrictionMode: 'allowList', sharingAllowedDomainList: ['partner.example'] };
    expect((await read(scoped)).status).toBe('ok');
    expect((await read({ ...scoped, sharingAllowedDomainList: [] })).status).toBe('wn');
    const broad = await read({ sharingCapability: 'externalUserAndGuestSharing' });
    expect(broad.detail).toMatch(/Anyone.*Guests.*No restrictions/);
    await expect(read({ sharingCapability: 'unknownFutureValue' })).rejects.toThrow();
  });
});
