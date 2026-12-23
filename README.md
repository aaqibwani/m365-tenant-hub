# M365 Tenant Hub

A multi-tenant Entra app that gives L3 engineers an actionable view of a Microsoft 365 tenant: an overview across services plus KPI pages for Exchange, SharePoint, OneDrive, Teams, Entra ID, Defender, Intune, Purview, Licensing and Service health.

```
shared/    Types and the service registry used by both sides
backend/   Fastify API, scheduler, Postgres store, Microsoft Graph collectors
frontend/  React, Vite and TypeScript SPA: MSAL sign-in, React Router, TanStack Query
```

## How it works

1. An operator signs in to the SPA with a work account from any tenant (MSAL, `organizations` authority) and gets an access token for this app's own API.
2. The API validates the token: signature, audience, issuer for the token's `tid`, an optional tenant allow-list, and the `Hub.Reader` app role. The first call from a new tenant registers it as `pending`; a `revoked` tenant is refused.
3. A scheduler collects every `active` tenant every `COLLECT_MINUTES` with app-only Graph tokens (client credentials against `https://login.microsoftonline.com/{tid}`) and stores snapshots in Postgres. Pages read the latest snapshot, so they load instantly, and `RETENTION_DAYS` of history is kept for trends.
4. A tenant's first visit starts a collection and the UI polls until it finishes. Refresh is rate-limited per tenant (`REFRESH_COOLDOWN_SECONDS`).
5. All live M365 metrics come from Microsoft Graph v1.0 or history of those reads. Missing consent or licensing can produce an unavailable finding or service. The Hub does not fall back to local scripts, uploaded reports, DNS or admin APIs.

## Render deployment

The blueprint (`render.yaml`) uses a Node web service, a static frontend and hosted PostgreSQL. No connection to an operator's computer is required.

1. Set `CLIENT_ID` and a backend-only `CLIENT_SECRET` for **one** Entra app. Alternatively, use a certificate for that app via `CLIENT_CERT_PATH` pointing to a Render Secret File. Never put a credential in a `VITE_` variable.
2. The blueprint takes `VITE_CLIENT_ID` from the API's `CLIENT_ID`. For manually configured services, set both to the same public application ID. Set `VITE_API_URL` and `BACKEND_URL` to the HTTPS API origin, and `FRONTEND_URL` to the HTTPS frontend origin. Configure `DATABASE_URL` and a persistent `STATE_SECRET` on the backend.
3. Register the hosted SPA origin and the API's `/api/consent/callback` as the SPA and Web redirects respectively. Grant only the Graph **application** permissions needed below, assign Hub roles and complete tenant consent. `GRAPH_INSIGHTS` selects optional checks, not permissions. Graph usage reports can redirect to a short-lived Microsoft report download; the Hub sends no Graph token to the download host.
4. Deploy both services. The first refresh ignores older mixed-source snapshots. Existing imported results are not read or deleted. Remove obsolete worker, admin API and external snapshot settings from Render. Review obsolete permissions and role assignments in Entra before revoking them; keep permissions used by native checks.

The free API tier can sleep. Use an always-on service and durable database for continuous scheduled collection. A sleeping API cannot collect history.

## Entra app registration (once, in your home tenant)

