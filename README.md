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
6. API permissions, application type, then grant admin consent in your own tenant:
   - Microsoft Graph: `Reports.Read.All`, `AuditLog.Read.All`, `Application.Read.All`, `IdentityRiskyUser.Read.All`, `Organization.Read.All`, `ServiceHealth.Read.All`, `ServiceMessage.Read.All`, `SecurityIncident.Read.All`, `DeviceManagementManagedDevices.Read.All`, `DeviceManagementServiceConfig.Read.All`, `Group.Read.All`, `AppCatalog.Read.All`, `SecurityAlert.Read.All`, `eDiscovery.Read.All`, `Domain.Read.All`, `SharePointTenantSettings.Read.All`
   - Optional, for the tenant storage quota (`SPO_ADMIN_API=true`, certificate auth required): `Sites.Read.All` and SharePoint `Sites.FullControl.All`. FullControl can write, so many customers will leave this off.
   - Office 365 Exchange Online: `Exchange.ManageAsApp` (only for the PowerShell worker)
7. Before onboarding other organizations, complete publisher verification so their admins do not see an unverified-publisher warning.

## Onboarding each customer tenant

1. A Global Administrator opens the consent link from `GET /api/me` (the UI shows it when a page fails to load). The link carries a signed `state`, so the callback can only activate a tenant we issued a link for. Consent marks the tenant `active` and starts a collection. A tenant also becomes `active` after its first successful collection.
2. In that tenant's Enterprise applications, set **Assignment required** and assign the L3 group to `Hub.Reader`. Without this, any user in the tenant could sign in and read its security data.
3. Exchange worker only: assign **Global Reader** or **Exchange Administrator** to the app's service principal in that tenant.
4. Offboarding: `npm run tenants -w backend -- revoke <tenant-id>` stops collection and refuses the tenant's users. `list` and `activate` are also available.

## Run

Needs Node 20.6 or later and Docker for the local database. The Exchange worker also needs PowerShell 7 and the `ExchangeOnlineManagement` module.

```bash
cp .env.example .env     # fill in CLIENT_ID, VITE_CLIENT_ID and CLIENT_SECRET
docker compose up -d     # Postgres
npm install
npm run dev              # API on :3001 (migrates on start), web on :5173
```

Checks:

```bash
npm run typecheck
npm test                                   # unit tests, no network needed
npm run probe -w backend -- <tenant-id>    # calls every Graph endpoint against a real tenant
```

Run the probe against a test tenant first. It lists each Graph call, the rows returned, and any report field a collector reads that is missing from the response.

## Database

Migrations in `backend/migrations` are idempotent and run at startup as `MIGRATE_DATABASE_URL` (or `DATABASE_URL`). Snapshot queries run in a transaction that sets `app.tenant_id`, and a row-level security policy limits each transaction to that tenant. Superusers bypass row-level security, so the Compose database does not enforce it. In production, connect the API as a restricted role and migrate as the owner:

```sql
create role hub_app login password '<strong password>';
grant select, insert, update, delete on tenants, snapshots to hub_app;
grant usage on all sequences in schema public to hub_app;
```

`backend/test/store.test.ts` checks the isolation against a real Postgres. Run it with `TEST_ADMIN_URL` set to an owner connection, `MIGRATE_DATABASE_URL` set to the same URL, and `DATABASE_URL` set to `hub_app`.

## Status and next steps

- Every service in the nav has a collector. Edit `backend/src/collectors` and register changes in `collectors/index.ts`.
- Teams: the per-team activity report is documented as CSV in v1.0 and as JSON in beta, so the collector tries v1.0 and falls back to beta. Owners are checked for the first 1,000 teams.
- Purview through Graph covers DLP alerts and eDiscovery cases. Insider risk alerts, retention policy errors and label coverage are not in Graph; add a Security and Compliance PowerShell worker beside the Exchange one.
- SharePoint: the tenant sharing level and sites without an owner come from Graph and need no extra privilege. The tenant storage quota comes from the SharePoint admin REST API (`/_api/StorageQuotas()`), which is opt-in and unverified for app-only access, so run the probe before relying on it. Without it the tile shows n/a.
- Exchange worker: besides forwarding and risky rules it reports shared mailboxes with sign-in enabled, inbound connectors with no IP, certificate or TLS-name restriction, DKIM state, and failed and pending message counts for 24 hours (capped at 5,000 each, via `Get-MessageTraceV2`, which needs module 3.7.0 or later). Each optional section fails on its own without losing the rest. DMARC and SPF are checked over DNS from the domain list in Graph and do not need the worker.
- Usage reports lag by 24 to 48 hours and show hashed names when the tenant conceals user names in the Microsoft 365 admin center.
- In-flight collection and refresh cooldowns are tracked in memory per instance. The advisory lock keeps scheduled cycles to one instance, but run a single API instance until those move to the database.
- Still to do: trend views from the stored history, a Dockerfile and Bicep, and CI.
