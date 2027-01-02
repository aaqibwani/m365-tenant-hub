# M365 Tenant Hub

A multi-tenant Entra app that gives L3 engineers an actionable view of a Microsoft 365 tenant: an overview across services plus KPI pages for Exchange, SharePoint, OneDrive, Teams, Entra ID, Defender, Intune, Purview, Licensing and Service health.

```
shared/    Types and the service registry used by both sides
backend/   Fastify API, scheduler, Postgres store, Microsoft Graph and Exchange collectors
frontend/  React, Vite and TypeScript SPA: MSAL sign-in, React Router, TanStack Query
```

## How it works

1. An operator signs in to the SPA with a work account from any tenant (MSAL, `organizations` authority) and gets an access token for this app's own API.
2. The API validates the token: signature, audience, issuer for the token's `tid`, an optional tenant allow-list, and the `Hub.Reader` app role. The first call from a new tenant registers it as `pending`; a `revoked` tenant is refused.
3. A scheduler collects every `active` tenant every `COLLECT_MINUTES` with app-only Graph tokens (client credentials against `https://login.microsoftonline.com/{tid}`) and stores snapshots in Postgres. Pages read the latest snapshot, so they load instantly, and `RETENTION_DAYS` of history is kept for trends.
4. A tenant's first visit starts a collection and the UI polls until it finishes. Refresh is rate-limited per tenant (`REFRESH_COOLDOWN_SECONDS`). Opening items from a list is limited to 60 a minute per tenant on each API instance.
5. All KPIs come from Microsoft Graph v1.0 or history of those reads. The Exchange configuration tabs are the exception: they read the Exchange admin API with a separate app-only token, and only after [setup](#exchange-configuration-optional). Missing consent or licensing can produce an unavailable finding or service. The Hub does not fall back to local scripts, uploaded reports or DNS.

## Render deployment

The blueprint (`render.yaml`) uses a Node web service, a static frontend and hosted PostgreSQL. No connection to an operator's computer is required.

1. Set `CLIENT_ID` and a backend-only `CLIENT_SECRET` for **one** Entra app. Alternatively, use a certificate for that app via `CLIENT_CERT_PATH` pointing to a Render Secret File. Never put a credential in a `VITE_` variable.
2. The blueprint takes `VITE_CLIENT_ID` from the API's `CLIENT_ID`. For manually configured services, set both to the same public application ID. Set `VITE_API_URL` and `BACKEND_URL` to the HTTPS API origin, and `FRONTEND_URL` to the HTTPS frontend origin. Configure `DATABASE_URL` and a persistent `STATE_SECRET` on the backend. Also set `DETAIL_REF_SECRET` (at least 32 random characters) to turn on the lists behind KPI counts; without it the app runs, but those lists show as unavailable.
3. Register the hosted SPA origin and the API's `/api/consent/callback` as the SPA and Web redirects respectively. Grant only the Graph **application** permissions needed below, assign Hub roles and complete tenant consent. Graph usage reports can redirect to a short-lived Microsoft report download; the Hub sends no Graph token to the download host.
4. Deploy both services. The first refresh ignores older mixed-source snapshots. Existing imported results are not read or deleted. Remove obsolete worker and external snapshot settings from Render. Review obsolete permissions and role assignments in Entra before revoking them; keep permissions used by native checks and the Exchange configuration.

The free API tier can sleep. Use an always-on service and durable database for continuous scheduled collection. A sleeping API cannot collect history.

## Entra app registration (once, in your home tenant)

1. Register an app with supported account types **Accounts in any organizational directory (multitenant)**.
2. Authentication: use the hosted redirects above. For optional local development add SPA redirect `http://localhost:5173` and Web redirect `http://localhost:3001/api/consent/callback`.
3. Expose an API: Application ID URI `api://<client-id>` with a scope named `access_as_user`. In the manifest, set the access token version to 2 (`requestedAccessTokenVersion`).
4. App roles (**App registrations > your app > App roles > Create app role**, allowed member types **Users/Groups**):

   | Value | Allows |
   |---|---|
   | `Hub.Reader` | Reading the Hub. Everyone needs this role |
   | `Hub.Operator` | Also editing the [ownership records](#ownership-records). It does not include `Hub.Reader`, so assign both |
   | `Hub.TraceReader` | Also the lists and lookups that show email addresses and subjects. Assign it together with `Hub.Reader` |
5. Certificates and secrets: add the chosen backend credential to the same app registration.
6. API permissions, application type, then grant admin consent in your own tenant (see [Microsoft Graph application permissions](#microsoft-graph-application-permissions) for the full matrix).
7. Before onboarding other organizations, complete publisher verification so their admins do not see an unverified-publisher warning.

## Onboarding each customer tenant

1. An authorized administrator opens the tenant consent link from `GET /api/onboarding`. The link carries a signed `state`, so the callback can only activate a tenant we issued a link for. Consent marks the tenant `active` and starts a collection.
2. In that tenant's Enterprise applications, set **Assignment required** and assign the L3 group to `Hub.Reader`. Without this, any user in the tenant could sign in and read its security data.
3. Under **Users and groups**, assign `Hub.Operator` as well to the people who maintain ownership records. Assigning a role to a group needs Entra ID P1, and nested groups are not included. A new role works after the next sign-in. A removed role stays valid until the current access token expires, usually within 60 to 90 minutes.
4. Offboarding: `npm run tenants -w backend -- revoke <tenant-id>` stops collection, refuses the tenant's users and deletes its stored item lists, Exchange configuration, ownership records and their change history. To remove the app's Exchange access as well, follow the [removal steps](docs/native-graph.md#exchange-configuration). `list` and `activate` are also available.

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

Run the probe only against a consenting test tenant. It checks baseline calls and report fields. Separate probes test [sources for planned KPIs](docs/source-probes.md).

## Database

Migrations in `backend/migrations` are idempotent and run at startup as `MIGRATE_DATABASE_URL` (or `DATABASE_URL`). Snapshot queries run in a transaction that sets `app.tenant_id`, and a row-level security policy limits each transaction to that tenant. Superusers bypass row-level security, so the Compose database does not enforce it. In production, connect the API as a restricted role and migrate as the owner:

```sql
create role hub_app login password '<strong password>';
grant select, insert, update, delete on tenants, snapshots, insight_history, detail_lists to hub_app;
grant usage on all sequences in schema public to hub_app;
```

Migration `004` grants `detail_lists` to `hub_app` when that role exists. If your restricted role has another name, grant it access before the API collects: lists are saved in the same transaction as snapshots, so a missing grant stops collection for every service that has lists.

`detail_lists` holds the items behind a KPI, including names, sign-in names, device names and, for quarantined email and malicious email in the Inbox, the sender, recipient and subject. Only the latest collection is kept, up to 5,000 items per list. A list is replaced on every collection, removed when its data can no longer be read, and deleted when the tenant is revoked. If collection stops, a list is no longer shown after 24 hours (or three collection intervals, if longer) and the scheduler deletes it on its next run.

Migration `006` adds the ownership records. It grants `hub_app` only what it needs when that role exists, so do not add these tables to the grant above. If your restricted role has another name, run this after the migration. Until then, the two ownership cards show `n/a`:

```sql
grant select, insert, update on change_records, capacity_records to <role>;
revoke insert on operator_history from <role>;
grant select, insert (tenant_id, actor_id, actor, record_type, record_key, before, after) on operator_history to <role>;
grant execute on function purge_operator_records() to <role>;
```

Migration `005` adds `service_config`, the latest Exchange configuration and its checks: up to 500 rows per section, including domain names, connector addresses and rule names. It is replaced on every collection, expires like the lists above and is deleted when the tenant is revoked. It is never part of a snapshot. The migration grants the table to `hub_app` when that role exists. For another role name, run `grant select, insert, update, delete on service_config to <role>;`. Without it, only the Exchange configuration is missing. All migrations run in name order at every start, so `005` can be added after `006`.

| Table | Contents | Kept |
|---|---|---|
| `change_records` | Owner, state and due date of a Message Center change | 90 days after the last edit, and longer while the change is in the tenant's latest Message Center list |
| `capacity_records` | Confirmed SharePoint capacity, its date, and the SharePoint license seats at that time | Until replaced |
| `operator_history` | Who changed which record and when, with the values before and after | 90 days |

If the latest Message Center list is missing or could not be read, no change record expires until it can be read again, because the Hub cannot tell which changes are still open. A long outage or a removed `ServiceMessage.Read.All` permission therefore delays this deletion. History is not affected.

Revoking a tenant deletes all three at once, whatever the list says. The app role can add history but cannot change it or choose the time of an entry. It can delete these records only through `purge_operator_records()`, which applies the rules above to the current tenant. The Hub has no page for the history; read it with SQL as the owner, after `set app.tenant_id = '<tenant-id>'`. The history protects against mistakes and ordinary Hub users, not against someone who holds the app's database credentials: that role sets the tenant and the actor of an entry, and it could mark a tenant as revoked, purge its records and activate it again. If you need evidence against that, copy the history regularly to a system that the app cannot reach. If the app connects as the table owner, the column limits do not apply either. These tables hold names, so treat them and their backups as personal data.

`backend/test/store.test.ts` checks the isolation against a real Postgres. Run it with `TEST_ADMIN_URL` set to an owner connection, `MIGRATE_DATABASE_URL` set to the same URL, and `DATABASE_URL` set to `hub_app`.

## Microsoft Graph application permissions

All permissions are **application** (app-only) unless noted. KPIs show `n/a` when consent is missing.

### Graph-only operational insights

**Enabled by default.** These features use commercial Microsoft Graph v1.0 and tenant-local history only. Existing restricted deployments must grant access to `insight_history` after migration `003`.

| Feature | Graph application permissions | Prerequisites |
|---|---|---|
| I14 primary mailbox forecasts, I06 site storage growth | `Reports.Read.All` | Fresh usage reports (within 7 days) and stable, visible identifiers |
| I02 interactive sign-in clusters | `AuditLog.Read.All`; optional `Policy.Read.ConditionalAccess` for applied policy details | Entra ID P1 or P2 |
| I07 compliance by OS/version | `DeviceManagementManagedDevices.Read.All` | Active Intune license; device match uses I02 when available |
| Intune audit context (with I07) | `DeviceManagementApps.Read.All` | Intune audit events |
| I26 mapped group sites | `Sites.Read.All` **and** `GroupMember.Read.All` or existing `Group.Read.All` in place of `GroupMember.Read.All` | Separate site consent; supported Microsoft 365 groups only |
| Defender delivery lookup | `ThreatHunting.Read.All` | Licensed Defender XDR `EmailEvents` coverage; assign operators both `Hub.Reader` and `Hub.TraceReader` on the same registration |

No mail content, hunting, site-wide or write permission is needed for I14, I06, I02 or I07. Missing permissions degrade individual findings to `Unavailable` without affecting other metrics.

### Baseline collectors

| Permission | Purpose |
|------------|---------|
| `Reports.Read.All` | User mailbox count; mailbox, SharePoint, OneDrive and Teams usage reports |
| `Team.ReadBasic.All` | Current Teams inventory; without it, the total is limited to the usage report |
| `User.Read.All` | Entra user inventory, disabled accounts and guests; license assignment failures; enabled owners and guests of teams and group sites; names in enrollment failure clusters |
| `AuditLog.Read.All` | Active users by successful sign-in (Entra ID P1/P2), Entra directory audit logs, MFA registration report and sign-in log aggregates |
| `AuditLogsQuery.Read.All` | Microsoft Purview unified audit log search on the Audit log page (or workload-scoped `AuditLogsQuery-*.Read.All`) |
| `Policy.Read.All` | Conditional Access policy list |
| `Application.Read.All` | App registration credential expiry and apps whose last valid credential is expiring |
| `IdentityRiskyUser.Read.All` | High-risk users (Entra ID P2) |
| `LicenseAssignment.Read.All` or `Organization.Read.All` | License SKUs |
| `ServiceHealth.Read.All` | Active incidents and advisories |
| `ServiceMessage.Read.All` | Message center action-required; unassigned upcoming Teams changes |
| `SecurityIncident.Read.All` | Defender XDR open incidents |
| `SecurityAlert.Read.All` | Unresolved Purview DLP and Defender for Office 365 alerts |
| `ThreatHunting.Read.All` | Defender email threat KPIs (`SPAM`, `HSPM`, `PHISH`, `HPHISH`, `MALWARE`, `SPOOF`) emails last seen in quarantine and potential malicious inbox exposure, via `EmailEvents` |
| `DeviceManagementManagedDevices.Read.All` | Intune compliance counts and samples; enrollment failure clusters |
| `DeviceManagementServiceConfig.Read.All` | Apple push certificate (APNS) |
| `Group.Read.All` | Team owner checks, group sites without an owner, resilient ownership and dormant workspaces with guests |
| `Member.Read.Hidden` (optional) | Guests in groups with hidden membership. Without it, an inactive workspace of this kind shows as unknown |
| `AppCatalog.Read.All` | Custom Teams apps awaiting approval |
| `eDiscovery.Read.All` | eDiscovery cases |
| `SharePointTenantSettings.Read.All` | Tenant external sharing level |
| `Sites.Read.All` | Real-time SharePoint site inventory (`GET /sites/getAllSites`); without it, falls back to the usage report |

### Exchange configuration (optional)

The **Configuration** and **Security findings** tabs on the Exchange page read six sets of settings from the Exchange admin API. They need one application permission outside Microsoft Graph, **Office 365 Exchange Online > `Exchange.ManageAsApp`**, and a read-only Exchange role. Without them the tabs show **Not configured** and everything else works as before. See [setup, limits and removal](docs/native-graph.md#exchange-configuration).

### Item details

Select a KPI count on a service page to see the items behind it. Counts that are zero or `n/a`, storage totals and tenant settings do not open. Neither does **Total user mailboxes**, because Microsoft counts it in a different report from the one that names mailboxes.

Lists are saved during collection with the permissions the KPIs already use. Anyone with `Hub.Reader` can open them, except **Emails last seen in quarantine** and **Potential malicious inbox exposure**, which also need `Hub.TraceReader`. Opening an item reads its other sections live. A missing permission affects only its own section.

| Item | Permission for the live sections |
|------------|---------|
| User | `User.Read.All` (account, groups and roles), `Group.Read.All` (group names), `UserAuthenticationMethod.Read.All` ([registered methods](https://learn.microsoft.com/graph/api/authentication-list-methods?view=graph-rest-1.0): types only, never phone numbers, addresses or key IDs) |
| Mailbox | `User.Read.All` (account), `MailboxSettings.Read` ([mailbox settings](https://learn.microsoft.com/graph/api/user-get-mailboxsettings?view=graph-rest-1.0): type, time zone and whether automatic replies are on, never their text) |
| OneDrive account | `User.Read.All` (account), `Files.Read.All` or `Sites.Read.All` (current storage) |
| SharePoint site | `Sites.Read.All` |
| Team | `Group.Read.All` and `User.Read.All` (settings and owners) |
| Device | `DeviceManagementManagedDevices.Read.All`; serial number, IMEI and phone number are never requested |
| Incident, alert, eDiscovery case | `SecurityIncident.Read.All`, `SecurityAlert.Read.All`, `eDiscovery.Read.All` |
| App credential | `Application.Read.All` (app owners) |

`UserAuthenticationMethod.Read.All` and `MailboxSettings.Read` are used only here.

Some lists can cover only part of the tenant, and the panel says so when a limit is reached: incidents, Defender for Office 365 alerts and DLP alerts are read up to the newest 5,000 unresolved items each, and team ownership is checked for up to 5,000 teams. At the limit a count shows a minimum such as `5000+`, and a part of the queue with no matches shows `n/a`.
Microsoft 365 [hides names in usage reports by default](https://learn.microsoft.com/microsoft-365/admin/activity-reports/activity-reports). Mailboxes and OneDrive accounts then appear as "Concealed mailbox 1" and so on, without live sections. To show names, a Global Administrator can turn the setting off under **Settings > Org settings > Services > Reports**.

### Ownership records

Two cards combine collected data with what operators enter. The records are stored only in the Hub's database. Nothing is written to Microsoft 365, and no extra Graph permission is needed.

| Card | Page | Operators enter | Permission for the collected part |
|---|---|---|---|
| Unassigned upcoming changes | Health | Owner, state and due date of a Teams change | `ServiceMessage.Read.All` |
| SharePoint storage runway | SharePoint Online | Total storage from the SharePoint admin center | `Reports.Read.All`; `LicenseAssignment.Read.All` or `Organization.Read.All` to notice license changes |

Select the card to see and edit the records. The API checks `Hub.Operator` on every save; readers see the same data without the form. Cards update right after a save. If someone else saved first, the Hub refuses the save and offers the latest values. Thresholds and limits are in the [insights guide](docs/graph-insights.md#ownership-kpis).

### Service overview

These 11 metrics run on the normal service refresh. Grant the relevant Microsoft Graph **application** permissions above with admin consent on the existing Entra app. After deploying both services, refresh the four service pages to replace cached snapshots.

- **Exchange Online:** Total user mailboxes is the newest daily `Total` in [mailbox usage counts](https://learn.microsoft.com/graph/api/reportroot-getmailboxusagemailboxcounts?view=graph-rest-1.0) (`D7`), not the sum of the week or an inventory of all mailbox types.
- **SharePoint Online:** Total, active and inactive sites use real-time [GET /sites/getAllSites](https://learn.microsoft.com/graph/api/site-getallsites?view=graph-rest-1.0) (`Sites.Read.All`, excluding personal OneDrive sites) merged with the [site usage report](https://learn.microsoft.com/graph/api/reportroot-getsharepointsiteusagedetail?view=graph-rest-1.0) (`D180`) when available, or live `lastModifiedDateTime` if the report is delayed. Without `Sites.Read.All`, falls back to non-deleted rows in the usage report.
- **Teams:** Total teams comes from [the current team list](https://learn.microsoft.com/graph/api/teams-list?view=graph-rest-1.0). Active and inactive counts use matching team IDs in the [team activity report](https://learn.microsoft.com/graph/api/reportroot-getteamsteamactivitydetail?view=graph-rest-1.0) (`D180`). Hidden or unmatched IDs have unknown activity. If the list is unavailable, the overview identifies the report-only scope. If only the report is unavailable, the inventory total remains available.
- **Entra ID:** Total, active, disabled and guest users come from [the user list](https://learn.microsoft.com/graph/api/user-list?view=graph-rest-1.0). The total includes guests and shows the enabled count separately. Active means enabled with a successful interactive or non-interactive sign-in during the selected interval (`signInActivity.lastSuccessfulSignInDateTime`). Guests can be active or disabled. If sign-in access is denied, the collector retries the directory read without activity.

Choose **30, 90 (default) or 180 days** on the service page without another Graph request. Teams and SharePoint use calendar dates ending on the report refresh date; Entra uses elapsed time at collection. Missing or invalid dates are unknown, not inactive. Activity counts can therefore add up to less than the total. Unavailable measurements and reports over 7 days old show `n/a` at collection. The selector only changes the overview, not fixed-window detail tables or configuration checks.

### Configuration checks (native Graph)

**Enabled by default** and grouped by service on the **Configuration checks** page. See the [feature and application permission matrix](docs/native-graph.md) for required read-only permissions. Each check shows an action, any related records, check ID, and related Maester test references. When the [Exchange configuration](#exchange-configuration-optional) is set up, its three checks are on this page too, with a link to the details on the Exchange page. The Hub does not run Maester, accept test uploads, or grant itself permissions.

Runbook detail: [docs/service-insights-matrix.md](docs/service-insights-matrix.md) and [docs/maester-alignment.md](docs/maester-alignment.md).

## Status and next steps

- Every service in the nav has a collector. Edit `backend/src/collectors` and register changes in `collectors/index.ts`.
- Teams: [per-team v1.0 activity CSV](https://learn.microsoft.com/graph/api/reportroot-getteamsteamactivitydetail?view=graph-rest-1.0); owner checks cover up to 5,000 visible team IDs.
- Purview covers DLP alerts and eDiscovery cases. SharePoint reports site allocations. Graph v1.0 does not provide the tenant's total storage, so an operator confirms it. I26 checks mapped group owners and leaves teams to the Teams page.
- Exchange reports mailbox capacity. Optional checks cover shared mailbox sign-in, inbox forwarding, observed message overrides and Defender delivery actions. These are not Exchange message traces. The optional Exchange configuration reads connectors, transport rules and remote domains, but not outbound spam policies.
- Usage reports lag by 24 to 48 hours and show hashed names when the tenant conceals user names in the Microsoft 365 admin center.
- In-flight collection and refresh cooldowns are tracked in memory per instance. The advisory lock keeps scheduled cycles to one instance, but run a single API instance until those move to the database.
