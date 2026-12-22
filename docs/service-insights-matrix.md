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
| Users without MFA | `AuditLog.Read.All` | — | Daily | MT.1006–MT.1007 |
| App credential expiry | `Application.Read.All` | — | Near real-time | MT.1199, MT.1057 |
| Sign-in failure aggregates / I02 clusters | `AuditLog.Read.All` | Entra ID P1 or P2 | Polling + ingestion | MT.1009, MT.1061 |
| Conditional Access posture flags | `Policy.Read.All` | Entra ID P1 | Graph policy list | MT.1003–MT.1016 |
| Open Defender XDR incidents | `SecurityIncident.Read.All` | Defender XDR | Near real-time | — |
| Email/Teams-scoped alerts | `SecurityAlert.Read.All` | Varies | Near real-time | ORCA.* |
| DLP open alerts | `SecurityAlert.Read.All` | Purview DLP | Near real-time | CISA.MS.SECURITYSUITE.3.* |
| eDiscovery cases | `eDiscovery.Read.All` | Purview | Near real-time | — |
| Intune non-compliant count | `DeviceManagementManagedDevices.Read.All` | Intune | Near real-time | MT.1267 |
| Compliance policy breakdown | `DeviceManagementConfiguration.Read.All` | Intune | Near real-time | MT.1054 |
| APNS / token health | `DeviceManagementServiceConfig.Read.All` | Intune | Near real-time | MT.1092–MT.1098 |
| License SKU headroom | `Organization.Read.All` | — | Near real-time | — |
| Service incidents & messages | `ServiceHealth.Read.All`, `ServiceMessage.Read.All` | — | Near real-time | — |
| Shared mailbox sign-in / external inbox rules | `User.Read.All`, `MailboxSettings.Read`; add `Domain.Read.All` for inbox rules | Exchange Online | Hourly slice | CIS.M365.1.2.2, CIS.M365.6.2.1 (partial) |
| Observed message overrides | `SecurityAnalyzedMessage.Read.All` | Defender | Last closed hour | MT.1043 (partial) |
| Defender delivery action | `ThreatHunting.Read.All` | Defender XDR | On demand | — |
| Tenant sharing level | `SharePointTenantSettings.Read.All` | — | Near real-time | — |
| Risk detections backlog | `IdentityRiskEvent.Read.All` | Entra ID P2 | Near real-time | MT.1273 |

See [README](../README.md#microsoft-graph-application-permissions) for permission tiers and the [Graph-only rollout guide](graph-insights.md) for I14, I06, I02, I07, I26 and I15. Ticket examples below describe support scenarios, not data inputs.

## Per-service ticket drivers (abbreviated)

### Exchange
- **Tickets:** send/receive failures, delays, mailbox full, phishing, forwarding abuse.
- **Hub KPIs:** quota and inactive mailboxes. Optional mailbox forecasts, shared sign-in, inbox forwarding, observed overrides and operator-only Defender delivery lookup.
- **Portal gap:** the Hub prioritizes projected quota issues and observed exceptions before users call.

### SharePoint / OneDrive
- **Tickets:** sync errors, access denied, storage full.
- **Hub KPIs:** reported allocation, tenant sharing, optional site growth and mapped group sites without a visible user owner. A blank owner field alone is not evidence.
- **Gap:** Anyone links and per-site sharing need audit/SPO reporting (future).

### Teams
- **Tickets:** cannot join meeting, guest access, missing apps.
- **Hub KPIs:** ownerless teams, idle teams, guest-heavy teams (table), public teams, app approval queue.

### Entra ID
- **Tickets:** sign-in blocked, MFA registration, lockouts.
- **Hub KPIs:** risky users, MFA gaps (admins table), sign-in error sample or opt-in interactive clusters, CA policy posture flags, app cred expiry.

### Defender
- **Tickets:** quarantine, phishing, false positives.
- **Hub KPIs:** open incidents (XDR), email/Teams-scoped alert counts.

### Intune
- **Tickets:** non-compliant device, enrollment failure.
- **Hub KPIs:** non-compliant count, platform breakdown, APNS expiry, optional OS/version compliance regression.

### Purview
- **Tickets:** DLP block, legal hold confusion.
- **Hub KPIs:** stale open DLP alerts and eDiscovery case age.

### Licensing / Health
- **Tickets:** “app greyed out”, is Microsoft down?
- **Hub KPIs:** SKU low seats, active incidents and advisories.

## Maester alignment

[Maester IDs](maester-alignment.md) are references only. Each enabled configuration insight reports its own Graph evidence and coverage.

## Cross-service insights

The API computes correlated insights when patterns match, for example:
- More than five **DLP alerts** open longer than three days.
- **High-risk users** &gt; 0 + spike in **sign-in failures**.

These appear on Overview as insight banners (`GET /api/overview` → `insights`).