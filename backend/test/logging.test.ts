import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

const list = vi.hoisted(() => vi.fn());
vi.mock('../src/graph', async (original) => ({ ...await original<object>(), graphFor: () => ({ list }) }));
vi.mock('../src/posture/run', () => ({ collectPosture: async () => [], collectionGraph: (g: unknown) => g }));
vi.mock('../src/insights/history', () => ({ savePoints: vi.fn(), readPoints: vi.fn(async () => []), deviceKey: String }));

import { collect } from '../src/collectors';
import { notFound, requestLogger } from '../src/requestLog';
import { safeError } from '../src/safeError';

const SECRET = 'eyJhbGciOi.secret';

afterEach(() => { vi.restoreAllMocks(); });

describe('request logs', () => {
  it('hold the path without the query string, for known, unknown, failing and malformed URLs', async () => {
    const lines: string[] = [];
    const app = Fastify({ logger: { ...requestLogger, level: 'trace', stream: { write: (line: string) => { lines.push(line); } } } });
    app.setNotFoundHandler(notFound);
    app.get('/api/consent/callback', async (_req, reply) => reply.redirect('https://hub.example/?consent=granted'));
    app.get('/api/fails', async () => { throw new Error('failed'); });
    const get = (url: string) => app.inject({ method: 'GET', url });
    expect((await get(`/api/consent/callback?state=${SECRET}&tenant=t`)).statusCode).toBe(302);
    const missing = await get(`/api/missing?state=${SECRET}`);
    expect([missing.statusCode, missing.json()]).toEqual([404, { error: 'Not found' }]);
    expect((await get(`/api/fails?state=${SECRET}`)).statusCode).toBe(500);
    expect((await get(`/api/%zz?state=${SECRET}`)).statusCode).toBe(400);
    await app.close();

    const logged = lines.map((line) => JSON.parse(line)).filter((line) => line.req).map((line) => line.req);
    expect(logged).toContainEqual(expect.objectContaining({ method: 'GET', url: '/api/consent/callback' }));
    expect(logged).toContainEqual(expect.objectContaining({ url: '/api/missing' }));
    expect(lines.join('')).not.toMatch(/secret|state=/);
  });
});

describe('collector logs', () => {
  it('name the service, the status and the failing read, without the text of the error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    list.mockImplementation(async () => { throw new Error(`Graph 503 for adele@contoso.com ${SECRET}`); });
    const { snapshot } = await collect('tenant-a', 'health');
    expect(snapshot.error).toBe('Microsoft Graph returned 503');
    expect(log).toHaveBeenCalledTimes(1);
    const [what, detail] = log.mock.calls[0];
    expect(what).toBe('collector health failed for tenant-a:');
    expect(detail).toMatch(/^Error Graph 503 at logging\.test\.ts:\d+ < tenant\.ts:\d+/);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/adele|secret/);
  });

  it('keep the fixed texts of Graph and sign-in failures', () => {
    for (const text of ['Incomplete Graph pagination', 'Graph retry deferred', 'Invalid Graph continuation', 'Authentication service temporarily unavailable']) {
      expect(safeError(new Error(text))).toContain(`Error ${text} at `);
      expect(safeError(new Error(`${text} adele`))).not.toContain('adele');
    }
  });
});
