import type { ServiceKey, ServiceSnapshot, UserLookupHit } from '@hub/shared';

function norm(s: string) {
  return s.trim().toLowerCase();
}

/** Scans latest snapshot tables for rows mentioning the user (help desk quick view). */
export function lookupUser(upn: string, snapshots: ServiceSnapshot[]): UserLookupHit[] {
  const needle = norm(upn);
  const hits: UserLookupHit[] = [];

  for (const snap of snapshots) {
    if (snap.error || snap.notImplemented) continue;
    for (const table of snap.tables) {
      for (const row of table.rows) {
        if (row.some((cell) => norm(cell).includes(needle))) {
          hits.push({
            service: snap.service,
            source: table.title,
            columns: table.columns,
            row,
          });
        }
      }
    }
    for (const kpi of snap.kpis) {
      if (norm(kpi.label).includes(needle) || norm(kpi.value).includes(needle) || norm(kpi.hint).includes(needle)) {
        hits.push({
          service: snap.service,
          source: 'KPI',
          columns: ['Label', 'Value', 'Status'],
          row: [kpi.label, kpi.value, kpi.statusText],
        });
      }
    }
  }

  return hits.slice(0, 40);
}