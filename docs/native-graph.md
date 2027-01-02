# Configuration & risk insights

These are observations from commercial Microsoft Graph v1.0, plus an optional [Exchange configuration](#exchange-configuration) read, not an execution of Maester. A related test ID explains the intent, not full equivalence. Counts in the Hub can overlap across checks. Do not use them as a compliance score. The Graph checks need no tickets, uploaded results, PowerShell, TCM snapshots, admin REST, beta, delegated permissions, or new packages.

## Rollout on Render

1. Choose individual feature IDs below. For a test tenant, configure only the required Microsoft Graph **application** permissions on the backend app registration and obtain tenant administrator consent. Do not grant the whole list. Consent, licensing, workload RBAC and data availability are independent of feature selection. Adding permissions to a shared registration can broaden the access requested from other tenants.
2. Edit **backend service → Environment → GRAPH_INSIGHTS**. Merge the IDs into the tenant's existing array. Use the actual Entra directory ID and raw JSON, without shell quotes. For example, to preserve `I06` and enable checks that use several existing baseline reads:

   ```json
   {"11111111-1111-4111-8111-111111111111":["I06","sharingControls","appRegistrations","deviceHealth","defenderAlerts","defenderIncidents"]}
   ```

3. Save and restart the backend. Deploy the corresponding frontend. Refresh the relevant services or wait for the scheduled collection. On Overview, open **Configuration & risk insights**, then expand a check on the service page to see the next step, scope, permissions, related tests and any supporting records. Test ID search is available on longer lists.
4. Compare with the same scope and time window in the source portal. Check consent denial, incomplete paging, unknown states, throttling and stale data in staging. No database migration is needed for these new checks. Remove the individual IDs and restart to disable them; `{}` disables **all** Graph opt-ins, including operational ones. Revoke unneeded consent separately.

## Exchange configuration

The **Configuration** and **Security findings** tabs on the Exchange page read accepted domains, inbound and outbound connectors, transport rules, remote domains and organization settings. This is separate from `GRAPH_INSIGHTS` and needs no feature ID. Until it is set up, the tabs show **Not configured** and the Hub makes no Exchange calls.

**The route is undocumented.** The Hub calls `https://outlook.office365.com/adminapi/beta/{tenant}/InvokeCommand`, which the Exchange Online PowerShell module uses. Microsoft does not document or support it for other clients, and it may change or stop without notice. If it does, these tabs show **Collection failed**; Graph data is not affected. The code allows only six `Get-` commands, without parameters.

### Set up

1. In the Hub's app registration, add the **application** permission **APIs my organization uses > Office 365 Exchange Online > `Exchange.ManageAsApp`**. On a multitenant registration, this also adds it to the consent request of other tenants.
2. In each tenant, an administrator approves the updated consent. Users do not need to sign in again.
3. In **Entra ID > Enterprise applications**, open the Hub and copy its **Object ID**. Do not use the object ID under App registrations: it is a different object, and the role will not work.
4. In [Exchange Online PowerShell](https://learn.microsoft.com/powershell/exchange/app-only-auth-powershell-v2?view=exchange-ps#set-up-app-only-authentication), an Exchange administrator registers the app and adds it to a role group that contains only **View-Only Configuration**:

   ```powershell
   New-ServicePrincipal -AppId <client-id> -ObjectId <enterprise-application-object-id> -DisplayName "M365 Tenant Hub"
   New-RoleGroup -Name "M365 Tenant Hub read-only" -Roles "View-Only Configuration"
   Add-RoleGroupMember -Identity "M365 Tenant Hub read-only" -Member <enterprise-application-object-id>
   ```

5. Refresh the Exchange page. A new role can take time to apply; until then the sections show **Access denied**.

`Exchange.ManageAsApp` only lets the app connect. What it can do depends on its Exchange and Entra roles, so do not assign Exchange Administrator, Global Reader or a broader role group.

### Status and limits

| Status | Meaning |
|---|---|
| Not configured | The token does not contain `Exchange.ManageAsApp` |
| Access denied | Exchange refused the read (401 or 403) |
| Available | The read worked. No rows means that none exist, unless the section is marked as possibly incomplete |
| Collection failed | Any other error, an unreadable token, or the two-minute limit for the whole collection |

Each section has its own status. Values that the Hub does not recognise show as **Unknown**. If Exchange adds a warning, or returns a multiple of 1,000 rows without a link to more, the section is marked as possibly incomplete. The warning text is not stored, logged or shown. The first 500 rows are stored and shown, but the checks use every row that was read.

### Checks

| Check | Critical | Warning | Not covered |
|---|---|---|---|
| Inbound connector trust (`exoInboundConnectors`) | Mail is treated as internal without an IP address or certificate restriction | Other connectors that treat mail as internal, all sender domains without a restriction, or an on-premises connector without a certificate name or with one but without required TLS | Whether the addresses and certificates are the right ones |
| Transport rules that skip spam filtering (`exoSpamBypass`) | An enabled and enforced rule sets SCL −1 without conditions | The same with conditions | Allow lists and other ways to skip filtering; whether the conditions are strict enough |
| Automatic forwarding to remote domains (`exoRemoteForwarding`) | Never | Never; it lists the remote domains that allow automatic forwarding | The outbound spam policy, which can still block it |

What counts as a restriction depends on the connector type. For a partner connector it is `RestrictDomainsToIPAddresses`, or `RestrictDomainsToCertificate` with a certificate name. [Microsoft applies these two settings to partner connectors only](https://learn.microsoft.com/powershell/module/exchangepowershell/set-inboundconnector?view=exchange-ps), so for an on-premises connector it is `SenderIPAddresses` or `TlsSenderCertificateName`. For a partner connector, a certificate name counts only when `RequireTls` is on. For an on-premises connector with a name but without required TLS, the restriction is **Unknown**: Microsoft's page says that the name is used when TLS is required, but also that `RequireTls` applies to partner connectors only. If such a connector has no IP addresses either and treats mail as internal, the result is a warning, not critical. Check it in Exchange.

Disabled connectors, disabled rules, rules in test mode, and rules that have expired or are not active yet handle no mail. They do not affect a result, but the Configuration tab still lists them with their state at collection time. A date without a time zone counts only when it has passed, or is still ahead, in every time zone. A rule with an unreadable or impossible date, such as 31 February, is treated as in effect. Any other setting that a check needs and could not be read gives **Incomplete** unless a problem was found, never Healthy.

The results are on the **Security findings** tab of the Exchange page and on **Configuration checks**, where they count like any other check. Configuration checks shows the result only. The affected connectors, rules and domains stay on the Exchange page, which each result links to. If the Exchange configuration cannot be loaded, the other checks on that page are not affected. If it is not configured, the page says that these checks are missing and links to the setup steps.

The checks are configuration issues, so they are not on Insights and not listed on Overview. They do count toward the Exchange status on Overview and on the Exchange page. When Overview has nothing else to list, it points to Configuration checks instead of saying **All clear**. The page does not show Healthy while the configuration is loading, failed, out of date or incomplete. **Not configured** does not change the status.

### Retention and removal

Only the latest result is stored, in `service_config`, separate from snapshots. Every collection replaces it. If collection stops, it is no longer shown after 24 hours (or three collection intervals, if longer) and the scheduler deletes it on its next run. Revoking the tenant in the Hub deletes it at once. It contains domain names, connector addresses and rule names, so treat it and its backups as sensitive.

To remove the access, an Exchange administrator runs:

```powershell
Remove-RoleGroup -Identity "M365 Tenant Hub read-only"
Remove-ServicePrincipal -Identity <enterprise-application-object-id>
```

Then remove `Exchange.ManageAsApp` from the app registration and revoke its consent in each tenant under **Enterprise applications > Permissions**. An access token that was already issued stays valid until it expires.

## Feature and permission matrix

Paths below are relative to `https://graph.microsoft.com/v1.0`. Reads use `GET`, including GETs in JSON batches, except the fixed read-only Defender query described below. Each row lists the permissions for **that feature**, not the original service collector. Select only applicable features. An informational result may indicate unknown or partial evidence; it is not a pass.

Some KPI cards own the warning for a related check, which then stays here as evidence. **Apps approaching credential expiry** does this for `appRegistrations`: it looks at the last valid credential of each app, while the check counts every credential. Thresholds and limits of these cards are in the [insights guide](graph-insights.md#kpis-confirmed-over-time).

The [ownership KPIs](graph-insights.md#ownership-kpis) also store what operators enter. Those records stay in the Hub's database: every Microsoft Graph permission remains read-only.

### Exchange Online and SharePoint Online

| Feature ID | Graph application permissions | Evidence and limits |
|---|---|---|
| `sharingControls` | `SharePointTenantSettings.Read.All` | [SharePoint settings](https://learn.microsoft.com/graph/api/resources/sharepointsettings?view=graph-rest-1.0): legacy auth, new or anonymous guests, guest resharing and missing domain allow list. Not site-level access. |
| `sharedSignIn` | `User.Read.All`, `MailboxSettings.Read` | `/users` and [mailboxSettings/userPurpose](https://learn.microsoft.com/graph/api/user-get-mailboxsettings?view=graph-rest-1.0). Enabled mail-addressed members whose purpose is shared. |
| `inboxForwarding` | `User.Read.All`, `MailboxSettings.Read`, `Domain.Read.All` | `/users`, `/domains` and [inbox messageRules](https://learn.microsoft.com/graph/api/mailfolder-list-messagerules?view=graph-rest-1.0). Enabled forwarding, attachment forwarding or redirect actions to domains not verified in Entra. Not transport rules, accepted domains or proof of delivery. |
| `mailOverrides` | `SecurityAnalyzedMessage.Read.All` | [Analyzed emails](https://learn.microsoft.com/graph/api/security-collaborationroot-list-analyzedemails?view=graph-rest-1.0) from the last closed UTC hour. Counts of overrides, forwarding metadata and SCL −1. Requires licensed Defender email data. No rule causality or policy assertion. |
| `defaultDomainOutbound` | `ThreatHunting.Read.All` | [POST /security/runHuntingQuery](https://learn.microsoft.com/graph/api/security-security-runhuntingquery?view=graph-rest-1.0) with fixed `EmailEvents` aggregate; requires licensed Defender XDR email hunting data. Flags at least 100 outbound events per .onmicrosoft.com envelope domain in a day across seven complete UTC days. Not a sending-limit calculation. |

Scope mailbox access to approved resources. Mailbox checks sort directory object IDs and examine up to 200 candidates per check per hourly slice. Large tenants rotate slices, not cumulative totals. Unreadable mailboxes, non-mail-enabled directory entries and mailboxes outside the sample are not negative findings. A result can disappear when the sample changes. Use the displayed object IDs to verify findings in Exchange and Entra. No recipient list, mailbox rule contents, message subjects or bodies are stored by these checks.

### Entra ID: policies and authentication

| Feature ID | Graph application permissions | Evidence and limits |
|---|---|---|
| `caCoverage` | `Policy.Read.All` | [Conditional Access policies](https://learn.microsoft.com/graph/api/conditionalaccessroot-list-policies?view=graph-rest-1.0): enabled targets, exclusions, MFA grant logic, risk, legacy clients, device code and sessions. Not a simulation of effective access. |
| `namedLocations` | `Policy.Read.All` | `/identity/conditionalAccess/namedLocations` — location and trust inventory. |
| `securityDefaults` | `Policy.Read.All` | `/policies/identitySecurityDefaultsEnforcementPolicy` — compare with CA before changing defaults. |
| `authorizationPolicy` | `Policy.Read.All` | `/policies/authorizationPolicy` — app, tenant and security group creation; guest visibility. |
| `consentWorkflow` | `Policy.Read.All` | `/policies/adminConsentRequestPolicy` — request path, reviewers and notifications. |
| `deviceJoin` | `Policy.Read.DeviceConfiguration` | `/policies/deviceRegistrationPolicy` — join scope and local administrator grants for new devices. |
| `authMethods` | `Policy.Read.AuthenticationMethod` | `/policies/authenticationMethodsPolicy` — FIDO2, SMS and voice switches, not effective assignments. |
| `mfaReadiness` | `AuditLog.Read.All` | `/reports/authenticationMethods/userRegistrationDetails` — capability vs registration including administrators. |
| `signInExposure` | `AuditLog.Read.All` | `/auditLogs/signIns` — successful sign-ins in 24h by legacy client and device management signal; missing claims are unknown. |

Conditional Access, sign-in logs and registration reports require appropriate Entra licensing. `caCoverage` replaces the older heuristic policy KPIs while enabled, including on permission failure. Evaluate report-only policies and emergency account exceptions before any change.

### Entra ID: applications, users and risk

| Feature ID | Graph application permissions | Evidence and limits |
|---|---|---|
| `appRegistrations` | `Application.Read.All` | `/applications` with owners, credential metadata and web settings — missing owners, expired or due within 30 days, active certificates valid over 365 days, secrets and implicit access tokens. |
| `enterpriseApps` | `Application.Read.All` | `/servicePrincipals` with owners — missing owners and optional assignment including first-party applications. |
| `appManagementPolicy` | `Policy.Read.All` | `/policies/defaultAppManagementPolicy` — default credential restrictions only. |
| `staleAccounts` | `User.Read.All`, `AuditLog.Read.All` | `/users` with `signInActivity` — enabled accounts whose last successful sign-in is over 90 days old. Requires P1/P2. No backfill inferred. |
| `guestInvites` | `User.Read.All` | `/users` — pending guest invitations older than 30 days. |
| `riskyUsers` | `IdentityRiskyUser.Read.All` | `/identityProtection/riskyUsers` — unresolved non-deleted users including confirmed compromises. |
| `riskyServicePrincipals` | `IdentityRiskyServicePrincipal.Read.All` | `/identityProtection/riskyServicePrincipals` — unresolved workload identities. |
| `riskDetections` | `IdentityRiskEvent.Read.All` | `/identityProtection/riskDetections` — unresolved user risk events. |
| `servicePrincipalRiskDetections` | `IdentityRiskEvent.Read.All` | `/identityProtection/servicePrincipalRiskDetections` — unresolved workload risk events. |

Identity Protection visibility depends on licensing, including Entra ID P2 or Workload Identities Premium as applicable. A detection is an event, not a distinct identity.

### Entra ID: governance

| Feature ID | Graph application permissions | Evidence and limits |
|---|---|---|
| `globalAdmins` | `RoleManagement.Read.Directory` | `/roleManagement/directory/roleAssignments` — direct tenant-wide principals, not expanded membership. Reviews counts outside 2–4. |
| `standingAdmins` | `RoleAssignmentSchedule.Read.Directory` | `/roleManagement/directory/roleAssignmentScheduleInstances` — assigned vs activated for six admin roles. |
| `pimActivation` | `RoleManagementPolicy.Read.Directory` | `/policies/roleManagementPolicyAssignments` with rules — approval and notification settings for Global and Privileged Role Administrators. |
| `accessReviews` | `AccessReview.Read.All` | `/identityGovernance/accessReviews/definitions` — ongoing guest and role review schedules, not decisions. |
| `accessPackagePolicies` | `EntitlementManagement.Read.All` | `/identityGovernance/entitlementManagement/accessPackages` — assignment policies, expiration and approver settings. |
| `catalogResources` | `EntitlementManagement.Read.All`, `GroupMember.Read.All` | Entitlement management `/catalogs`, resources, package role scopes and `/groups` — rotating one catalog and up to eight packages per hour. |
| `groupHygiene` | `Group.Read.All` | `/groups` — public groups and dynamic membership rules. |
| `groupCreation` | `GroupSettings.Read.All` | `/groupSettings` — default Microsoft 365 group creation rights. |
| `externalIdFlows` | `EventListener.Read.All` | `/identity/authenticationEventsFlows` — External ID sign-up application links, not custom provider inventory. |
| `passwordExpiry` | `Domain.Read.All` | `/domains` — finite password validity on verified managed domains only. |

Verify PIM, Entitlement Management, External ID and access review availability before rollout. Tenant-wide role counts include direct grants to apps and groups. Verify effective members in Entra.

### Microsoft Intune

Requires active Intune service and applicable platform integrations.

| Feature ID | Graph application permissions | Evidence and limits |
|---|---|---|
| `deviceHealth` | `DeviceManagementManagedDevices.Read.All` | `/deviceManagement/managedDevices` — more than 5% noncompliant among devices with a compliant or noncompliant result, more than 5% of all devices in conflict or error, or last sync over 30 days. Grace is reported separately. The I07 trend covers only devices synced within 24 hours. |
| `applePushCertificate` | `DeviceManagementServiceConfig.Read.All` | `/deviceManagement/applePushNotificationCertificate` — critical when expired or within 7 days, warning within 30 days inclusive. |
| `appleVppTokens` | `DeviceManagementApps.Read.All` | `/deviceAppManagement/vppTokens` — expiry, state and sync metadata, not token values. |
| `mobileThreatConnectors` | `DeviceManagementServiceConfig.Read.All` | `/deviceManagement/mobileThreatDefenseConnectors` — partner state and heartbeat within 48 hours. |
| `deviceCompliancePolicies` | `DeviceManagementConfiguration.Read.All` | `/deviceManagement/deviceCompliancePolicies` with assignments — supported macOS, iOS and Android settings. |
| `iosManagedAppProtections` | `DeviceManagementApps.Read.All` | `/deviceAppManagement/iosManagedAppProtections` — PIN, sharing, encryption, version and offline limits. |
| `androidManagedAppProtections` | `DeviceManagementApps.Read.All` | `/deviceAppManagement/androidManagedAppProtections` — Android equivalents. |
| `windowsUpdateRings` | `DeviceManagementConfiguration.Read.All` | `/deviceManagement/deviceConfigurations` — pauses and legacy ring deferrals above 14 days for quality or 30 days for feature updates. Not installation evidence. |

### Microsoft Defender

Requires the applicable Defender workload, supported subscription and workload visibility. These checks include XDR-wide evidence, not just Defender for Office 365.

| Feature ID | Graph application permissions | Evidence and limits |
|---|---|---|
| `defenderAlerts` | `SecurityAlert.Read.All` | `/security/alerts_v2` — open, unassigned or at least 24 hours old by severity. DLP alerts are left out, because `dlpAlerts` covers them. |
| `defenderIncidents` | `SecurityIncident.Read.All` | `/security/incidents` — open incident age and assignment, excluding redirected incidents. Critical for a high-severity incident that is unassigned for 4 hours after creation or open for 24 hours. |
| `secureScoreBacklog` | `SecurityEvents.Read.All` | `/security/secureScores` and `/security/secureScoreControlProfiles` — point gaps on matching active controls. Snapshots older than 72 hours are withheld. |
| `attackSimulation` | `AttackSimulation.Read.All` | `/security/attackSimulation/simulations` — latest successful exercise, 12-month review window. |
| `identityHealth` | `SecurityIdentitiesHealth.Read.All` | `/security/identities/healthIssues` — open and suppressed Defender for Identity health issues. |

### Microsoft Purview

| Feature ID | Graph application permissions | Evidence and limits |
|---|---|---|
| `dlpAlerts` | `SecurityAlert.Read.All` | `/security/alerts_v2` filtered to DLP — open alert age and assignment by severity. Critical for a high-severity alert that is open for 24 hours. |

## Data handling

The backend validates flags at startup, isolates failed checks and discards incomplete Graph pages. Configuration findings are stored in the existing tenant-scoped service snapshot under `posture`, visible to authorized Hub readers. Supporting rows can include directory object IDs, domains and setting names; treat snapshots as sensitive. Retention follows `RETENTION_DAYS`. Disabling a feature hides stored findings but does not delete history. Results older than two collection intervals lose their details and become informational until refreshed. A recent collection time does not guarantee current source data: check scope and report dates before acting.
