// Operator records for demo mode. They live in memory only, and the rules are the ones the API uses.
import {
  assessStorage, EDIT_CONFLICT, GB_PER_TB, isOwnerName, OWNER_MAX, teamsChanges, withChangesKpi, withStorageKpi,
  type CapacityInput, type CapacityRecord, type ChangeInput, type ChangeRecord, type ChangesView, type ServiceSnapshot, type StoragePool, type StorageView,
} from '@hub/shared';
import { ApiError } from '../api';

const DAY = 86_400_000;
const dayAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);

/** Total site storage per day in TB, oldest first. The trend chart shows the last 14 days. */
export const SITE_STORAGE_TB = [
  18.17, 18.2, 18.22, 18.25, 18.28, 18.3, 18.32, 18.35, 18.37, 18.4, 18.43, 18.45, 18.47, 18.5, 18.53, 18.55,
  18.58, 18.6, 18.63, 18.66, 18.69, 18.7, 18.72, 18.75, 18.78, 18.81, 18.84, 18.86, 18.88, 18.9,
];

const pool = (): StoragePool => ({
  points: SITE_STORAGE_TB.map((tb, i) => ({ day: dayAgo(SITE_STORAGE_TB.length - 1 - i), bytes: Math.round(tb * 1024 ** 4) })),
});

const LICENSES = { '06ebc4ee-1bb5-47dd-8120-11324bc54e06': 700, '05e9a617-0261-4cee-bb44-138d3ef5d965': 600 };

export const DEMO_ASSIGNED = 'MC1049120';
const changes = new Map<string, ChangeRecord>([[DEMO_ASSIGNED, {
  messageId: DEMO_ASSIGNED, owner: 'Adele Vance', state: 'inProgress', dueOn: dayAgo(-10), version: 1, updatedAt: new Date(Date.now() - 2 * DAY).toISOString(),
}]]);
let capacity: CapacityRecord = {
  capacityGb: 20.5 * GB_PER_TB, confirmedAt: new Date(Date.now() - 41 * DAY).toISOString(), licenses: LICENSES, version: 1,
};

const conflict = () => new ApiError('This record changed after you opened it. Load the latest values, then make your change again.', 409, EDIT_CONFLICT);

export function withDemoRecords(snapshot: ServiceSnapshot): ServiceSnapshot {
  if (snapshot.service === 'health') return withChangesKpi(snapshot, [...changes.values()], Date.now());
  if (snapshot.service !== 'sharepoint') return snapshot;
  const { storagePool: _, ...shown } = withStorageKpi({ ...snapshot, storagePool: pool() }, capacity, LICENSES, Date.now());
  return shown;
}

export const demoChanges = (health: ServiceSnapshot): ChangesView =>
  ({ canEdit: true, items: teamsChanges(health.healthItems!.messages, [...changes.values()], Date.now()) });

export function demoSaveChange(messageId: string, { expectedVersion, ...input }: ChangeInput): ChangeRecord {
  if (input.owner !== null && !isOwnerName(input.owner)) {
    throw new ApiError(`Enter an owner with at least one letter or number and up to ${OWNER_MAX} characters, without hidden characters.`, 400);
  }
  if ((changes.get(messageId)?.version ?? 0) !== expectedVersion) throw conflict();
  const record = { ...input, messageId, version: expectedVersion + 1, updatedAt: new Date().toISOString() };
  changes.set(messageId, record);
  return record;
}

export const demoStorage = (): StorageView => {
  const { licenses: _, ...shown } = capacity;
  return { canEdit: true, ...assessStorage(pool(), capacity, LICENSES, Date.now()), capacity: shown };
};

export function demoSaveCapacity({ capacityGb, expectedVersion }: CapacityInput): NonNullable<StorageView['capacity']> {
  if (capacity.version !== expectedVersion) throw conflict();
  capacity = { capacityGb, confirmedAt: new Date().toISOString(), licenses: LICENSES, version: expectedVersion + 1 };
  return demoStorage().capacity!;
}
