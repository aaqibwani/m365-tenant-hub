import { calibrate, KPI_ACTIONS, type Kpi } from '@hub/shared';
import { z } from 'zod';
import type { StoredList } from '../../details';
import { opens } from '../../details/core';
import { audioQualityList } from '../../details/feeds';
import { cfg } from '../../config';
import type { Graph } from '../../graph';
import { attempt, kpi, unread } from '../kit';
import { repeatedWarn, SIX_HOURS, storeSnapshot, type Snapshot } from './historyWarn';
import { isoSeconds, jitterMs, median } from './time';

const HOUR = 3_600_000;
const LABEL = 'Degraded audio quality';
const KIND = 'audio-quality';
const JITTER_MS = 30;
const record = z.object({
  id: z.string().uuid(),
  modalities: z.array(z.string()).optional(),
  startDateTime: z.string().optional(),
  endDateTime: z.string().optional(),
});
const isRow = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const listOf = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRow) : []);

function snapshotOf(degraded: number, total: number): Snapshot {
  return { degraded, total };
}

function warnNow(data: Snapshot, baseline: number) {
  const rate = data.total >= 100 ? data.degraded / data.total : 0;
  const base = baseline > 0 ? baseline : 0;
  return data.total >= 100 && rate > 0.05 && (base <= 0 || rate >= 2 * base);
}

export async function degradedAudioQuality(g: Graph, tid: string, now: number): Promise<{ card: Kpi; list?: StoredList }> {
  if (!cfg.ORG_CALL_RECORDS) {
    return {
      card: kpi(LABEL, 'n/a', 'in', 'Not enabled',
        'Set ORG_CALL_RECORDS=true on the API after explicit approval. The source needs CallRecords.Read.All and exposes organization-wide call metadata.'),
    };
  }
  const filter = `startDateTime ge ${isoSeconds(now - 27 * HOUR)} and startDateTime lt ${isoSeconds(now - 3 * HOUR)}`;
  const listRead = await attempt(async () => record.array().parse(
    await g.list<unknown>(`/communications/callRecords?$select=id,modalities,startDateTime,endDateTime&$filter=${encodeURIComponent(filter)}&$top=10`),
  ));
  if (listRead.failed === 'denied') {
    return { card: unread(LABEL, listRead.failed, 'Needs CallRecords.Read.All after approving organization-wide call record access') };
  }
  if (listRead.failed) return { card: kpi(LABEL, 'n/a', 'in', 'Incomplete', 'Call records could not be read.') };
  const audioIds = listRead.data
    .filter((r) => Array.isArray(r.modalities) && r.modalities.includes('audio'))
    .slice(0, 3)
    .map((r) => r.id);
  if (!audioIds.length) {
    return { card: kpi(LABEL, 0, 'ok', 'Healthy', 'No audio calls in the collection window (records can take up to 150 minutes to appear).') };
  }

  let degraded = 0;
  let total = 0;
  const samples: { id: string; jitterMs: number }[] = [];
  for (const id of audioIds) {
    const sessions = await attempt(() => g.list<unknown>(`/communications/callRecords/${id}/sessions?$expand=segments&$top=10`));
    if (!sessions.data) continue;
    for (const session of sessions.data) {
      for (const segment of listOf((session as Record<string, unknown>).segments)) {
        for (const media of listOf(segment.media)) {
          if (typeof media.label === 'string' && /audio/i.test(media.label)) {
            for (const stream of listOf(media.streams)) {
              const ms = jitterMs(stream.averageJitter);
              if (!Number.isFinite(ms)) continue;
              total++;
              if (ms > JITTER_MS) {
                degraded++;
                samples.push({ id, jitterMs: ms });
              }
            }
          }
        }
      }
    }
  }
  const snap = snapshotOf(degraded, total);
  const stored = await attempt(() => storeSnapshot(tid, KIND, now, snap, SIX_HOURS));
  const priorRates = (stored.data ?? [])
    .map((p) => (p.data.total >= 100 ? p.data.degraded / p.data.total : 0))
    .filter((r) => r > 0);
  const baseline = priorRates.length >= 14 ? median(priorRates) : 0;
  const wouldWarn = warnNow(snap, baseline) && (stored.data ? repeatedWarn(stored.data, now, SIX_HOURS, (d) => warnNow(d, baseline)) : false);
  const hint = `Average jitter above ${JITTER_MS} ms on audio streams from up to three recent calls. Microsoft may omit stream metrics. History stores counts only, not IP addresses or participants.`;
  const card = kpi(LABEL, degraded, wouldWarn ? 'wn' : 'ok', wouldWarn ? 'Investigate' : degraded ? 'Review' : 'Healthy', hint);
  return {
    card: calibrate(opens(degraded ? { ...card, action: KPI_ACTIONS.audioQuality } : card, 'audio-quality-streams')),
    list: degraded ? audioQualityList(samples) : undefined,
  };
}