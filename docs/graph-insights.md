# Graph-only insights: validation and rollout

The five scheduled operational insights appear on Overview and their service pages. Delivery lookup is on Exchange Online for authorized operators only. For the separate Configuration & Risk section using the same `GRAPH_INSIGHTS` map see [native checks and application permissions](native-graph.md). A missing, incomplete, delayed or warming source is not a measured zero. Look at the source time, coverage, confidence and next step before acting.

## Enable one feature at a time

1. Use a separate, consenting commercial test tenant and a staging database. Review the [application permissions](../README.md#graph-only-operational-insights) and licenses for the specific feature. Use app-only access to `https://graph.microsoft.com/v1.0`. Do not use Graph Explorer's delegated results as proof of application access. Administrative consent covers permissions configured for the registration, not just the feature IDs in this setting. Keep optional permissions off shared registrations where broader consent is inappropriate.
2. Run migrations as the owner. For an existing restricted role, run `GRANT SELECT, INSERT, UPDATE, DELETE ON insight_history TO hub_app;` after migration 003 and before starting collection. Use a nonsuperuser without `BYPASSRLS` at runtime. Set `RETENTION_DAYS` to at least 30 for the full baseline. Keep `COLLECT_MINUTES` at 30 or less for overlapping sign-in windows; a 15-minute window does **not** imply a 15-minute detection time.
3. Verify each endpoint below with the application's test-tenant identity first. Check report headers, concealed or duplicate IDs, licenses, complete paging, throttling and access denial. Then enable only that tenant and feature in staging. For example, set this backend environment value, substituting the tenant ID:

   ```dotenv
   GRAPH_INSIGHTS='{"11111111-1111-1111-1111-111111111111":["I14","I06"]}'
   ```

   In a hosting dashboard, enter the JSON object without the outer shell quotes. Restart the API and refresh the affected service. Add `I02`, `I07` or `I26` individually after validation. `intuneAudit` supplements I07. Defender lookup requires both `I15` and `defenderDelivery`. Omitted tenants have no new features. Remove a flag and restart to disable it; `GRAPH_INSIGHTS={}` disables all six. Revoke unnecessary permissions separately in Entra.
4. Compare displayed calculations with later Graph observations before production rollout. Exercise missing pages, consent denial, licensing gaps, malformed rows, delayed dates and repeated polls in staging or with fixtures. Check that failures do not become a healthy zero or fall back to another feed. If coverage is unreliable, leave the feature off. `npm test` uses fixtures; the Postgres isolation test additionally needs the three database URLs documented in the README.

## What to validate

- **I14 — Primary mailboxes.** [Mailbox usage detail](https://learn.microsoft.com/graph/api/reportroot-getmailboxusagedetail?view=graph-rest-1.0), `GET /reports/getMailboxUsageDetail(period='D30')`. Compare used bytes to the issue-warning, prohibit-send and prohibit-send/receive quotas, not archive limits. **Mailboxes approaching enforced limits** counts a send limit within 7 days or a receive limit within 3 days, or either one reached. Days count from collection, so the age of the report is subtracted. It is critical when a limit is reached or the receive limit is within 3 days. A zero needs an evaluation of every mailbox, so it shows **Building history** while a mailbox has fewer than ten dates, including dates stored before the receive limit was. The 30-day forecast stays in the insight. Check the estimates against later refreshes. A changed UPN or creation date starts a different series. Do not de-obfuscate reports.
- **I06 — Site growth.** [Site usage detail](https://learn.microsoft.com/graph/api/reportroot-getsharepointsiteusagedetail?view=graph-rest-1.0), `GET /reports/getSharePointSiteUsageDetail(period='D180')`. Compare by site ID, not owner. Verify growth and used/allocated percentage against a positive allocation. An allocation is not necessarily an enforced limit and says nothing about the remaining tenant pool.
- **I02 — Interactive failures.** [Sign-ins](https://learn.microsoft.com/graph/api/signin-list?view=graph-rest-1.0), `GET /auditLogs/signIns`. The enabled collector replaces the 500-event sample. Each poll rebuilds four closed UTC quarters, holding back one quarter for ingestion. Verify deduplication by sign-in ID, exclusion of ordinary prompts and collapse of repeated failed attempts by user/app/error within a quarter. An eligible pair needs at least 100 attempts per app in each consecutive quarter. Compare each app/error rate to eligible windows in that UTC hour on all 28 prior dates. A cluster requires at least 10 distinct affected users and at least twice the baseline rate in both windows. Missing applied policies mean unknown, not a policy diagnosis. Low-volume apps may never qualify, so a separate card shows how many apps had enough sign-ins. Trailing quarters without events are stored as polled, not as measured.
- **I07 — Compliance.** [Managed devices](https://learn.microsoft.com/graph/api/intune-devices-manageddevice-list?view=graph-rest-1.0), `GET /deviceManagement/managedDevices`. Compare successive snapshots within 24 hours. Verify at least 30 devices with known compliance synced in the past 24 hours in the same OS/version in both snapshots. Flag drops of at least 10 percentage points. Review excluded stale, unknown and ungrouped counts. Where I02 is available, match the `azureADDeviceId` of every non-compliant device, whenever it last synced, with sign-in `deviceDetail.deviceId` for observed Conditional Access failures. The 24-hour window ends with the last closed quarter that has an event, at most one hour back. A quiet quarter counts as covered only when it is read together with, or again after, a later event. A zero needs all 96 quarters and an Entra device ID on every non-compliant device. An event that reaches Graph over an hour late, after newer events have already arrived, can still be missed. Optional [audit events](https://learn.microsoft.com/graph/api/intune-auditing-auditevent-list?view=graph-rest-1.0), `GET /deviceManagement/auditEvents`, count successful changes between snapshots. Neither context proves deployment or causation.
- **I26 — Group-connected sites.** Check [Microsoft 365 groups](https://learn.microsoft.com/graph/api/group-list?view=graph-rest-1.0) with `GET /groups`, [root sites](https://learn.microsoft.com/graph/api/site-get?view=graph-rest-1.0) with `GET /groups/{id}/sites/root` and [owners](https://learn.microsoft.com/graph/api/group-list-owners?view=graph-rest-1.0) with `GET /groups/{id}/owners`. Only supported, mapped groups with complete owner responses qualify. Compare a user on a later page, a group with no visible user owner and an unmapped group. Groups with a team are excluded, because the Teams page reports their owners. All sites without an owner are kept in a paged list, not in the snapshot. Denied site access must yield no site list. This cannot establish enabled-owner status, site criticality, site admins or service-principal ownership.

For I14/I06, `D30` and `D180` are report periods, not historical storage series. Store measurements for all usable objects before ranking eight for display. Repeated refresh dates replace a point. Require ten distinct dates in fourteen and stable thresholds for an estimate. Use the median of byte differences divided by elapsed days, including zero and negative intervals; project only positive growth. Review thresholds already reached or estimated within 30 days: from collection for I14, from the report date for I06. Reject reports older than 7 days. The estimates are not outage dates.

## KPIs confirmed over time

These cards are always collected. They show `n/a` with a reason when a source is denied, incomplete, stale or still building history.

- **Workspaces without resilient ownership.** An owner counts when it is an enabled user that is not a guest. No such owner is reported after checks at least 24 hours apart, and a single one after 7 days. More than 3 days without a successful read of a workspace starts its period again; a shorter failure does not. The Teams page covers teams and the SharePoint page covers other group sites, so each workspace appears once. Once every ownerless workspace is confirmed here and this card may warn, the older ownerless cards become informational. During [calibration](#calibration) they keep their warning.
- **Dormant workspaces with guests.** The last activity is the latest of the Teams report, the SharePoint `D180` report and the site's last modified date. At least 90 days of inactivity and a current direct guest are needed in checks a week apart (critical from 180 days). More than 14 days without a successful read starts again. Both age limits count to the report date. A workspace with an unknown date counts as unknown, not as inactive. Guests in nested groups are not counted.
- **Enrollment failure clusters.** [Troubleshooting events](https://learn.microsoft.com/graph/api/intune-troubleshooting-enrollmenttroubleshootingevent-list?view=graph-rest-1.0), `GET /deviceManagement/troubleshootingEvents`, grouped by platform and `failureCategory`. Microsoft does not document how long events are kept, so daily user counts are stored. A group of 5 or more users is judged only with at least 10 of the previous 14 days. Events without a user ID are not counted. If they could form a cluster, the card shows `n/a`, or a minimum such as `1+` when another cluster is confirmed.

The other new cards need no history:

- **License assignment failures** uses `licenseAssignmentStates` and its last update time. The Hub does not track which products are critical, so only the five-user rule applies.
- **Apps approaching credential expiry** follows overlapping credentials of an app registration to the date it runs out. If an unreadable date hides whether an app has a newer credential, **App credentials expiring in 30 days** warns about the one that is known to expire. Federated credentials and credentials on enterprise apps are not checked.
- **Potential malicious inbox exposure** reads [EmailEvents](https://learn.microsoft.com/defender-xdr/advanced-hunting-emailevents-table) with fixed queries. Without inbound mail in 24 hours the card shows `n/a`, because an unlicensed tenant can return an empty table. Messages with the **Phishing simulation** organization policy are left out. Microsoft's own attack simulation messages may not carry that value, and mail to a SecOps mailbox is not excluded.

## Calibration

Some new KPIs do not warn until someone has reviewed their false positives. They show their value and list as usual. When the rule would warn, the chip says **Calibrating**, and the tooltip and the list say what it would be. Such a card never shows Healthy, and a page or Overview with one does not say that all is well. A card with `n/a` keeps its reason.

The list is `KPIS_IN_CALIBRATION` in `shared/src/calibration.ts`:

| KPI | Calibrate for at least | Review |
|---|---|---|
| License assignment failures | 14 days | Did groups of five users need action, or did they clear on their own? |
| Workspaces without resilient ownership | 14 days | Are the listed owners really missing or disabled? Are single-owner workspaces accepted by policy? |
| Dormant workspaces with guests | 28 days | Were listed workspaces in use in a way the reports do not show? Are seasonal projects or holds listed? |
| Enrollment failure clusters | 28 days, because it compares with a 14-day baseline | Was each cluster a real incident, or a rollout or test? |
| Unassigned upcoming changes | 14 days | Do the changes need an owner in this organization? Is the 14-day limit right? |
| SharePoint storage runway | 28 days, because it needs 21 report dates in 28 days | Does the total match the admin center? Did one-off uploads cause a warning? |

To enable a warning:

1. Wait for the minimum period with complete data. Time with `n/a` does not count.
2. Go through the list with the service owner. Note which items were false positives and change the threshold first if there are too many.
3. Remove the KPI's line from `KPIS_IN_CALIBRATION` and deploy. The Hub never does this on its own.

**Unassigned upcoming changes** and **SharePoint storage runway** change when the page is next read, the others with the next collection. Each older card hands over its warning at the same moment, so none is lost in between.

**Apps approaching credential expiry** and **Potential malicious inbox exposure** are not calibrated. They report facts, and silence could hide an outage or a threat.

## Ownership KPIs

Operators with `Hub.Operator` enter part of this data. See [ownership records](../README.md#ownership-records) for roles and storage.

- **Unassigned upcoming changes** covers Message Center posts for Microsoft Teams with an action-by date.
  - A change counts when it has no owner, is not marked as done, and is due within 14 days or up to 30 days overdue. It is critical when due within 3 days or overdue.
  - An owner needs at least one letter or number. Hidden characters are refused, except those that some scripts need.
  - The earlier of Microsoft's date and the operator's date applies, so an operator can bring a deadline forward but not hide it. Both dates stay visible. Dates are UTC calendar days, and an operator's date lasts until the end of that day.
  - **Done** removes a change from the count, with or without an owner. It stays in the list.
  - The **Message center changes needing action** card still counts these changes. It warns about all of them during [calibration](#calibration).
  - Once this card may warn, the older card still warns about other services, and about Teams changes without an owner that are due in more than 14 days. If the records cannot be read, it warns about all changes again.
  - A Teams change with an owner, or marked as done, then stops warning on both cards, also when the change affects other services. Its record covers the whole change. Posts without a readable action-by date never counted on either card.
- **SharePoint storage runway** compares the storage used by all sites with the total that an operator confirmed.
  - It warns below 90 days or 10% free, and is critical below 30 days or 5% free. The two newest usage report dates, at most 7 days apart, must both pass a limit, and the milder result applies. Until then the card says **Not confirmed yet**. Microsoft publishes one report a day, so a repeated refresh is not a second check.
  - Growth is the highest of three rates: the median daily change over 28 days, the average over those 28 days, and the average over the last 7 days. The median alone would miss bursts and growth that began recently. At least 21 report dates are needed.
  - A one-off upload therefore counts as growth: fully for a week, then as part of the 28-day average, then no longer. It can cause a warning in that time. When a typical day shows no growth but the averages do, the card says **Uneven growth** and is never Healthy.
  - Days count from today, so the age of the report is subtracted. Without positive growth there is no runway, and only the percentage applies. With fewer than 21 dates, a percentage below the limit still warns; otherwise the card shows `n/a`.
  - 1 TB is 1,024 GB. Used storage is the sum of non-deleted sites in the usage report, without OneDrive. It can differ from the SharePoint admin center, so compare the two when confirming.
  - When the total must be confirmed again, the card shows no number. If space was already low against the earlier total, the warning stays, as **Low space, confirm again**.
  - The card shows `n/a` without a confirmed total, 90 days after the confirmation, or when the SharePoint products or their seats differ from those at confirmation. Any seat change asks again, even if it does not change storage. If licenses cannot be read, the card is never Healthy.
  - Both panels use the age limit of the cards, two collection intervals. After that they show the reason instead of data, and changes cannot be edited until the service is refreshed. Confirming the storage total stays possible.
  - Set `RETENTION_DAYS` to at least 30, or the history stays too short.

## I15 — Defender delivery lookup

Use `ThreatHunting.Read.All` (application) on the existing Hub registration. Define `Hub.TraceReader` as a **users/groups** app role on that same registration. Assign it and `Hub.Reader` only to authorized operators and acquire a fresh Hub token. Enable `["I15","defenderDelivery"]` for the tenant. Neither flag alone authorizes a lookup. Confirm an ordinary reader cannot see the form or use `POST /api/delivery`.

Use the exact Internet Message-ID (including brackets when present), recipient and a window of up to 24 hours in the past 30 days. The UI converts local times to UTC. A fixed [Graph hunting query](https://learn.microsoft.com/graph/api/security-security-runhuntingquery?view=graph-rest-1.0) reads [EmailEvents](https://learn.microsoft.com/defender-xdr/advanced-hunting-emailevents-table) and returns the action and timestamp only for a unique match. Missing coverage is not proof of nondelivery. This is not an Exchange trace, mailbox location or current quarantine state. The [trace API requires separate provisioning](https://learn.microsoft.com/graph/api/resources/exchangemessagetrace?view=graph-rest-1.0#prerequisites) and is not called.

Test missing, ambiguous and denied results separately. Lookups share a per-tenant cooldown on each API instance (`REFRESH_COOLDOWN_SECONDS`). The Hub does not persist lookup inputs, subjects or results. Keep request bodies out of proxy logs.

## Data handling and limits

Tenant-scoped `insight_history` holds pseudonymous capacity keys and measurements, pseudonymous start dates for ownership and dormancy, daily enrollment failure counts, the daily SharePoint storage total, per-app window counts, OS/version counts and short-lived pseudonymous device matches. Active-tenant pruning caps history at 30 days and device-match and polled-quarter buckets at two days, or less if configured. Normal service snapshots, including displayed rows, follow `RETENTION_DAYS`; treat them as sensitive. Owner names are only in the ownership tables, never in snapshots or `insight_history`. Disabling collection is not deletion.

Graph collection rejects failed or repeated pages and lists exceeding 200 pages. Throttling can delay results. Overview checks stored evidence again at read time and suppresses expired findings. No estimate is provided for OneDrive sync errors, Office security patch coverage or Teams Rooms readiness: the available v1.0 signals do not establish those outcomes.
