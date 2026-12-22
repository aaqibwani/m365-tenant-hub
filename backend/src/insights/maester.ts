import type { MaesterSummary } from '@hub/shared';

interface MaesterResultRow {
  Id?: string;
  id?: string;
  Title?: string;
  title?: string;
  Result?: string;
  result?: string;
  Severity?: string;
  severity?: string;
}

/** Parses Invoke-Maester JSON export into a compact summary for Overview. */
export function summarizeMaester(payload: unknown, collectedAt: string): MaesterSummary | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const root = payload as { Tests?: MaesterResultRow[]; tests?: MaesterResultRow[] };
  const tests = root.Tests ?? root.tests ?? [];
  if (!Array.isArray(tests) || !tests.length) return undefined;

  let pass = 0;
  let fail = 0;
  let skipped = 0;
  const failures: { id: string; title: string; severity?: string }[] = [];

  for (const t of tests) {
    const result = String(t.Result ?? t.result ?? '').toLowerCase();
    if (result === 'pass' || result === 'true') pass++;
    else if (result === 'fail' || result === 'false') {
      fail++;
      failures.push({
        id: String(t.Id ?? t.id ?? 'unknown'),
        title: String(t.Title ?? t.title ?? t.Id ?? t.id ?? 'Test'),
        severity: t.Severity ?? t.severity,
      });
    } else skipped++;
  }

  const graded = pass + fail;
  const posturePct = graded > 0 ? Math.round((pass / graded) * 100) : 0;
  const rank = (s?: string) => ['critical', 'high', 'medium', 'low'].indexOf(String(s).toLowerCase());
  failures.sort((a, b) => rank(a.severity) - rank(b.severity));

  return {
    collectedAt,
    passCount: pass,
    failCount: fail,
    skippedCount: skipped,
    posturePct,
    topFailures: failures.slice(0, 5),
  };
}