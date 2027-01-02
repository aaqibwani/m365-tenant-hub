import { DETAIL_SOURCES, pageDetailItems, platformCounts, type DetailListPage, type EntityDetail } from '@hub/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { cfg } from './config';
import { liveFor } from './details';
import { canReadList, itemInput, itemRef, linkLabel, listForRoute, listInput, LIST_RULES, portalLink } from './details/core';
import { graphFor } from './graph';
import { loadList } from './store';

type Params = { key: string; listKey: string };

const NO_SECRET = 'Item lists are turned off on this server. An operator needs to set DETAIL_REF_SECRET, restart the API and refresh this service.';
const NO_TRACE = 'This list shows senders, recipients and subjects, so it also needs the Hub.TraceReader role. Ask an administrator to assign it, then sign in again.';

// Each open reads Graph, so opens are limited per tenant and API instance. High enough for normal browsing.
const OPENS_PER_MINUTE = 60;
const opened = new Map<string, { since: number; count: number }>();

/** Counts an open and returns 0, or returns the seconds until the tenant can open more. */
function openWait(tid: string, now = Date.now()) {
  const current = opened.get(tid);
  if (!current || now - current.since >= 60_000) {
    opened.set(tid, { since: now, count: 1 });
    return 0;
  }
  if (current.count >= OPENS_PER_MINUTE) return Math.max(1, Math.ceil((current.since + 60_000 - now) / 1000));
  current.count++;
  return 0;
}

// Search text and item references travel in POST bodies because request URLs are logged.
export async function detailRoutes(app: FastifyInstance) {
  const listFor = (req: FastifyRequest<{ Params: Params }>, reply: FastifyReply) => {
    const list = listForRoute(req.params.key, req.params.listKey);
    if (!list) {
      reply.code(404).send({ error: 'Unknown list' });
      return undefined;
    }
    const rule = LIST_RULES[list.source];
    if (!canReadList(req.user, rule)) {
      reply.code(403).send({ error: rule.role === 'trace' && req.user.hasRole ? NO_TRACE : 'Your account is not authorized to open this list.' });
      return undefined;
    }
    return list;
  };

  app.post<{ Params: Params }>('/api/services/:key/lists/:listKey', { bodyLimit: 2048 }, async (req, reply) => {
    const list = listFor(req, reply);
    if (!list) return reply;
    const parsed = listInput.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid page, search or platform.' });

    const { tid } = req.user;
    const { key, source, tag, kind } = list;
    const { platform, ...query } = parsed.data;
    if (platform !== undefined && source !== 'devices') return reply.code(400).send({ error: 'This list has no platform filter.' });
    const secret = cfg.DETAIL_REF_SECRET;
    const stored = secret ? await loadList(tid, source) : undefined;
    // A missing total means that the KPI was n/a in the collection that saved this source.
    if (!secret || !stored || !Object.hasOwn(stored.totals, tag)) {
      const reason = secret
        ? `No current list is stored. Refresh this service. If the list stays empty, check that ${LIST_RULES[source].permission} has admin consent.`
        : NO_SECRET;
      return { key, state: 'unavailable', reason, items: [], total: 0, truncated: false, matches: 0, page: 1, pages: 1 } satisfies DetailListPage;
    }

    const total = stored.totals[tag];
    const items = stored.items.filter((item) => item.tags.includes(tag));
    const notes = stored.notes.filter((note) => !note.tag || note.tag === tag).map((note) => note.text);
    const stale = Date.now() - Date.parse(stored.collectedAt) > 2 * cfg.COLLECT_MINUTES * 60_000;
    const page = pageDetailItems(platform === undefined ? items : items.filter((item) => item.cells[0] === platform), query);
    return {
      ...page,
      key,
      state: stale ? 'stale' : 'ready',
      ...(stale ? { reason: 'Collection is behind schedule, so this list may be out of date.' } : {}),
      collectedAt: stored.collectedAt,
      total,
      truncated: total > items.length,
      ...(notes.length ? { notes } : {}),
      ...(source === 'devices' ? { platforms: platformCounts(items) } : {}),
      items: page.items.map(({ id, title, subtitle, cells }) => ({
        ref: itemRef(secret, tid, kind, id), title, ...(subtitle ? { subtitle } : {}), cells,
      })),
    } satisfies DetailListPage;
  });

  app.post<{ Params: Params }>('/api/services/:key/lists/:listKey/item', { bodyLimit: 2048 }, async (req, reply) => {
    const list = listFor(req, reply);
    if (!list) return reply;
    const parsed = itemInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid item reference.' });

    const { tid } = req.user;
    const { ref } = parsed.data;
    const { source, tag } = list;
    const { kind } = DETAIL_SOURCES[source];
    const secret = cfg.DETAIL_REF_SECRET;
    if (!secret) return reply.code(503).send({ error: NO_SECRET });
    // Only items on the tenant's own stored list can be opened, so the caller never supplies a Graph ID.
    const stored = await loadList(tid, source);
    const item = stored?.items.find(({ id, tags }) => tags.includes(tag) && itemRef(secret, tid, kind, id) === ref);
    if (!stored || !item) return reply.code(404).send({ error: 'This item is no longer on the list.' });
    const wait = item.live ? openWait(tid) : 0;
    if (wait) return reply.header('Retry-After', String(wait)).code(429).send({ error: `Too many items were opened in a short time. Try again in ${wait}s.` });
    const url = portalLink(item.link);
    return {
      ref, kind, title: item.title, ...(item.subtitle ? { subtitle: item.subtitle } : {}),
      collectedAt: stored.collectedAt,
      ...(url ? { link: { label: linkLabel(url), url } } : {}),
      sections: [...item.sections, ...await liveFor(graphFor(tid), kind, item.live)],
    } satisfies EntityDetail;
  });
}