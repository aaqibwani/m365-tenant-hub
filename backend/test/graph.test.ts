import { describe, expect, it } from 'vitest';
import { parseReportCsv } from '../src/graph';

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
