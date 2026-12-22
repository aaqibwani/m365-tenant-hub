# Maester alignment

[Maester](https://maester.dev/docs/tests) validates M365 **configuration posture** (pass/fail per test ID). [Maester Cloud](https://maester.cloud/docs) stores uploaded runs for portfolio drift; it does not connect to your tenant.

Tenant Hub separates operational signals, [native Graph configuration and risk insights](native-graph.md), [optional Exchange configuration observations](exchange-configuration.md), and **Maester ingest**. Only the last source supplies Maester pass and fail counts.

## How Maester finds issues

1. Tests declare product, severity, and required connections (Graph, Exchange Online, SCC, …).
2. `Invoke-Maester` runs only connected services; each test returns true/false with remediation in `Test.<ID>.md`.
3. Suites: `maester` / `xspm` (~310+ checks), `cisa` (SCuBA), `orca` (Defender for Office 365), plus CIS/EIDSCA as documented on [Choosing a baseline](https://maester.dev/docs/choosing-a-baseline).

## Ticket prevention map (representative)

| Maester examples | If failing, expect tickets about | Hub coverage |
|------------------|-----------------------------------|--------------|
| MT.1006–MT.1010, MT.1033 | Sign-in / legacy auth | CA posture KPIs (Graph); sign-in aggregates |
| MT.1182 | Spoofing / deliverability | DNS DMARC table (not full “mature policy” rule) |
| ORCA.118.1, ORCA.124 | Phishing / allow-list | Exchange configuration: sender domain exceptions and Safe Attachments settings |
| MT.1043, CIS.M365.6.2.2 | Spam filtering bypass | SCL −1 rules, sender domains and enforcement state |
| MT.1092–MT.1098 | iOS/Android enrollment | APNS + token KPIs partial |
| MT.1172–MT.1176 | DLP / audit / Copilot | DLP alerts partial |
| CISA.MS.SECURITYSUITE.8.1, 8.2 | Unexpected spam delivery | Exchange configuration: IP allow lists and safe-list switch |

## Ingesting results into the hub

From a pipeline that already runs Maester:

```powershell
Invoke-Maester -OutputPath ./out
# POST ./out/TestResults.json to the hub API (see below)
```

**API:** `POST /api/maester` with JSON body = Maester `TestResults.json` root object. Requires `Hub.Reader` and active tenant.

The hub stores the latest run per tenant and surfaces on Overview:
- Posture % (pass / (pass + fail))
- Failing control count
- Top failed high-severity tests (title + test ID)

Product names in results are mapped to hub services where possible (Entra → `entra`, Defender → `defender`, etc.).

## Mail configuration boundaries

`sharedSignIn` joins Graph mailbox purpose and account status. `inboxForwarding` observes enabled inbox rules; `mailOverrides` summarizes Defender message evidence. Neither establishes a CIS.M365.6.2.1 pass or reports what a transport rule is configured to do.

With `EXCHANGE_CONFIG_SOURCES` enabled, the Hub compares enforced redirect destinations against accepted domains and checks outbound forwarding modes (CIS.M365.6.2.1). It distinguishes SCL −1 rules (MT.1043) from the subset with `SenderDomainIs` (CIS.M365.6.2.2), and counts connection filter IP exceptions (CISA.MS.SECURITYSUITE.8.1). The worker and snapshot reader use the same checks where evidence permits. Neither measures effective mail delivery or executes Maester. DNS observations are separate.