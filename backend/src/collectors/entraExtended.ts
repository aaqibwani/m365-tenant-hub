import { kpi, level, na, safe, type Collector } from './kit';

const sinceIso = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();

interface SignInRow {
  status?: { errorCode?: number };
  conditionalAccessStatus?: string;
  appliedConditionalAccessPolicies?: { displayName?: string; result?: string }[];
}

function aggregateSignIns(rows: SignInRow[]) {
  const failures = rows.filter((r) => r.status?.errorCode && r.status.errorCode !== 0);
  const byCode = new Map<number, number>();
  const byPolicy = new Map<string, number>();
  for (const r of failures) {
    const code = r.status?.errorCode ?? 0;
    byCode.set(code, (byCode.get(code) ?? 0) + 1);
    for (const p of r.appliedConditionalAccessPolicies ?? []) {
      if (String(p.result).toLowerCase() === 'failure' && p.displayName) {
        byPolicy.set(p.displayName, (byPolicy.get(p.displayName) ?? 0) + 1);
      }
    }
  }
  return { failures: failures.length, byCode, byPolicy };
}

export const entraSignInAggregates: Collector = async (g) => {
  const filter = `createdDateTime ge ${sinceIso(24)}`;
  const page = await safe(() =>
    g.get<{ value: SignInRow[] }>(`/auditLogs/signIns?$filter=${encodeURIComponent(filter)}&$top=500`),
  );
  const rows = page?.value ?? null;
  if (rows === null) {
    return {
      kpis: [na('Sign-in failures, 24h', 'Needs AuditLog.Read.All')],
      tables: [],
    };
  }
  const { failures, byCode, byPolicy } = aggregateSignIns(rows);
  const topCode = [...byCode].sort((a, b) => b[1] - a[1])[0];
  const topCodes = [...byCode].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const topPolicies = [...byPolicy].sort((a, b) => b[1] - a[1]).slice(0, 5);

  const kpis = [
    kpi(
      'Sign-in failures, 24h',
      failures,
      level(failures, 'wn'),
      failures ? 'Review logs' : 'Healthy',
      topCode
        ? `Top error code ${topCode[0]} (${topCode[1]}×) in last 500 sign-ins—use Entra sign-in logs for users.`
        : 'Sampled last 500 sign-ins in 24h',
    ),
  ];
  if (topPolicies.length) {
    kpis.push(
      kpi(
        'CA policy blocks, 24h',
        topPolicies.reduce((s, [, n]) => s + n, 0),
        level(topPolicies[0][1], 'wn'),
        topPolicies[0][0],
        'Failures in sampled sign-ins—help desk: open user sign-in → Conditional Access tab.',
      ),
    );
  }

  return {
    kpis,
    tables: [
      {
        title: 'Top sign-in error codes (24h sample)',
        columns: ['Code', 'Count'],
        rows: topCodes.map(([code, n]) => [String(code), String(n)]),
      },
      {
        title: 'Top Conditional Access blocks (24h sample)',
        columns: ['Policy', 'Count'],
        rows: topPolicies.map(([name, n]) => [name, String(n)]),
      },
    ],
  };
};

const grantIncludes = (policy: any, substring: string) =>
  JSON.stringify(policy.grantControls?.builtInControls ?? []).toLowerCase().includes(substring);

export const entraCaPosture: Collector = async (g) => {
  const policies = await safe(() =>
    g.list<any>('/identity/conditionalAccess/policies?$select=displayName,state,conditions,grantControls'),
  );
  if (policies === null) {
    return {
      kpis: [na('Conditional Access posture', 'Check Policy.Read.All application consent and Entra licensing')],
      tables: [],
    };
  }
  const enabled = policies.filter((p) => p.state === 'enabled');
  const adminMfa = enabled.some(
    (p) =>
      grantIncludes(p, 'mfa') &&
      JSON.stringify(p.conditions?.users ?? {}).includes('All') === false &&
      JSON.stringify(p).toLowerCase().includes('admin'),
  );
  const blockLegacy = enabled.some((p) => grantIncludes(p, 'block') && JSON.stringify(p.conditions?.clientAppTypes ?? []).includes('exchangeActiveSync'));
  const mfaBroad = enabled.some((p) => grantIncludes(p, 'mfa'));

  return {
    kpis: [
      kpi(
        'CA policies enabled',
        enabled.length,
        enabled.length ? 'ok' : 'cr',
        enabled.length ? 'Healthy' : 'Action needed',
        'Maester MT.1003+ expects baseline CA coverage',
      ),
      kpi(
        'CA requires MFA (any policy)',
        mfaBroad ? 'Yes' : 'No',
        mfaBroad ? 'ok' : 'wn',
        mfaBroad ? 'Healthy' : 'Review',
        'Aligns with MT.1007—broad MFA still needs break-glass exclusions (MT.1005)',
      ),
      kpi(
        'CA blocks legacy Exchange ActiveSync',
        blockLegacy ? 'Yes' : 'No',
        blockLegacy ? 'ok' : 'wn',
        blockLegacy ? 'Healthy' : 'Review',
        'Maester MT.1010—reduces basic auth help desk volume',
      ),
    ],
    tables: adminMfa
      ? []
      : [
          {
            title: 'CA posture note',
            columns: ['Note'],
            rows: [['No enabled policy clearly requiring MFA for admin roles—review MT.1006.']],
          },
        ],
  };
};