# M365 Tenant Hub

A multi-tenant Entra app that gives L3 engineers an actionable view of a Microsoft 365 tenant: an overview across services plus KPI pages for Exchange, SharePoint, OneDrive, Teams, Entra ID, Defender, Intune, Purview, Licensing and Service health.

```
shared/    Types and the service registry used by both sides
backend/   Fastify API, scheduler, Postgres store, Graph collectors, Exchange PowerShell worker
frontend/  React, Vite and TypeScript SPA: MSAL sign-in, React Router, TanStack Query
```

## How it works

1. An operator signs in to the SPA with a work account from any tenant (MSAL, `organizations` authority) and gets an access token for this app's own API.
2. The API validates the token: signature, audience, issuer for the token's `tid`, an optional tenant allow-list, and the `Hub.Reader` app role. The first call from a new tenant registers it as `pending`; a `revoked` tenant is refused.
3. A scheduler collects every `active` tenant every `COLLECT_MINUTES` with app-only Graph tokens (client credentials against `https://login.microsoftonline.com/{tid}`) and stores snapshots in Postgres. Pages read the latest snapshot, so they load instantly, and `RETENTION_DAYS` of history is kept for trends.
4. A tenant's first visit starts a collection and the UI polls until it finishes. Refresh is rate-limited per tenant (`REFRESH_COOLDOWN_SECONDS`).
5. A KPI shows "n/a" when a permission or license is missing instead of failing the page. Forwarding and mail flow rules come from a PowerShell worker because Graph does not expose them.

## Entra app registration (once, in your home tenant)

