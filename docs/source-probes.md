# Source probes for planned feeds

Each probe tests whether one Microsoft source can feed a planned KPI. Probes only read: they create, change and release nothing in Microsoft 365. Run them one at a time, against a tenant whose owner agreed. No option runs them all, and the normal probe and `--exchange` do not include them.

```powershell
npm run probe -w backend -- <tenant-id> --mail-delivery
npm run probe -w backend -- <tenant-id> --quarantine-requests
npm run probe -w backend -- <tenant-id> --policy-deployment
npm run probe -w backend -- <tenant-id> --direct-routing
npm run probe -w backend -- <tenant-id> --audio-quality --acknowledge-organization-wide-call-records
```

**Keep the `--` before the tenant ID.** Without it, npm takes the flag for itself and the full baseline probe runs instead. npm first prints the command it runs, on a line that starts with `> tsx`. Check that this line contains the probe's flag. npm may show the tenant ID on it as `***`. If the flag is missing, press Ctrl+C and do not share the output.

Permissions are **application** permissions with admin consent. Add only the one you are about to test. A refusal straight after consent is not final; run the probe again later.

| Probe | Permission | Setup first | A pass means |
|---|---|---|---|
| Mail delivery | [`ExchangeMessageTrace.Read.All`](https://learn.microsoft.com/graph/api/messagetracingroot-list-messagetraces?view=graph-rest-1.0) | An administrator creates [Microsoft's service principal](https://learn.microsoft.com/exchange/monitoring/trace-an-email-message/graph-api-message-trace) `8bd644d1-64a1-4d4b-ae52-2e0cbf64e373`. It can take several hours to work, with HTTP 401 until then | At least 90% of sampled traces have a known status, a date in the window and a recipient |
| Quarantine requests | `Exchange.ManageAsApp` plus a role that allows `Get-QuarantineMessage` | See [Quarantine role](#quarantine-role). Create one test release request | At least 90% of waiting requests have a status, a plausible expiry and a plausible time in a field that looks like the request time |
| Policy deployment | [`DeviceManagementConfiguration.Read.All`](https://learn.microsoft.com/graph/api/intune-reporting-devicemanagementreports-getconfigurationpolicynoncompliancesummaryreport?view=graph-rest-1.0) | Active Intune license, one assigned Settings Catalog policy and one assigned device configuration profile. Remove Intune write permissions | Every assigned Settings Catalog policy and at least 90% of device configuration profiles in the sample are in the report, all with error and conflict counts |
| Direct Routing | `CallRecord-PstnCalls.Read.All` first | Direct Routing in use. Do not grant `CallRecords.Read.All` yet | At least 90% of sampled calls have a SIP code, trunk, call type, result and invite time. Whenever the log can be read, the last line names the permission held |
| Audio quality | [`CallRecords.Read.All`](https://learn.microsoft.com/graph/api/callrecords-cloudcommunications-list-callrecords?view=graph-rest-1.0) | Explicit approval: it exposes every call and meeting in the organization, including participants and IP addresses | At least 50% of audio streams in up to three calls have a readable average jitter. The share is lower because Microsoft says that stream values [can be missing](https://learn.microsoft.com/graph/callrecords-api-faq) |

**Direct Routing permission.** Microsoft's [API page](https://learn.microsoft.com/graph/api/callrecords-callrecord-getdirectroutingcalls?view=graph-rest-1.0) lists only `CallRecords.Read.All`, but the [permissions reference](https://learn.microsoft.com/graph/permissions-reference) says that `CallRecord-PstnCalls.Read.All` covers Direct Routing logs. Try the broader permission only if the narrow one is still denied on a later run.

**Policy report.** The probe uses a `POST` that returns the report directly and creates no job. It does not use Intune report exports: creating an [export job](https://learn.microsoft.com/graph/api/intune-reporting-devicemanagementexportjob-create?view=graph-rest-1.0) needs a write permission. The Settings Catalog list is available only in Graph [beta](https://learn.microsoft.com/graph/api/intune-deviceconfigv2-devicemanagementconfigurationpolicy-list?view=graph-rest-beta), and the probe uses it only to check coverage.

The report also accepts `DeviceManagementManagedDevices.Read.All`, which the Hub already holds, and `DeviceManagementApps.Read.All`. A pass therefore does not show which permission opened the report. `DeviceManagementConfiguration.Read.All` is still needed for the two policy lists.

The profile list does not say which device configuration profiles are assigned, and unassigned ones may be missing from the report. If fewer than 90% are found, the result is `INCONCLUSIVE`, because the probe cannot tell an unassigned profile from one that the report does not cover. Compare the counts with the assigned profiles in Intune.

## Quarantine role

What Microsoft documents:

- The **Security Reader** and **Global Reader** roles in Microsoft Entra give [read-only access to quarantine](https://learn.microsoft.com/defender-office-365/quarantine-admin-manage-messages-files). They can also **preview and download** quarantined messages, so the app could read message content. The probe never does.
- Both roles are [supported for app-only access](https://learn.microsoft.com/powershell/exchange/app-only-auth-powershell-v2?view=exchange-ps) to Exchange Online PowerShell.
- Managing quarantine through Exchange Online permissions [ended in February 2023](https://learn.microsoft.com/defender-office-365/quarantine-admin-manage-messages-files). Do not expect an Exchange role group to be enough.

What is uncertain, and what the probe tests:

- Whether Security Reader lets an app run `Get-QuarantineMessage` through the Hub's Exchange route. The route is a beta REST endpoint, not the PowerShell module.
- Whether a narrower role works. Microsoft names none for an app.
- Whether a request time is returned. Microsoft does not document the output fields, so the probe checks a short list of likely names. If it finds one, confirm in PowerShell that it holds the request time before building on it.

Steps:

1. Run the probe with the app's current Exchange role first. `MISSING ROLE` or `REJECTED` is the expected result. If it can read quarantine, no wider role is needed.
2. If it is refused, get approval for the wider access, including message content and security data outside Exchange. Then assign the Microsoft Entra role **Security Reader** to the app's enterprise application in that tenant, and run the probe again later. Make the assignment active: roles assigned through Privileged Identity Management are [not supported in quarantine](https://learn.microsoft.com/defender-office-365/quarantine-admin-manage-messages-files).
3. Remove the role after the test unless the feed is approved.

Do not use Quarantine Administrator, Security Administrator, Organization Management or Global Administrator: they can release messages.

## Results

The last line of the probe is one of these. The exit code is 1 for `FAIL`, otherwise 0.

- `PASS`: the source works for the KPI in this sample.
- `INCONCLUSIVE`: access works, but the sample was empty, had too few usable values or did not prove everything. The line gives the reason. `FIRST PAGE EMPTY` means that more pages exist, not that there is no data. A warning from Exchange also gives this result, because rows can be missing.
- `FAIL`: the line says whether the cause is a missing permission or role, a missing license or service, incomplete setup, throttling or something else. When Microsoft's reply does not show the cause, the line lists the possible ones.

**Send back only the lines from the probe's title, such as `mail delivery`, to its `PASS`, `INCONCLUSIVE` or `FAIL` line.** Do not copy the lines around them: npm usually masks the tenant ID as `***`, but do not rely on it, and it can print a local path with your username. Add which permissions or roles you assigned, and whether the tenant uses the service.

Those lines have only fixed text, status codes, counts, ages and field names from a fixed list. Other field names are counted, not shown, because a service could use data as a name.

Each probe makes at most five calls, reads one page per call and does not retry.

## If a feed is rejected

1. Remove the permission from the app registration. In **every** tenant that consented, also revoke it under **Enterprise applications > the Hub > Permissions**; removing it from the registration does not revoke consent.
2. Mail delivery: delete the Microsoft service principal if nothing else uses the message trace API.
3. Quarantine: remove the Security Reader assignment from the app. Keep `Exchange.ManageAsApp` and the app's Exchange role if the Exchange configuration page uses them.
4. Run the probe again later. It should report `MISSING PERMISSION`, or `MISSING ROLE` or `REJECTED` for quarantine.
