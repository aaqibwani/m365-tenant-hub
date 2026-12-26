import { DETAIL_SOURCES, type DetailSection, type DetailSource, type EntityKind } from '@hub/shared';
import type { Graph } from '../graph';
import { deviceKind } from './devices';
import { liveSections, type LiveKind } from './live';
import { alertKind, caseKind, incidentKind } from './security';
import { driveKind, mailboxKind, siteKind } from './storage';
import { teamKind } from './teams';
import { credentialKind, userKind } from './users';

/** Kinds without an entry have no live read; the panel shows what was collected. */
const LIVE_KINDS: Partial<Record<EntityKind, LiveKind>> = {
  user: userKind, credential: credentialKind, team: teamKind, device: deviceKind,
  incident: incidentKind, alert: alertKind, case: caseKind,
  mailbox: mailboxKind, drive: driveKind, site: siteKind,
};

export const liveFor = (g: Pick<Graph, 'batch'>, kind: EntityKind, id: string | undefined): Promise<DetailSection[]> =>
  liveSections(g, LIVE_KINDS[kind], id);

export const sourcesFor = (service: string) =>
  (Object.keys(DETAIL_SOURCES) as DetailSource[]).filter((source) => DETAIL_SOURCES[source].service === service);

export type { StoredItem, StoredList } from './core';