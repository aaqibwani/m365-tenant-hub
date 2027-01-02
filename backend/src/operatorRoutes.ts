import {
  assessStorage, CAPACITY_GB, CHANGE_STATES, DUE_RANGE, EDIT_CONFLICT, isOwnerName, MESSAGE_ID, OWNER_MAX, RECORDS_UNREAD, teamsChanges,
  withChangesKpi, withStorageKpi,
  type CapacityRecord, type ChangesView, type ChangeState, type LicenseBasis, type ServiceSnapshot, type StorageView,
} from '@hub/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { canOperate, type User } from './auth';
import { freshSnapshot, OUT_OF_DATE, outOfDate } from './insights/evidence';
import { safeError } from './safeError';
import { loadCapacity, loadChanges, saveCapacity, saveChange, type Actor, type Saved } from './operatorStore';
import { latest } from './store';

const version = z.number().int().min(0).max(2_147_483_647);

/** Unknown fields are refused, so a tenant or an actor in the body is an error and never used. */
export const changeInput = z.object({
  owner: z.string().max(OWNER_MAX * 2).transform((v) => v.trim()).pipe(z.string().min(1).max(OWNER_MAX).refine(isOwnerName)).nullable(),
  state: z.enum(Object.keys(CHANGE_STATES) as [ChangeState, ...ChangeState[]]),
  dueOn: z.string().date().refine((v) => v >= DUE_RANGE.min && v <= DUE_RANGE.max).nullable(),
  expectedVersion: version,
}).strict();

export const capacityInput = z.object({
  capacityGb: z.number().min(CAPACITY_GB.min).max(CAPACITY_GB.max)
    // The column keeps two decimals. Anything finer would be rounded without notice.
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-4),
  expectedVersion: version,
}).strict();

const messageId = z.string().regex(MESSAGE_ID);

const NO_ROLE = 'Editing needs the Hub.Operator role. Ask an administrator to assign it, then sign in again.';
const CONFLICT = 'Someone else changed this record after you opened it. Load the latest values, then make your change again.';
const INACTIVE = 'Access for this tenant has been revoked';

/** Records are extra information. When they cannot be read, their cards say so and the page still loads. */
async function read<T>(what: string, load: () => Promise<T>): Promise<T | undefined> {
  try {
    return await load();
  } catch (e) {
    console.error(`reading ${what} failed`, safeError(e));
    return undefined;
  }
}

/** The current licenses, or null when the licensing page has no current answer. */
const basisOf = (licensing: ServiceSnapshot | undefined, now: number): LicenseBasis | null =>
  (licensing && freshSnapshot(licensing, now) ? licensing.licenseBasis ?? null : null);

/** Adds the cards that depend on operator records and removes the stored fields that only these cards need. */
export async function withOperatorKpis(tid: string, snapshots: ServiceSnapshot[], now = Date.now()): Promise<ServiceSnapshot[]> {
  const has = (service: ServiceSnapshot['service']) => snapshots.find((s) => s.service === service);
  const [changes, capacity, licensing] = await Promise.all([
    has('health') && read('change records', () => loadChanges(tid)),
    has('sharepoint') && read('capacity record', () => loadCapacity(tid)),
    has('licensing') ?? (has('sharepoint') && read('licensing snapshot', () => latest(tid, 'licensing'))),
  ]);
  return snapshots.map((s) => {
    const { storagePool: _pool, licenseBasis: _basis, messageIds: _ids, ...shown } = s.service === 'health' ? withChangesKpi(s, changes ?? null, now)
      : s.service === 'sharepoint' ? withStorageKpi(s, capacity, basisOf(licensing, now), now) : s;
    return shown;
  });
}

const actorOf = (user: User): Actor | undefined => (canOperate(user) && user.oid ? { oid: user.oid, name: user.name } : undefined);

function send<T>(reply: FastifyReply, saved: Saved<T>, body: (record: T) => unknown) {
  if ('record' in saved) return body(saved.record);
  return saved.failed === 'conflict' ? reply.code(409).send({ error: CONFLICT, code: EDIT_CONFLICT }) : reply.code(403).send({ error: INACTIVE });
}

