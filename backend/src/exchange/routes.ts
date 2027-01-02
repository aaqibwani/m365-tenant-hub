import type { ExchangeConfiguration } from '@hub/shared';
import type { FastifyInstance } from 'fastify';
import { cfg } from '../config';
import { delayedFinding } from '../insights/evidence';
import { collectConfiguration, configurationKey, inflight, refreshWait } from '../scheduler';
import { loadConfiguration } from '../store';

export async function exchangeRoutes(app: FastifyInstance) {
  app.get('/api/services/exchange/configuration', async (req, reply) => {
    if (!req.user.hasRole) return reply.code(403).send({ error: 'Your account is not authorized to read this configuration.' });
    const { tid } = req.user;
    const key = configurationKey(tid);
    const stored = await loadConfiguration(tid, 'exchange');
    // First visit. The wait stops repeated reads when nothing can be stored.
    if (!stored && !inflight.has(key) && refreshWait(key) === 0) void collectConfiguration(tid);
    const pending = inflight.has(key);
    if (!stored) return { pending, stale: false, sections: [], findings: [] } satisfies ExchangeConfiguration;
    const stale = Date.now() - Date.parse(stored.collectedAt) > 2 * cfg.COLLECT_MINUTES * 60_000;
    return { ...stored, pending, stale, findings: stale ? stored.findings.map(delayedFinding) : stored.findings } satisfies ExchangeConfiguration;
  });
}