1. Register an app with supported account types **Accounts in any organizational directory (multitenant)**.
2. Authentication: use the hosted redirects above. For optional local development add SPA redirect `http://localhost:5173` and Web redirect `http://localhost:3001/api/consent/callback`.
3. Expose an API: Application ID URI `api://<client-id>` with a scope named `access_as_user`. In the manifest, set the access token version to 2 (`requestedAccessTokenVersion`).
4. App roles: add `Hub.Reader` for users and groups.
5. Certificates and secrets: add the chosen backend credential to the same app registration.
6. API permissions, application type, then grant admin consent in your own tenant (see [Microsoft Graph application permissions](#microsoft-graph-application-permissions) for the full matrix).
7. Before onboarding other organizations, complete publisher verification so their admins do not see an unverified-publisher warning.

## Onboarding each customer tenant

1. An authorized administrator opens the tenant consent link from `GET /api/onboarding`. The link carries a signed `state`, so the callback can only activate a tenant we issued a link for. Consent marks the tenant `active` and starts a collection.
2. In that tenant's Enterprise applications, set **Assignment required** and assign the L3 group to `Hub.Reader`. Without this, any user in the tenant could sign in and read its security data.
3. Offboarding: `npm run tenants -w backend -- revoke <tenant-id>` stops collection and refuses the tenant's users. `list` and `activate` are also available.

## Optional local development

Needs Node 20.6 or later and Docker for the local database.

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
grant select, insert, update, delete on tenants, snapshots, insight_history to hub_app;
grant usage on all sequences in schema public to hub_app;
```

`backend/test/store.test.ts` checks the isolation against a real Postgres. Run it with `TEST_ADMIN_URL` set to an owner connection, `MIGRATE_DATABASE_URL` set to the same URL, and `DATABASE_URL` set to `hub_app`.

## Microsoft Graph application permissions

All permissions are **application** (app-only) unless noted. KPIs show `n/a` when consent is missing.

### Graph-only operational insights

**Off by default.** These six features use commercial Microsoft Graph v1.0 and tenant-local history only. See the [validation and rollout guide](docs/graph-insights.md) before changing `GRAPH_INSIGHTS` on the backend. Existing restricted deployments must grant access to `insight_history` after migration `003`.

| Feature | Graph application permissions | Prerequisites |
|---|---|---|
| I14 primary mailbox forecasts, I06 site storage growth | `Reports.Read.All` | Fresh usage reports and stable, visible identifiers |
| I02 interactive sign-in clusters | `AuditLog.Read.All`; optional `Policy.Read.ConditionalAccess` for applied policy details | Entra ID P1 or P2 |
| I07 compliance by OS/version | `DeviceManagementManagedDevices.Read.All` | Active Intune license; device match uses I02 when available |
| `intuneAudit` (optional with I07) | `DeviceManagementApps.Read.All` | Intune audit events |
| I26 mapped group sites | `Sites.Read.All` **and** `GroupMember.Read.All` or existing `Group.Read.All` in place of `GroupMember.Read.All` | Separate site consent; supported Microsoft 365 groups only |
| `I15` + `defenderDelivery` (both required) | `ThreatHunting.Read.All` | Licensed Defender XDR `EmailEvents` coverage; assign operators both `Hub.Reader` and `Hub.TraceReader` on the same registration |

No mail content, hunting, site-wide or write permission is needed for I14, I06, I02 or I07. Feature flags control the Hub's use of permissions; they do not grant or revoke Entra consent.

### Baseline collectors

| Permission | Purpose |
|------------|---------|
| `Reports.Read.All` | User mailbox count; mailbox, SharePoint, OneDrive and Teams usage reports |
| `Team.ReadBasic.All` | Current Teams inventory; without it, the total is limited to the usage report |
| `User.Read.All` | Entra user inventory, disabled accounts and guests |
| `AuditLog.Read.All` | Active users by successful sign-in (Entra ID P1/P2), Entra directory audit logs, MFA registration report and sign-in log aggregates (24h sample) |
| `AuditLogsQuery.Read.All` | Microsoft Purview unified audit log search on the Audit log page (or workload-scoped `AuditLogsQuery-*.Read.All`) |
| `Policy.Read.All` | Conditional Access policy list |
| `Application.Read.All` | App registration credential expiry |
| `IdentityRiskyUser.Read.All` | High-risk users (Entra ID P2) |
| `LicenseAssignment.Read.All` or `Organization.Read.All` | License SKUs |
| `ServiceHealth.Read.All` | Active incidents and advisories |
| `ServiceMessage.Read.All` | Message center action-required |
| `SecurityIncident.Read.All` | Defender XDR open incidents |
| `SecurityAlert.Read.All` | Purview DLP alerts; email-related `alerts_v2` |
| `DeviceManagementManagedDevices.Read.All` | Intune compliance counts and samples |
| `DeviceManagementServiceConfig.Read.All` | Apple push certificate (APNS) |
| `Group.Read.All` | Teams owner checks |
| `AppCatalog.Read.All` | Custom Teams apps awaiting approval |
| `eDiscovery.Read.All` | eDiscovery cases |
| `SharePointTenantSettings.Read.All` | Tenant external sharing level |
| `Sites.Read.All` | Real-time SharePoint site inventory (`GET /sites/getAllSites`); without it, falls back to the usage report |

### Service overview

These 11 metrics run on the normal service refresh, without a `GRAPH_INSIGHTS` flag. Grant the relevant Microsoft Graph **application** permissions above with admin consent on the existing Entra app. After deploying both services, refresh the four service pages to replace cached snapshots.

- **Exchange Online:** Total user mailboxes is the newest daily `Total` in [mailbox usage counts](https://learn.microsoft.com/graph/api/reportroot-getmailboxusagemailboxcounts?view=graph-rest-1.0) (`D7`), not the sum of the week or an inventory of all mailbox types.
- **SharePoint Online:** Total, active and inactive sites use real-time [GET /sites/getAllSites](https://learn.microsoft.com/graph/api/site-getallsites?view=graph-rest-1.0) (`Sites.Read.All`, excluding personal OneDrive sites) merged with the [site usage report](https://learn.microsoft.com/graph/api/reportroot-getsharepointsiteusagedetail?view=graph-rest-1.0) (`D180`) when available, or live `lastModifiedDateTime` if the report is delayed. Without `Sites.Read.All`, falls back to non-deleted rows in the usage report.
- **Teams:** Total teams comes from [the current team list](https://learn.microsoft.com/graph/api/teams-list?view=graph-rest-1.0). Active and inactive counts use matching team IDs in the [team activity report](https://learn.microsoft.com/graph/api/reportroot-getteamsteamactivitydetail?view=graph-rest-1.0) (`D180`). Hidden or unmatched IDs have unknown activity. If the list is unavailable, the overview identifies the report-only scope. If only the report is unavailable, the inventory total remains available.
- **Entra ID:** Total, active, disabled and guest users come from [the user list](https://learn.microsoft.com/graph/api/user-list?view=graph-rest-1.0). The total includes guests and shows the enabled count separately. Active means enabled with a successful interactive or non-interactive sign-in during the selected interval (`signInActivity.lastSuccessfulSignInDateTime`). Guests can be active or disabled. If sign-in access is denied, the collector retries the directory read without activity.

Choose **30, 90 (default) or 180 days** on the service page without another Graph request. Teams and SharePoint use calendar dates ending on the report refresh date; Entra uses elapsed time at collection. Missing or invalid dates are unknown, not inactive. Activity counts can therefore add up to less than the total. Unavailable measurements and reports over 72 hours old show `n/a` at collection. The selector only changes the overview, not fixed-window detail tables or posture checks.

### Configuration & risk insights (native Graph)

These checks are **off by default** and independent of the six operational features. See the [feature and application permission matrix](docs/native-graph.md) before enabling individual checks. Each adds a service finding with evidence coverage, a next step, the application permissions and related Maester references. The Hub does not run Maester, accept test uploads or grant itself permissions.

For example, to add the SharePoint control check to a tenant with I06 already enabled, set `GRAPH_INSIGHTS` on the **backend** in Render, replacing the example tenant and preserving existing IDs:

```json
{"11111111-1111-4111-8111-111111111111":["I06","sharingControls"]}
```

Restart the backend and refresh SharePoint Online. `sharingControls` uses the existing `SharePointTenantSettings.Read.All` consent. The [Conditional Access policy list](https://learn.microsoft.com/graph/api/conditionalaccessroot-list-policies?view=graph-rest-1.0) documents `Policy.Read.All` for application access; viewing applied policies on a sign-in is a different operation.

Runbook detail: [docs/service-insights-matrix.md](docs/service-insights-matrix.md) and [docs/maester-alignment.md](docs/maester-alignment.md).

## Status and next steps

- Every service in the nav has a collector. Edit `backend/src/collectors` and register changes in `collectors/index.ts`.
- Overview and user lookup use stored Graph observations. A user lookup searches displayed rows, not an exhaustive directory or message archive.
- Teams: [per-team v1.0 activity CSV](https://learn.microsoft.com/graph/api/reportroot-getteamsteamactivitydetail?view=graph-rest-1.0); owner checks cover up to 1,000 visible team IDs.
- Purview covers DLP alerts and eDiscovery cases. SharePoint reports site allocations, not tenant-wide remaining quota. I26 checks mapped group owners.
- Exchange reports mailbox capacity. Optional checks cover shared mailbox sign-in, inbox forwarding, observed message overrides and Defender delivery actions. These are not transport rules, outbound policies or Exchange message traces.
- Usage reports lag by 24 to 48 hours and show hashed names when the tenant conceals user names in the Microsoft 365 admin center.
- In-flight collection and refresh cooldowns are tracked in memory per instance. The advisory lock keeps scheduled cycles to one instance, but run a single API instance until those move to the database.
