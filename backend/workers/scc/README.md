# Security and Compliance (Purview) PowerShell worker (scoped)

Graph covers DLP alerts (`alerts_v2`) and eDiscovery cases in the hub today. Many **Maester** and **CISA SCuBA** checks—and operational insights such as unified audit ingestion, retention for Copilot, and sensitivity label coverage—require **Security & Compliance Center** PowerShell (`Connect-IPPSSession`).

## Planned scope (Phase C)

| Signal | Maester / CISA reference | Why help desk cares |
|--------|--------------------------|---------------------|
| Unified audit log ingestion | MT.1172 | “Can’t find sign-in / audit” investigations |
| DLP policy locations | CISA.MS.SECURITYSUITE.3.2 | Users blocked in Teams/SharePoint |
| Retention for Copilot | MT.1176 | Data lifecycle tickets |
| Sensitivity labels for Copilot | MT.1173 | Unlabeled content in Copilot |

## Permissions

- Entra app: same multi-tenant app as Exchange worker, with **Exchange.ManageAsApp** (or dedicated SCC app if security team prefers separation).
- Role on the service principal in each customer tenant: **Global Reader** minimum; some cmdlets may need **Compliance Administrator** (document per cmdlet when implemented).

## Implementation notes

- Mirror [`backend/src/collectors/exchangeRisk.ts`](../src/collectors/exchangeRisk.ts): isolated process, timeout, partial failure per section.
- Output: KPIs merged into the `purview` snapshot (or a `purviewWorker` subsection) without failing Graph-based collectors.
- Do **not** bundle with Exchange worker unless operators accept combined blast radius; shared scheduling is fine.