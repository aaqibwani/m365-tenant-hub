import type { PostureFinding } from '@hub/shared';
import type { ReactNode } from 'react';
import { DataTable, StatusChip } from '../components';

/** Most urgent first. */
export const CHECK_RANK = { cr: 0, wn: 1, in: 2, ok: 3 } as const;

const STATE_LABEL = {
  unavailable: 'Unavailable',
  incomplete: 'Incomplete',
  delayed: 'Out of date',
} as const;

/** One expandable check. `full` adds what was found, what was read and the permissions. `link` leads to the details. */
export function CheckRow({ check: f, full = false, link }: { check: PostureFinding; full?: boolean; link?: ReactNode }) {
  return (
    <details>
      <summary>
        <span className="posture-line">
          <strong>{f.title}</strong>
          <StatusChip s={f.status}>
            {f.state === 'ready' ? undefined : STATE_LABEL[f.state]}
          </StatusChip>
        </span>
      </summary>
      {full && <p><strong>Evidence:</strong> {f.detail} {f.coverage}</p>}
      <p><strong>Action:</strong> {f.action}</p>
      {full && f.permissions.length > 0 && <p><strong>Permissions:</strong> {f.permissions.join(', ')}</p>}
      {f.table?.rows.length ? <DataTable t={f.table} /> : null}
      {link && <p>{link}</p>}
      <p className="caption">
        Check: <code>{f.id}</code>
        {f.refs.length > 0 && ' · Related tests: '}
        {f.refs.map((ref) =>
          ref.startsWith('MP.') ? (
            <span key={ref}>{ref} </span>
          ) : (
            <a
              key={ref}
              href={`https://maester.dev/docs/tests/${encodeURIComponent(ref)}`}
              target="_blank"
              rel="noreferrer"
            >
              {ref}{' '}
            </a>
          ),
        )}
      </p>
    </details>
  );
}
