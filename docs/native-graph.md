# Configuration & risk insights

These are observations from commercial Microsoft Graph v1.0, not an execution of Maester. A related test ID explains the intent, not full equivalence. Counts in the Hub can overlap across checks. Do not use them as a compliance score. No tickets, uploaded results, PowerShell, TCM snapshots, admin REST, beta, delegated permissions, or new packages are required.

## Rollout on Render

1. Choose individual feature IDs below. For a test tenant, configure only the required Microsoft Graph **application** permissions on the backend app registration and obtain tenant administrator consent. Do not grant the whole list. Consent, licensing, workload RBAC and data availability are independent of feature selection. Adding permissions to a shared registration can broaden the access requested from other tenants.
2. Edit **backend service → Environment → GRAPH_INSIGHTS**. Merge the IDs into the tenant's existing array. Use the actual Entra directory ID and raw JSON, without shell quotes. For example, to preserve `I06` and enable checks that use several existing baseline reads:

   ```json
   {"11111111-1111-4111-8111-111111111111":["I06","sharingControls","appRegistrations","deviceHealth","defenderAlerts","defenderIncidents"]}
   ```

3. Save and restart the backend. Deploy the corresponding frontend. Refresh the relevant services or wait for the scheduled collection. On Overview, open **Configuration & risk insights**, then expand a check on the service page to see the next step, scope, permissions, related tests and any supporting records. Test ID search is available on longer lists.
4. Compare with the same scope and time window in the source portal. Check consent denial, incomplete paging, unknown states, throttling and stale data in staging. No database migration is needed for these new checks. Remove the individual IDs and restart to disable them; `{}` disables **all** Graph opt-ins, including operational ones. Revoke unneeded consent separately.

## Feature and permission matrix

Paths below are relative to `https://graph.microsoft.com/v1.0`. Reads use `GET`, including GETs in JSON batches, except the fixed read-only Defender query described below. Each row lists the permissions for **that feature**, not the original service collector. Select only applicable features. An informational result may indicate unknown or partial evidence; it is not a pass.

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
| `deviceHealth` | `DeviceManagementManagedDevices.Read.All` | `/deviceManagement/managedDevices` — more than 5% noncompliant, conflict, error or in grace among evaluated devices; last sync over 30 days. Different from the I07 trend. |
| `applePushCertificate` | `DeviceManagementServiceConfig.Read.All` | `/deviceManagement/applePushNotificationCertificate` — expiry within 30 days inclusive. |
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
| `defenderAlerts` | `SecurityAlert.Read.All` | `/security/alerts_v2` — open, unassigned or at least 24 hours old by severity. |
| `defenderIncidents` | `SecurityIncident.Read.All` | `/security/incidents` — open incident age and assignment, excluding redirected incidents. |
| `secureScoreBacklog` | `SecurityEvents.Read.All` | `/security/secureScores` and `/security/secureScoreControlProfiles` — point gaps on matching active controls. Snapshots older than 72 hours are withheld. |
| `attackSimulation` | `AttackSimulation.Read.All` | `/security/attackSimulation/simulations` — latest successful exercise, 12-month review window. |
| `identityHealth` | `SecurityIdentitiesHealth.Read.All` | `/security/identities/healthIssues` — open and suppressed Defender for Identity health issues. |

## Data handling

The backend validates flags at startup, isolates failed checks and discards incomplete Graph pages. Configuration findings are stored in the existing tenant-scoped service snapshot under `posture`, visible to authorized Hub readers. Supporting rows can include directory object IDs, domains and setting names; treat snapshots as sensitive. Retention follows `RETENTION_DAYS`. Disabling a feature hides stored findings but does not delete history. Results older than two collection intervals lose their details and become informational until refreshed. A recent collection time does not guarantee current source data: check scope and report dates before acting.
