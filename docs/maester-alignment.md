# Maester references and Graph coverage

The Hub links to related [Maester tests](https://maester.dev/docs/tests) for context. It does not run those tests, ingest results or calculate a Maester score. The source for every KPI is Microsoft Graph through the Hub's Entra registration. Three Exchange checks use the optional [Exchange configuration](native-graph.md#exchange-configuration) instead. See the [feature and permission matrix](native-graph.md).

## Exchange boundaries

- `sharedSignIn` joins directory account status with mailbox purpose.
- `inboxForwarding` checks enabled inbox rules against Entra verified domains. This is partial evidence related to CIS.M365.6.2.1. It does **not** use accepted domains, transport redirects or outbound forwarding policies.
- `mailOverrides` counts observed Defender email records with overrides, forwarding metadata or SCL −1. Seeing a transport rule on the same record does **not** establish that the rule set SCL −1 (MT.1043).
- `exoSpamBypass` lists enabled transport rules that set SCL −1 (MT.1043, CIS.M365.6.2.2). It does not evaluate which senders the conditions match.
- `exoRemoteForwarding` lists remote domains that allow automatic forwarding (CISA.MS.EXO.1.1). It is informational, because it does not read the outbound spam policy.
- The Hub cannot establish IP allow-list settings (CISA.MS.SECURITYSUITE.8.1). These are not shown as passing checks.
- The optional [Defender lookup](graph-insights.md#i15--defender-delivery-lookup) shows an observed delivery action, not an Exchange trace.

The collector does not depend on an external configuration snapshot schedule. The service snapshots in PostgreSQL are the Hub's cache of Graph observations, not Microsoft 365 configuration exports. The Exchange configuration is stored separately, latest result only.
