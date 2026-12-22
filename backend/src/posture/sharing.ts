import { z } from 'zod';
import type { PostureCheck } from './types';

const settings = z.object({
  sharingCapability: z.enum(['disabled', 'existingExternalUserSharingOnly', 'externalUserSharingOnly', 'externalUserAndGuestSharing']),
  isLegacyAuthProtocolsEnabled: z.boolean(),
  isResharingByExternalUsersEnabled: z.boolean(),
  sharingDomainRestrictionMode: z.enum(['none', 'allowList', 'blockList']),
  sharingAllowedDomainList: z.array(z.string().trim().min(1)).nullish(),
});

export const sharing: PostureCheck = {
  id: 'sharingControls', service: 'sharepoint', title: 'SharePoint external sharing controls',
  refs: ['CIS.M365.7.2.1', 'CIS.M365.7.2.3', 'CIS.M365.7.2.5', 'CIS.M365.7.2.6', 'CISA.MS.SHAREPOINT.1.1'],
  permissions: ['SharePointTenantSettings.Read.All'],
  async run(g) {
    const s = settings.parse(await g.get('/admin/sharepoint/settings'));
    const issues: string[] = [];
    if (s.isLegacyAuthProtocolsEnabled) issues.push('Legacy protocols are enabled');
    if (s.sharingCapability !== 'disabled') {
      if (s.sharingCapability === 'externalUserAndGuestSharing') issues.push('Anyone links are permitted');
      if (s.sharingCapability === 'externalUserSharingOnly') issues.push('Users can invite new guests');
      if (s.isResharingByExternalUsersEnabled) issues.push('Guests can share items they do not own');
      if (s.sharingDomainRestrictionMode !== 'allowList') {
        issues.push(s.sharingDomainRestrictionMode === 'blockList' ? 'Only blocked domains are excluded' : 'No restrictions on partner domains');
      } else if (!s.sharingAllowedDomainList?.length) {
        issues.push('Allow list selected but no approved domains were returned');
      }
    }
    return {
      status: issues.length ? 'wn' : 'ok',
      detail: issues.length ? issues.join('. ') + '.' : 'No broad sharing or legacy authentication settings detected.',
      coverage: 'SharePoint tenant defaults only, not site or OneDrive permissions',
      action: issues.length ? 'Review authentication and sharing defaults against the approved partner policy before restricting access.'
        : 'Check individual site access separately.',
    };
  },
};
