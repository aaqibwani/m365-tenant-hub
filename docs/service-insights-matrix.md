# M365 service insights matrix (L3 runbook)

Tenant Hub turns collectible signals into severity-ranked KPIs. This matrix maps **pain points**, **data sources**, **permissions**, and **Maester** control IDs for proactive help desk / L2 / L3 work.

## Support tiers

| Tier | Use hub for |
|------|-------------|
| L1 | Service health incidents; top sign-in error; mailboxes at 100% quota |
| L2 | Stale DLP; non-compliant devices; external inbox rules; Teams without owners |
| L3 | Conditional Access gaps; observed mail overrides; app credential expiry |

## Feature and permission map

Application (app-only) permissions unless noted. *Freshness* is typical lag for that signal.

| Feature / KPI | Permission | License | Freshness | Maester IDs |
|---------------|------------|---------|-----------|-------------|
| Mailbox / site / OneDrive quota | `Reports.Read.All` | M365 | 24–48h | — |
| User mailbox total; site total and activity | `Reports.Read.All` | M365 | 24–48h | — |
| Team total and activity | `Team.ReadBasic.All` for current inventory, `Reports.Read.All` for activity and report-only fallback | M365 | Inventory at collection; activity 24–48h | — |
| Teams without owners | `Reports.Read.All`, `Group.Read.All` | M365 | 24–48h | MT.1055 |
| Entra total, disabled, guest and active users | `User.Read.All`; add `AuditLog.Read.All` for activity | Entra ID P1/P2 for sign-in activity | Directory at collection; sign-ins may lag | — |
| High-risk users | `IdentityRiskyUser.Read.All` | Entra ID P2 | Near real-time | MT.1260, MT.1273 |
| Users without MFA; administrators without MFA capability | `AuditLog.Read.All` | Entra ID P1/P2 | Up to 36h lag | MT.1006–MT.1007 |
| App credential expiry; apps approaching credential expiry | `Application.Read.All` | — | Near real-time | MT.1199, MT.1057 |
| License assignment failures | `User.Read.All` | — | Near real-time; counted after 60 minutes | — |
| Workspaces without resilient ownership | `Group.Read.All`, `User.Read.All`; add `Sites.Read.All` for group sites | — | Confirmed after 1 day (no owner) or 7 days (one owner) | — |
| Dormant workspaces with guests | `Reports.Read.All`, `Group.Read.All`, `User.Read.All`, `Sites.Read.All`; `Member.Read.Hidden` for hidden groups | — | Usage 24–48h; confirmed after 7 days | — |
| Potential malicious inbox exposure | `ThreatHunting.Read.All` | Defender for Office 365 Plan 2 | Last 24h; `EmailEvents` ingestion | — |
| Enrollment failure clusters | `DeviceManagementManagedDevices.Read.All` | Intune | Last 24h; needs 10 days of history | — |
| Sign-in failure aggregates / I02 clusters | `AuditLog.Read.All` | Entra ID P1 or P2 | Polling + ingestion | MT.1009, MT.1061 |
| Conditional Access posture flags | `Policy.Read.All` | Entra ID P1 | Graph policy list | MT.1003–MT.1016 |
| Open and unassigned Defender XDR incidents | `SecurityIncident.Read.All` | Defender XDR | Near real-time | — |
| Email/Teams-scoped alerts | `SecurityAlert.Read.All` | Varies | Near real-time | ORCA.* |
| DLP open and unassigned alerts | `SecurityAlert.Read.All` | Purview DLP | Near real-time | CISA.MS.SECURITYSUITE.3.* |
| eDiscovery cases | `eDiscovery.Read.All` | Purview | Near real-time | — |
| Intune non-compliant count; grace expiring within 48 hours | `DeviceManagementManagedDevices.Read.All` | Intune | Near real-time | MT.1267 |
| Compliance policy breakdown | `DeviceManagementConfiguration.Read.All` | Intune | Near real-time | MT.1054 |
| APNS / token health | `DeviceManagementServiceConfig.Read.All` | Intune | Near real-time | MT.1092–MT.1098 |
| License SKU headroom | `Organization.Read.All` | — | Near real-time | — |
| Service incidents & messages | `ServiceHealth.Read.All`, `ServiceMessage.Read.All` | — | Near real-time | — |
| Unassigned upcoming changes | `ServiceMessage.Read.All`; `Hub.Operator` role to edit | — | Near real-time; updates after a save | — |
| SharePoint storage runway | `Reports.Read.All`, `LicenseAssignment.Read.All` or `Organization.Read.All`; `Hub.Operator` role to confirm the total | SharePoint Online | 24–48h; needs 21 report dates in 28 days | — |
| Shared mailbox sign-in / external inbox rules | `User.Read.All`, `MailboxSettings.Read`; add `Domain.Read.All` for inbox rules | Exchange Online | Hourly slice | CIS.M365.1.2.2, CIS.M365.6.2.1 (partial) |
| Observed message overrides | `SecurityAnalyzedMessage.Read.All` | Defender | Last closed hour | MT.1043 (partial) |
| Defender delivery action | `ThreatHunting.Read.All` | Defender XDR | On demand | — |
| Tenant sharing level | `SharePointTenantSettings.Read.All` | — | Near real-time | — |
| Risk detections backlog | `IdentityRiskEvent.Read.All` | Entra ID P2 | Near real-time | MT.1273 |