1. Register an app with supported account types **Accounts in any organizational directory (multitenant)**.
2. Authentication: SPA redirect `http://localhost:5173`, Web redirect `http://localhost:3001/api/consent/callback`.
3. Expose an API: Application ID URI `api://<client-id>` with a scope named `access_as_user`. In the manifest, set the access token version to 2 (`requestedAccessTokenVersion`).
4. App roles: add `Hub.Reader` for users and groups.
5. Certificates and secrets: a client secret for development, a certificate for production (`CLIENT_CERT_PATH`).
6. API permissions, application type, then grant admin consent in your own tenant (see [Microsoft Graph application permissions](#microsoft-graph-application-permissions) for the full matrix).
7. Before onboarding other organizations, complete publisher verification so their admins do not see an unverified-publisher warning.

## Onboarding each customer tenant

1. A Global Administrator opens the consent link from `GET /api/me` (the UI shows it when a page fails to load). The link carries a signed `state`, so the callback can only activate a tenant we issued a link for. Consent marks the tenant `active` and starts a collection. A tenant also becomes `active` after its first successful collection.
2. In that tenant's Enterprise applications, set **Assignment required** and assign the L3 group to `Hub.Reader`. Without this, any user in the tenant could sign in and read its security data.
3. Exchange worker only: grant `Exchange.ManageAsApp` and authorize the app's service principal for the required read cmdlets. See [Exchange configuration access](docs/exchange-configuration.md).
4. Offboarding: `npm run tenants -w backend -- revoke <tenant-id>` stops collection and refuses the tenant's users. `list` and `activate` are also available.

## Run

Needs Node 20.6 or later and Docker for the local database. The Exchange worker also needs PowerShell 7 and the `ExchangeOnlineManagement` module.

```bash
cp .env.example .env     # fill in CLIENT_ID, VITE_CLIENT_ID and CLIENT_SECRET
docker compose up -d     # Postgres
npm install
npm run dev              # Web on :5173; /api proxied to VITE_API_URL (Render) when set in .env
npm run dev:local        # Local API on :3001 plus web (needs Docker Postgres and CLIENT_SECRET)
```

Checks:

```bash
npm run typecheck
npm test                                   # unit tests, no network needed
npm run probe -w backend -- <tenant-id>    # runs baseline collectors against a real test tenant
```

Run the probe only against a consenting test tenant with `GRAPH_INSIGHTS={}` in that process. It checks baseline calls and report fields without populating insight history. It is not a validation of the optional feeds.

## Database

Migrations in `backend/migrations` are idempotent and run at startup as `MIGRATE_DATABASE_URL` (or `DATABASE_URL`). Snapshot queries run in a transaction that sets `app.tenant_id`, and a row-level security policy limits each transaction to that tenant. Superusers bypass row-level security, so the Compose database does not enforce it. In production, connect the API as a restricted role and migrate as the owner:

```sql
create role hub_app login password '<strong password>';
grant select, insert, update, delete on tenants, snapshots, maester_runs, insight_history to hub_app;
grant usage on all sequences in schema public to hub_app;
```

`backend/test/store.test.ts` checks the isolation against a real Postgres. Run it with `TEST_ADMIN_URL` set to an owner connection, `MIGRATE_DATABASE_URL` set to the same URL, and `DATABASE_URL` set to `hub_app`.

## Microsoft Graph application permissions

All permissions are **application** (app-only) unless noted. KPIs show `n/a` when consent is missing.

### Graph-only operational insights

**Off by default.** These six features use commercial Microsoft Graph v1.0 and tenant-local history only. No ticket input, delegated Graph access, exports, PowerShell, admin REST, beta feeds or Maester results supply these findings. The older collectors below remain separate. See the [validation and rollout guide](docs/graph-insights.md) before changing `GRAPH_INSIGHTS` on the backend. Existing restricted deployments must grant access to `insight_history` after migration `003`.

| Feature | Graph application permissions | Prerequisites |
|---|---|---|
| I14 primary mailbox forecasts, I06 site storage growth | `Reports.Read.All` | Fresh usage reports and stable, visible identifiers |
| I02 interactive sign-in clusters | `AuditLog.Read.All`; optional `Policy.Read.ConditionalAccess` for applied policy details | Entra ID P1 or P2 |
| I07 compliance by OS/version | `DeviceManagementManagedDevices.Read.All` | Active Intune license; device match uses I02 when available |
| `intuneAudit` (optional with I07) | `DeviceManagementApps.Read.All` | Intune audit events |
| I26 mapped group sites | `Sites.Read.All` **and** `GroupMember.Read.All` or existing `Group.Read.All` in place of `GroupMember.Read.All` | Separate site consent; supported Microsoft 365 groups only |
| I15 delivery lookup | `ExchangeMessageTrace.Read.All` | Exchange trace service principal; assign operators both `Hub.Reader` and `Hub.TraceReader` |
| `defenderDelivery` (optional with I15) | `ThreatHunting.Read.All` | Licensed Defender XDR `EmailEvents` coverage |

No mail content, hunting, site-wide or write permission is needed for I14, I06, I02 or I07. Feature flags control the Hub's use of permissions; they do not grant or revoke Entra consent.

### Baseline (original collectors)

| Permission | Purpose |
|------------|---------|
| `Reports.Read.All` | Mailbox, SharePoint, OneDrive, Teams usage reports |
| `AuditLog.Read.All` | MFA registration report; sign-in log aggregates (24h sample) |
| `Application.Read.All` | App registration credential expiry |
| `IdentityRiskyUser.Read.All` | High-risk users (Entra ID P2) |
| `Organization.Read.All` | Tenant metadata, license SKUs |
| `ServiceHealth.Read.All` | Active incidents and advisories |
| `ServiceMessage.Read.All` | Message center action-required |
| `SecurityIncident.Read.All` | Defender XDR open incidents |
| `SecurityAlert.Read.All` | Purview DLP alerts; email-related `alerts_v2` |
| `DeviceManagementManagedDevices.Read.All` | Intune compliance counts and samples |
| `DeviceManagementServiceConfig.Read.All` | Apple push certificate (APNS) |
| `Group.Read.All` | Teams owner checks |
| `AppCatalog.Read.All` | Custom Teams apps awaiting approval |
| `eDiscovery.Read.All` | eDiscovery cases |
| `Domain.Read.All` | Verified domains for DNS mail auth |
| `SharePointTenantSettings.Read.All` | Tenant external sharing level |

### Configuration & risk insights (native Graph)

These checks are **off by default** and independent of the six operational features. See the [feature and application permission matrix](docs/native-graph.md) before enabling individual checks. Each adds a service finding with evidence coverage, a next step, the application permissions and related Maester references. The overview summarizes results without changing the imported Maester score. The Hub does not run Maester or grant itself permissions.

For example, to add the SharePoint control check to a tenant with I06 already enabled, set `GRAPH_INSIGHTS` on the **backend** in Render, replacing the example tenant and preserving existing IDs:

```json
{"11111111-1111-4111-8111-111111111111":["I06","sharingControls"]}
```

Restart the backend and refresh SharePoint Online. `sharingControls` uses the existing `SharePointTenantSettings.Read.All` consent. The [Conditional Access policy list](https://learn.microsoft.com/graph/api/conditionalaccessroot-list-policies?view=graph-rest-1.0) documents `Policy.Read.All` for application access; viewing applied policies on a sign-in is a different operation.

### Exchange configuration (optional)

Set `EXCHANGE_CONFIG_SOURCES` on the backend, independently of `GRAPH_INSIGHTS`. Example: `{"11111111-1111-4111-8111-111111111111":"worker"}`. The existing PowerShell session can supply 19 checks including external redirects, outbound forwarding, spam bypass rules and connection filter exceptions. Alternatively, `"snapshot"` enables a **preview** reader for existing Microsoft 365 tenant configuration management jobs. Both are off by default. See [permissions, supported settings, limitations and rollout](docs/exchange-configuration.md).

### Optional

| Permission | Purpose |
|------------|---------|
| SharePoint `Sites.FullControl.All` | Legacy tenant storage quota (`SPO_ADMIN_API=true`), not needed for I06 or I26 |
| `ReportSettings.Read.All` | Whether usage reports obfuscate UPNs |
| `ConfigurationMonitoring.Read.All` | Snapshot preview only: app-only GET of existing configuration snapshot jobs and individual snapshot contents where supported. No write access. |

Do **not** grant `ReportSettings.ReadWrite.All` to enable native findings. The Hub does not change report privacy.

### Non-Graph

| Access | Purpose |
|--------|---------|
| Exchange Online `Exchange.ManageAsApp` + Exchange read roles | Exchange PowerShell worker (forwarding, rules, message trace and optional configuration checks). No extra Graph permissions for worker checks. |
| SCC PowerShell (planned) | Purview retention/labels—see `backend/workers/scc/README.md` |

Runbook detail: [docs/service-insights-matrix.md](docs/service-insights-matrix.md) and [docs/maester-alignment.md](docs/maester-alignment.md).

## Status and next steps

- Every service in the nav has a collector. Edit `backend/src/collectors` and register changes in `collectors/index.ts`.
- Overview returns correlated **insights**, optional **Maester** summary (`POST /api/maester`), and **user lookup** (`GET /api/users/{upn}`). Exchange failed/pending message KPIs include **7-day trends** when snapshot history exists.
- Teams: the per-team activity report is documented as CSV in v1.0 and as JSON in beta, so the collector tries v1.0 and falls back to beta. Owners are checked for the first 1,000 teams.
- Purview through Graph covers DLP alerts and eDiscovery cases. Insider risk alerts, retention policy errors and label coverage are not in Graph; add a Security and Compliance PowerShell worker beside the Exchange one.
- SharePoint: a blank report owner is not evidence of missing ownership. I26 separately checks mapped group owners. The legacy tenant storage quota comes from the SharePoint admin REST API (`/_api/StorageQuotas()`), which is opt-in and unverified for app-only access. Without it the tile shows n/a.
- Exchange worker: besides forwarding and risky rules it reports shared mailboxes with sign-in enabled, inbound connectors with no IP, certificate or TLS-name restriction, DKIM state, and failed and pending message counts for 24 hours (capped at 5,000 each, via `Get-MessageTraceV2`, which needs module 3.7.0 or later). Each optional section fails on its own without losing the rest. DMARC and SPF are checked over DNS from the domain list in Graph and do not need the worker.
- Usage reports lag by 24 to 48 hours and show hashed names when the tenant conceals user names in the Microsoft 365 admin center.
- In-flight collection and refresh cooldowns are tracked in memory per instance. The advisory lock keeps scheduled cycles to one instance, but run a single API instance until those move to the database.
- Still to do: Dockerfile and Bicep, CI, and SCC PowerShell worker implementation.
