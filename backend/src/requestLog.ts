import type { FastifyReply, FastifyRequest } from 'fastify';

/** Request logs hold the path only. A query string can hold the signed consent state. */
export const requestLogger = {
  serializers: {
    req: (req: FastifyRequest) => ({
      method: req.method, url: req.url.split('?')[0], host: req.host, remoteAddress: req.ip, remotePort: req.socket?.remotePort,
    }),
  },
};

/** Replaces Fastify's own 404 handler, which writes the full URL to the log and the response. */
export const notFound = (_req: FastifyRequest, reply: FastifyReply) => reply.code(404).send({ error: 'Not found' });
