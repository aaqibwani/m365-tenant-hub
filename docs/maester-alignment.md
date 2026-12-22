# Maester alignment

[Maester](https://maester.dev/docs/tests) validates M365 **configuration posture** (pass/fail per test ID). [Maester Cloud](https://maester.cloud/docs) stores uploaded runs for portfolio drift; it does not connect to your tenant.

Tenant Hub focuses on **operational** signals (usage, traces, sign-ins, stale alerts) and optional **Maester ingest** for baseline context.

## How Maester finds issues

1. Tests declare product, severity, and required connections (Graph, Exchange Online, SCC, …).
2. `Invoke-Maester` runs only connected services; each test returns true/false with remediation in `Test.<ID>.md`.
3. Suites: `maester` / `xspm` (~310+ checks), `cisa` (SCuBA), `orca` (Defender for Office 365), plus CIS/EIDSCA as documented on [Choosing a baseline](https://maester.dev/docs/choosing-a-baseline).

## Ticket prevention map (representative)

| Maester examples | If failing, expect tickets about | Hub coverage |
|------------------|-----------------------------------|--------------|
| MT.1006–MT.1010, MT.1033 | Sign-in / legacy auth | CA posture KPIs (Graph); sign-in aggregates |
| MT.1182 | Spoofing / deliverability | DNS DMARC table (not full “mature policy” rule) |
| ORCA.118.*, ORCA.124 | Phishing / allow-list | Needs EXO/SCC worker; XDR incidents only today |
| MT.1042–MT.1048 | Teams meeting join / lobby | Not in hub yet (Teams policy Graph TBD) |
| MT.1092–MT.1098 | iOS/Android enrollment | APNS + token KPIs partial |
| MT.1172–MT.1176 | DLP / audit / Copilot | DLP alerts partial |
| CISA.MS.SECURITYSUITE.* | Blocked mail / malware | SCC worker scoped |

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

## Graph-only subset in collectors

Without full Maester, the hub implements a small Graph-only subset aligned with MT checks:
- Conditional Access presence flags (admin MFA, block legacy auth) when `Policy.Read.ConditionalAccess` is granted.
- DMARC enforcement counts (overlaps MT.1182 partially).

Full ORCA/CISA mail security policies require the Exchange / SCC workers described in `backend/workers/scc/README.md`.