See [README](../README.md#microsoft-graph-application-permissions) for permission tiers and the [Graph-only rollout guide](graph-insights.md) for I14, I06, I02, I07, I26 and I15. Ticket examples below describe support scenarios, not data inputs.

## Per-service ticket drivers (abbreviated)

KPIs in [calibration](graph-insights.md#calibration) show **Calibrating** instead of the warnings described here.

### Exchange
- **Tickets:** send/receive failures, delays, mailbox full, phishing, forwarding abuse.
- **Hub KPIs:** mailboxes approaching enforced limits, at 90% of quota, and inactive. Optional shared sign-in, inbox forwarding, observed overrides and operator-only Defender delivery lookup. The optional [Exchange configuration](native-graph.md#exchange-configuration) adds connectors, transport rules, domains and three checks.
- **Portal gap:** the Hub prioritizes projected quota issues and observed exceptions before users call.

### SharePoint / OneDrive
- **Tickets:** sync errors, access denied, storage full.
- **Hub KPIs:** storage runway against the confirmed total (warning below 90 days or 10% free, critical below 30 days or 5%), reported allocation, tenant sharing, optional site growth and mapped group sites without a visible user owner, group sites without resilient ownership, and dormant group sites with guests. A blank owner field alone is not evidence.
- **Gap:** Anyone links and per-site sharing need audit/SPO reporting (future).

### Exchange
- **Tickets:** mail delayed, bounced, stuck in queue.
- **Hub KPIs:** mailbox storage and activity (reports), mail delivery exceptions from Graph message trace (pending or failed at least 30 minutes; needs `ExchangeMessageTrace.Read.All` and Microsoft message trace setup).

### Teams
- **Tickets:** cannot join meeting, guest access, missing apps, PSTN or Direct Routing.
- **Hub KPIs:** teams without resilient ownership, dormant teams with guests (critical from 180 days), ownerless teams, idle teams, guest-heavy teams (table), public teams, app approval queue, Direct Routing SIP 5xx failures, degraded audio quality when `ORG_CALL_RECORDS=true` and `CallRecords.Read.All` are approved.

### Entra ID
- **Tickets:** sign-in blocked, MFA registration, lockouts.
- **Hub KPIs:** risky users, administrators without MFA capability, MFA gaps among users in the registration report, interactive clusters and their app coverage, CA policy posture flags, expired and expiring app credentials, apps whose last valid credential expires within 30 days (critical within 7).

### Defender
- **Tickets:** quarantine, phishing, false positives, release requests.
- **Hub KPIs:** open, high-severity and unassigned high-severity incidents (XDR; warning from 30 minutes, critical from 4 hours), Defender for Office 365 alerts, emails last seen in quarantine, malware or high-confidence phishing last seen in an Inbox within 24 hours, pending quarantine release requests through Exchange Online (not hunting). Incidents and alerts are never added up.

### Intune
- **Tickets:** non-compliant device, enrollment failure, policy not deploying.
- **Hub KPIs:** non-compliant count with a platform filter, compliance grace expiring within 48 hours (from 5 devices; critical within 12 hours), APNS expiry (critical within 7 days, warning within 30), enrollment failure clusters (from 5 users, twice the 14-day median), persistent policy deployment errors from the configuration non-compliance summary report (`DeviceManagementConfiguration.Read.All`), optional OS/version compliance regression.

### Purview
- **Tickets:** DLP block, legal hold confusion.
- **Hub KPIs:** open DLP alerts, and unassigned high-severity ones (warning from 4 hours, critical from 24). Alerts over 3 days old and eDiscovery case age are informational.

### Licensing / Health
- **Tickets:** “app greyed out”, is Microsoft down?
- **Hub KPIs:** SKU low seats, license assignment failures (warning from 5 users with the same product and error), active incidents and advisories, Teams changes due within 14 days without an owner (critical within 3 days or overdue).

## Maester alignment

[Maester IDs](maester-alignment.md) are references only. Each enabled configuration insight reports its own Graph evidence and coverage.

## Cross-service insights

The API computes correlated insights when patterns match, for example:
- More than five **DLP alerts** open longer than three days.
- **High-risk users** &gt; 0 + spike in **sign-in failures**.

These appear on Overview as insight banners (`GET /api/overview` → `insights`).