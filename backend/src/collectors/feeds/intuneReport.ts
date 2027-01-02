type Row = Record<string, unknown>;

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Turns an Intune report (column list plus value arrays, sometimes base64) into rows. */
export function intuneReportRows(body: unknown): { rows: Row[]; total?: number } | undefined {
  let report = body;
  if (isRow(report) && typeof report.value === 'string') {
    try {
      report = JSON.parse(Buffer.from(report.value, 'base64').toString('utf8')) as unknown;
    } catch {
      return undefined;
    }
  }
  if (!isRow(report) || !Array.isArray(report.Schema) || !Array.isArray(report.Values)) return undefined;
  const columns = report.Schema.map((c: unknown) => (isRow(c) && typeof c.Column === 'string' ? c.Column : ''));
  const rows = report.Values.filter(Array.isArray).map((v: unknown[]) => Object.fromEntries(columns.map((c, i) => [c, v[i]])));
  const total = report.TotalRowCount;
  return { rows, total: typeof total === 'number' && Number.isInteger(total) && total >= rows.length ? total : undefined };
}