const publicCapacity = ({ licenses: _, ...record }: CapacityRecord) => record;

/** The Message Center items to work with, or why there are none. Uses the age limit of the cards. */
function currentItems(snapshot: ServiceSnapshot | undefined) {
  const items = snapshot?.healthItems;
  if (!snapshot || !items) return { unavailable: 'Message Center has not been read yet. Refresh the service.' };
  if (!freshSnapshot(snapshot, Date.now())) return { unavailable: OUT_OF_DATE };
  return items.messagesUnavailable ? { unavailable: items.messagesUnavailable } : { messages: items.messages };
}

/**
 * Reads need Hub.Reader, which the API checks before every route. Writes also need Hub.Operator. They
 * change only the Hub's own database. There is no CSRF token because the API has no cookies: a request
 * needs a bearer token, which another site cannot add, and the CORS allow-list refuses its preflight.
 */
export async function operatorRoutes(app: FastifyInstance) {
  app.get('/api/services/health/changes', async (req): Promise<ChangesView> => {
    const { tid } = req.user;
    const canEdit = canOperate(req.user);
    const [snapshot, records] = await Promise.all([latest(tid, 'health'), read('change records', () => loadChanges(tid))]);
    const { messages, unavailable } = currentItems(snapshot);
    if (!messages || !records) return { canEdit: false, unavailable: unavailable ?? RECORDS_UNREAD, items: [] };
    return { canEdit, items: teamsChanges(messages, records, Date.now()) };
  });

  app.post<{ Params: { messageId: string } }>('/api/services/health/changes/:messageId', { bodyLimit: 2048 }, async (req, reply) => {
    const actor = actorOf(req.user);
    if (!actor) return reply.code(403).send({ error: NO_ROLE });
    const id = messageId.safeParse(req.params.messageId);
    const input = changeInput.safeParse(req.body);
    if (!id.success || !input.success) {
      return reply.code(400).send({ error: `Enter an owner with at least one letter or number and up to ${OWNER_MAX} characters, without hidden characters, a valid state and a real date, or leave the owner and date empty.` });
    }
    const { tid } = req.user;
    const { messages, unavailable } = currentItems(await latest(tid, 'health'));
    if (!messages) return reply.code(409).send({ error: `Changes cannot be edited now. ${unavailable}` });
    if (!teamsChanges(messages, [], Date.now()).some((c) => c.id === id.data)) {
      return reply.code(404).send({ error: 'This is not a current Teams change that needs action.' });
    }
    return send(reply, await saveChange(tid, actor, id.data, input.data), (record) => record);
  });

  app.get('/api/services/sharepoint/storage-capacity', async (req): Promise<StorageView> => {
    const { tid } = req.user;
    const now = Date.now();
    const [snapshot, licensing, record] = await Promise.all([
      latest(tid, 'sharepoint'), latest(tid, 'licensing'), read('capacity record', () => loadCapacity(tid)),
    ]);
    const view = assessStorage(snapshot?.storagePool, record, basisOf(licensing, now), now);
    return {
      // Confirming a capacity does not depend on the collected data, so it stays possible when that is old.
      canEdit: canOperate(req.user) && record !== undefined,
      ...(snapshot && !freshSnapshot(snapshot, now) ? { kpi: outOfDate(view.kpi), facts: {} } : view),
      capacity: record ? publicCapacity(record) : null,
      ...(record === undefined ? { unavailable: RECORDS_UNREAD } : {}),
    };
  });

  app.post('/api/services/sharepoint/storage-capacity', { bodyLimit: 2048 }, async (req, reply) => {
    const actor = actorOf(req.user);
    if (!actor) return reply.code(403).send({ error: NO_ROLE });
    const input = capacityInput.safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: 'Enter a capacity from 1 GB to 102,400 TB, with at most two decimals in GB.' });
    const { tid } = req.user;
    // The seats at confirmation come from the Hub's own data, so a later change can be noticed.
    const licenses = basisOf(await latest(tid, 'licensing'), Date.now());
    return send(reply, await saveCapacity(tid, actor, { ...input.data, licenses }), publicCapacity);
  });
}
