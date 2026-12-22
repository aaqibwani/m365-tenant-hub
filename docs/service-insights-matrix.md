# M365 service insights matrix (L3 runbook)

Tenant Hub turns collectible signals into severity-ranked KPIs. This matrix maps **pain points**, **data sources**, **permissions**, and **Maester** control IDs for proactive help desk / L2 / L3 work.

## Support tiers

| Tier | Use hub for |
|------|-------------|
| L1 | Service health incidents; top sign-in error; mailboxes at 100% quota |
| L2 | Stale DLP; non-compliant devices; external forwarders; Teams without owners |
| L3 | Risky transport rules; DMARC gaps; connector exposure; app secret expiry |

## Feature and permission map

Application (app-only) permissions unless noted. *Freshness* is typical lag for that signal.

| Feature / KPI | Permission | License | Freshness | Maester IDs |
|---------------|------------|---------|-----------|-------------|
| Mailbox / site / OneDrive quota | `Reports.Read.All` | M365 | 24–48h | — |
| Teams activity & ownerless | `Reports.Read.All`, `Group.Read.All` | M365 | 24–48h | MT.1055 |
| High-risk users | `IdentityRiskyUser.Read.All` | Entra ID P2 | Near real-time | MT.1260, MT.1273 |
| Users without MFA | `AuditLog.Read.All` | — | Daily | MT.1006–MT.1007 |
| App credential expiry | `Application.Read.All` | — | Near real-time | MT.1199, MT.1057 |
| Sign-in failure aggregates / I02 clusters | `AuditLog.Read.All` | Entra ID P1 or P2 | Polling + ingestion | MT.1009, MT.1061 |
| Conditional Access posture flags | `Policy.Read.ConditionalAccess` | Entra ID P1 | Config snapshot | MT.1003–MT.1016 |
| Open Defender XDR incidents | `SecurityIncident.Read.All` | Defender XDR | Near real-time | — |
| Email/Teams-scoped alerts | `SecurityAlert.Read.All` | Varies | Near real-time | ORCA.* |
| DLP open alerts | `SecurityAlert.Read.All` | Purview DLP | Near real-time | CISA.MS.SECURITYSUITE.3.* |
| eDiscovery cases | `eDiscovery.Read.All` | Purview | Near real-time | — |
| Intune non-compliant count | `DeviceManagementManagedDevices.Read.All` | Intune | Near real-time | MT.1267 |
| Compliance policy breakdown | `DeviceManagementConfiguration.Read.All` | Intune | Near real-time | MT.1054 |
| APNS / token health | `DeviceManagementServiceConfig.Read.All` | Intune | Near real-time | MT.1092–MT.1098 |
| License SKU headroom | `Organization.Read.All` | — | Near real-time | — |
| Service incidents & messages | `ServiceHealth.Read.All`, `ServiceMessage.Read.All` | — | Near real-time | — |
| SPF/DMARC/DKIM | `Domain.Read.All` (+ EXO worker for DKIM) | — | DNS live | MT.1182 |
| Mail flow / forwarding / rules | `Exchange.ManageAsApp` + EXO role | EXO | 24h trace | MT.1062, ORCA.118.* |
| Tenant sharing level | `SharePointTenantSettings.Read.All` | — | Near real-time | — |
| Tenant storage quota (optional) | `Sites.Read.All` / SPO FullControl | — | Near real-time | — |
| Risk detections backlog | `IdentityRiskEvent.Read.All` | Entra ID P2 | Near real-time | MT.1273 |
| Maester posture ingest | Hub API (no extra Graph) | — | Per pipeline run | All suites |

See [README](../README.md#microsoft-graph-application-permissions) for permission tiers and the [Graph-only rollout guide](graph-insights.md) for I14, I06, I02, I07, I26 and I15. Ticket examples below describe support scenarios, not data inputs.

## Per-service ticket drivers (abbreviated)

### Exchange
- **Tickets:** send/receive failures, delays, mailbox full, phishing, forwarding abuse.
- **Hub KPIs:** quota, inactive mailboxes, DNS auth, external forward, risky rules, connectors, failed/pending 24h (trend vs 7d when history exists). Optional primary mailbox forecasts and operator-only Graph delivery lookup.
- **Portal gap:** message trace is reactive; hub prioritizes quotas and misconfig before users call.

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
- **Hub KPIs:** stale open DLP, eDiscovery age; SCC worker needed for retention/labels (scoped in `backend/workers/scc/README.md`).

### Licensing / Health
- **Tickets:** “app greyed out”, is Microsoft down?
- **Hub KPIs:** SKU low seats; active incidents cross-linked in overview insights.

## Maester alignment

[Maester](https://maester.dev/docs/tests/maester) provides boolean baseline checks (MT.*, ORCA, CISA). Hub remains **operational**: quotas, traces, sign-in spikes, correlated banners. Upload `TestResults.json` via `POST /api/maester` (see `docs/maester-alignment.md`) for posture summary on Overview.

## Cross-service insights

The API computes correlated insights when patterns match, for example:
- Active **Exchange** service health issue + elevated **failed messages 24h**.
- **External auto-forward** count &gt; 0 + **domains without DMARC enforcement**.
- **High-risk users** &gt; 0 + spike in **sign-in failures**.

These appear on Overview as insight banners (`GET /api/overview` → `insights`).