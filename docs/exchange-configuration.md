# Exchange configuration insights

Use **Exchange Online → Configuration & risk insights** to investigate a mail-flow or protection setting. Search by title, Maester ID, source or permission. Overview includes the findings in its review queue. The Hub does not run Maester, score compliance, change policies or need ticket data.

## Enable one source per tenant

On the **backend** in Render, set `EXCHANGE_CONFIG_SOURCES` to a JSON object. Replace the example IDs, keep only the tenants you want, and paste the JSON without surrounding shell quotes:

```json
{"11111111-1111-4111-8111-111111111111":"worker","22222222-2222-4222-8222-222222222222":"snapshot"}
```

Restart the backend and refresh Exchange Online. `GRAPH_INSIGHTS` controls the existing native Graph checks independently. An omitted tenant or `{}` disables these additional checks. Removing or changing the source hides its previous findings at read time. This does not delete retained service history or disable the older worker KPIs when `EXO_PFX_PATH` is set. The Hub never silently switches sources.

### Worker — preferred for current Exchange settings

- The backend host needs PowerShell 7 (`pwsh` on PATH), `ExchangeOnlineManagement` 3.7.0 or later for the existing message trace, and both scripts in `backend/scripts`. A Node-only Render runtime does not install them. Run the backend with `backend/` as its working directory, as the workspace start command does.
- Use the app registration identified by `CLIENT_ID`. Register its certificate, mount the matching PFX as a secret file, and supply `EXO_PFX_PATH` and `EXO_PFX_PASSWORD` as server-only settings. A Graph client secret is not an Exchange certificate.
- Grant **Office 365 Exchange Online → Application → `Exchange.ManageAsApp`** with tenant admin consent. This is **not** Microsoft Graph. No extra Graph permission is required for these 19 checks. Separately authorize Exchange read access for the service principal: use scoped, read-only role assignments where supported, or review whether Global Reader covers the required cmdlets in that tenant. Do not grant Exchange Administrator solely to eliminate a data gap. See [Microsoft's app-only Exchange guidance](https://learn.microsoft.com/powershell/exchange/app-only-auth-powershell-v2).
- The worker reuses the existing connection, accepted domains and transport rules. It uses `Get-Recipient` for up to 100 distinct unresolved references per collection. Other cmdlets are listed below. Verify their availability in the app session and the tenant's Defender for Office 365 licensing; partial access is possible.

### Snapshot — optional preview for existing jobs

This is a consumer, **not** a scheduler. Use it only if your tenant already produces Microsoft 365 tenant configuration management snapshots. An administrator manages the TCM service principal, workload roles and job schedule outside the Hub. Do not grant the Hub `ConfigurationMonitoring.ReadWrite.All`. No Exchange PowerShell session or PFX is required for this source.

1. Grant **Microsoft Graph → Application → `ConfigurationMonitoring.Read.All`** with admin consent. This permission can read tenant configuration beyond Exchange. Review that scope before opting in.
2. Have the external scheduler use the exact job display name `M365 Tenant Hub - Exchange`, with a refresh interval shorter than 24 hours. Request [supported Exchange resources](https://learn.microsoft.com/graph/utcm-exchange-resources) by prefixing the lowercased cmdlet noun below with `microsoft.exchange.`. For the four example references request `microsoft.exchange.transportrule`, `microsoft.exchange.accepteddomain`, `microsoft.exchange.hostedoutboundspamfilterpolicy` and `microsoft.exchange.hostedconnectionfilterpolicy`.
3. The Hub reads [snapshot jobs](https://learn.microsoft.com/graph/api/configurationmanagement-list-configurationsnapshotjobs?view=graph-rest-1.0) with `GET /v1.0/admin/configurationManagement/configurationSnapshotJobs`. It selects the newest matching job for the authenticated tenant, requires `succeeded` and valid creation/completion times, and uses the creation time as the conservative observation time. A running, failed or partial job does not fall back to an older success.
4. The job must reference `https://graph.microsoft.com/v1.0/admin/configurationManagement/configurationSnapshots/{uuid}` or `configurationSnapshots('{uuid}')` on the same Graph path. Only the validated UUID is reused to construct an individual [snapshot GET](https://learn.microsoft.com/powershell/module/microsoft.graph.configurationmanagement/get-mgadminconfigurationmanagementconfigurationsnapshot?view=graph-powershell-1.0). The ID must match the returned baseline, with an inline `resources` array containing `resourceType` and `properties`. External URLs, beta, redirects and incomplete content are rejected.

**Validate this integration in a pilot tenant.** Job read access does not establish access to the content. Microsoft does not document application support for [listing the snapshots collection](https://learn.microsoft.com/graph/api/configurationmanagement-list-configurationsnapshots?view=graph-rest-1.0); the Hub does not call it. Some jobs expose only a beta location. If the individual v1.0 read is unavailable, the Hub reports a data gap. Use the worker instead. Snapshot resources can omit `IsDefault`, `RejectDirectSend`, external tagging or rule properties. The Hub never infers a default policy from its name.

## What to investigate

Each item below names the searchable check ID and the Exchange read cmdlet. These are related configuration signals, not equivalent pass/fail tests.

- `spamBypass` — `Get-TransportRule`: all SCL −1 rules (MT.1043), with the nonblank `SenderDomainIs` subset (CIS.M365.6.2.2). Enforced rules are critical; disabled and audit rules remain visible for review.
- `forwardingPolicy` — `Get-TransportRule`, `Get-AcceptedDomain`, `Get-Recipient`, `Get-HostedOutboundSpamFilterPolicy`: compare enforced redirects with exact accepted domains, ignoring case and trailing dots. Copy/Bcc actions are not redirects. Check every outbound policy for explicit `Off` and confirm a default policy (CIS.M365.6.2.1). `Automatic` merits review but does not establish mail left the tenant. Unresolved targets and missing evidence prevent a clean result.
- `connectionIPs`, `connectionSafeList` — `Get-HostedConnectionFilterPolicy`: IP allow-list counts and the separate Microsoft safe-list switch across all returned policies (CISA.MS.SECURITYSUITE.8.1 and 8.2).
- `remoteForwarding` — `Get-RemoteDomain`: domains allowing automatic forwarding. Check outbound restrictions too.
- `outboundLimits` — `Get-HostedOutboundSpamFilterPolicy`: review limits of zero (service defaults) or above 500 external/hour, 1,000 internal/hour or 1,000/day, actions other than `BlockUser`, missing notifications or no recipients. These are review thresholds, not Microsoft service limits.
- `trustedSenders`, `spamPurge` — `Get-HostedContentFilterPolicy`: sender/domain exceptions, spam and phishing Zero-hour Auto Purge and high-confidence phishing quarantine.
- `malwareProtection`, `impersonation` — `Get-MalwareFilterPolicy`, `Get-AntiPhishPolicy`: attachment filtering, malware purge, spoof and mailbox intelligence and organization-domain protection.
- `safeLinks`, `safeAttachments`, `collaborationAttachments` — `Get-SafeLinksPolicy`, `Get-SafeAttachmentPolicy`, `Get-AtpPolicyForO365`: workload coverage switches, click-through and tracking, Block/Dynamic Delivery and collaboration protection.
- `smtpAuth`, `externalSender` — `Get-TransportConfig`, `Get-ExternalInOutlook`: organization SMTP AUTH default and native Outlook external labels.
- `directSend`, `mailboxAudit`, `mailTips`, `modernAuth` — `Get-OrganizationConfig`: Direct Send rejection, mailbox auditing, MailTips and Outlook modern authentication.

## Verify the rollout

Compare a named policy, an enforced rule and a disabled rule against the Exchange and Defender portals before expanding access. Check the source, timestamp and coverage on the service page. Missing fields, empty policy inventories and denied reads are not healthy zeroes. Known issues can still appear with incomplete coverage. An empty, successful live rule inventory is valid; an empty snapshot rule section is inconclusive. Check priority, assignments, presets, overrides and exceptions separately before acting.

The new findings retain counts and bounded samples (up to eight rows) of policy/rule names, domains and reasons, not raw snapshots, IP entries or redirect addresses. Existing mailbox-forwarding tables are separate. Service history follows `RETENTION_DAYS`. Results lose their actionable status and sample tables after two collection intervals, or when the source snapshot exceeds 24 hours, whichever comes first.
