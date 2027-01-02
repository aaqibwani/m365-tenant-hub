import { afterEach, describe, expect, it, vi } from 'vitest';
import { graphFor, graphPages, parseReportCsv } from '../src/graph';

const { getToken } = vi.hoisted(() => ({ getToken: vi.fn(async () => ({ token: 'fixture' })) }));
vi.mock('@azure/identity', () => ({
  ClientSecretCredential: class { getToken = getToken; },
  ClientCertificateCredential: class { getToken = getToken; },
}));

describe('Graph-only network boundary', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it('rejects non-Graph and beta requests before authentication', async () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    for (const path of ['https://other.example/v1.0/users', 'https://graph.microsoft.com/beta/users', '/../beta/users']) {
      await expect(graphFor('test').get(path)).rejects.toThrow('Invalid Graph endpoint');
      await expect(graphFor('test').batch([path])).rejects.toThrow('Invalid Graph');
    }
    expect(getToken).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('downloads Graph usage CSV without passing the application credential to the report host', async () => {
    const csv = 'Team Name,Team Id,Team Type,Active Users,Guests,Active Shared Channels\n123,abc,Private,7,3,2';
    const request = vi.fn()
      .mockResolvedValueOnce(Response.redirect('https://reports.office.com/data/download/test', 302))
      .mockResolvedValueOnce(new Response(csv));
    vi.stubGlobal('fetch', request);
    const rows = await graphFor('test').report("/reports/getTeamsTeamActivityDetail(period='D90')");
    expect(rows).toEqual([{ teamName: '123', teamId: 'abc', teamType: 'Private', activeUsers: 7, guests: 3, activeSharedChannels: 2 }]);
    expect(getToken).toHaveBeenCalledWith('https://graph.microsoft.com/.default');
    expect(request.mock.calls[0][0]).toMatch(/^https:\/\/graph\.microsoft\.com\/v1\.0\/reports\//);
    expect(request.mock.calls[0][1].redirect).toBe('manual');
    expect(request.mock.calls[1][1].headers).toBeUndefined();
  });

  it('asks for newer incident states, which Graph otherwise hides', async () => {
    const request = vi.fn(async (..._args: [string, RequestInit]) => Response.json({ value: [] }));
    vi.stubGlobal('fetch', request);
    await graphFor('test').list("/security/incidents?$filter=status ne 'resolved'");
    await graphFor('test').list('/users');
    expect(request.mock.calls.map(([, init]) => (init.headers as Record<string, string>).Prefer)).toEqual(['include-unknown-enum-members', undefined]);
  });

  it.each(['http://reports.office.com/file', 'https://reports.office.com.invalid/file', 'https://localhost/data'])(
    'rejects unexpected download destinations: %s', async url => {
      const request = vi.fn().mockResolvedValueOnce(Response.redirect(url, 302));
      vi.stubGlobal('fetch', request);
      await expect(graphFor('test').report('/reports/sample')).rejects.toThrow('Invalid report redirect');
      expect(request).toHaveBeenCalledTimes(1);
    });
});

describe('Graph report evidence', () => {
  it('preserves report dates, site IDs and both primary thresholds', () => {
    const csv = 'Report Refresh Date,Site Id,Created Date,Issue Warning Quota (Byte),Prohibit Send Quota (Byte)\n2026-11-20,site-a,2022-06-01,100,120';
    expect(parseReportCsv(csv)).toEqual([{ reportRefreshDate: '2026-11-20', siteId: 'site-a', createdDate: '2022-06-01',
      issueWarningQuotaInBytes: 100, prohibitSendQuotaInBytes: 120 }]);
    expect(() => parseReportCsv(`${csv}\n2026-11-21,site-b`)).toThrow();
    expect(() => parseReportCsv(`${csv}\n"unfinished`)).toThrow();
  });

  it('accepts complete paging but never returns partial results on loops, errors or unsafe continuations', async () => {
    const first = '/groups';
    const next = 'https://graph.microsoft.com/v1.0/groups?$skiptoken=abc';
    const page = (link: string) => ({ value: [1], '@odata.nextLink': link });
    expect(await graphPages(first, async p => p === first ? page(next) : { value: [2] })).toEqual([1, 2]);
    expect(
      await graphPages('/sites/getAllSites', async p =>
        p === '/sites/getAllSites'
          ? page('https://graph.microsoft.com/v1.0/sites/oneDrive.getAllSites?$skiptoken=abc')
          : { value: [2] },
      ),
    ).toEqual([1, 2]);
    for (const link of [next, '', next.replace('v1.0', 'beta'), next.replace('groups', 'users'), next.replace('.com', '.com.example.org')]) {
      await expect(graphPages(first, async () => page(link))).rejects.toThrow();
    }
    await expect(graphPages(first, async p => p === first ? page(next) : {})).rejects.toThrow();
    await expect(graphPages(first, async p => p === first ? page(next) : Promise.reject(new Error('Graph 429')))).rejects.toThrow('429');
    let n = 0;
    await expect(graphPages(first, async () => page(`${next}${n++}`))).rejects.toThrow('pagination');
    expect(n).toBe(200);
  });
});

describe('Graph report CSV parser', () => {
  it('maps report headers and parses numbers and booleans', () => {
    const csv = [
      'User Principal Name,Storage Used (Byte),Is Deleted',
      'a@contoso.com,12345,false',
      'b@contoso.com,67890,true',
    ].join('\r\n');

    expect(parseReportCsv(csv)).toEqual([
      { userPrincipalName: 'a@contoso.com', storageUsedInBytes: 12345, isDeleted: false },
      { userPrincipalName: 'b@contoso.com', storageUsedInBytes: 67890, isDeleted: true },
    ]);
  });

  it('handles quoted commas, escaped quotes, BOM and empty input', () => {
    const csv = '\uFEFFSite URL,Owner Principal Name\r\n"https://x.test/a,b","A ""Test"""\r\n';
    expect(parseReportCsv(csv)).toEqual([
      { siteUrl: 'https://x.test/a,b', ownerPrincipalName: 'A "Test"' },
    ]);
    expect(parseReportCsv('')).toEqual([]);
  });
});

  it('maps all fields used by the usage collectors', () => {
    const csv = [
      'User Principal Name,Owner Principal Name,Site URL,Storage Used (Byte),Storage Allocated (Byte),Prohibit Send/Receive Quota (Byte),Last Activity Date,Is Deleted',
      'user@contoso.com,owner@contoso.com,https://contoso.sharepoint.com/sites/test,100,1000,500,2026-12-20,false',
    ].join('\r\n');

    expect(parseReportCsv(csv)).toEqual([
      {
        userPrincipalName: 'user@contoso.com',
        ownerPrincipalName: 'owner@contoso.com',
        siteUrl: 'https://contoso.sharepoint.com/sites/test',
        storageUsedInBytes: 100,
        storageAllocatedInBytes: 1000,
        prohibitSendReceiveQuotaInBytes: 500,
        lastActivityDate: '2026-12-20',
        isDeleted: false,
      },
    ]);
  });
