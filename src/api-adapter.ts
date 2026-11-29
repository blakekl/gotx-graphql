import { ConfigService } from '@nestjs/config';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { performance } from 'node:perf_hooks';
import {
  apiConfiguration,
  canonicalIp,
} from './validation/api-configuration.js';
import { publicError } from './validation/public-errors.js';

// One adapter factory for production and synthetic HTTP tests. Admission occurs
// before body parsing/execution. Map mutations are synchronous (no overshoot).
export function createApiAdapter(config: ConfigService): FastifyAdapter {
  const settings = apiConfiguration(config);
  const adapter = new FastifyAdapter({
    bodyLimit: settings.bodyBytes,
    trustProxy: settings.trustProxy,
  });
  adapter.enableCors({
    origin: settings.origins,
    credentials: false,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['content-type'],
    strictPreflight: true,
  });
  const fastify = adapter.getInstance();
  const clients = new Map<string, { count: number; expires: number }>();
  let sweep = clients.entries();
  const failure = (code: string) => ({
    errors: [publicError({ message: '', extensions: { code } })],
  });
  fastify.addHook('onRequest', async (request, reply) => {
    if (
      request.routeOptions.url !== '/graphql' &&
      request.url.split('?')[0] !== '/graphql'
    )
      return;
    // Fastify decodes static route segments; refuse encoded aliases rather than
    // let a URL spelling bypass the canonical transport/admission hooks.
    if (request.url.split('?')[0] !== '/graphql')
      return reply.code(400).send(failure('BAD_REQUEST'));
    if (request.method === 'OPTIONS') return;
    if (request.method !== 'GET' && request.method !== 'POST')
      return reply.code(405).send(failure('BAD_REQUEST'));
    const now = performance.now();
    // Bounded reclamation regardless of churn; saturated live maps fail closed.
    for (let i = 0; i < 64; i++) {
      let item = sweep.next();
      if (item.done) {
        sweep = clients.entries();
        item = sweep.next();
      }
      if (item.done) break;
      if (item.value[1].expires <= now) clients.delete(item.value[0]);
    }
    const key = canonicalIp(request.ip);
    let client = clients.get(key);
    if (client && client.expires <= now) {
      clients.delete(key);
      client = undefined;
    }
    if (!client && clients.size < settings.identities) {
      client = { count: 0, expires: now + settings.windowMs };
      clients.set(key, client);
    }
    if (!client || client.count >= settings.rate) {
      return reply
        .header(
          'Retry-After',
          String(
            Math.max(
              1,
              Math.ceil(
                ((client?.expires ?? now + settings.windowMs) - now) / 1000,
              ),
            ),
          ),
        )
        .code(429)
        .send(failure('RATE_LIMITED'));
    }
    client.count++;
    if (
      request.method === 'POST' &&
      request.headers['content-type']?.split(';')[0].trim().toLowerCase() !==
        'application/json'
    ) {
      return reply.code(415).send(failure('BAD_REQUEST'));
    }
  });
  fastify.addHook('preValidation', async (request, reply) => {
    if (request.routeOptions.url !== '/graphql' || request.method === 'OPTIONS')
      return;
    const input = request.method === 'GET' ? request.query : request.body;
    if (!input || typeof input !== 'object' || Array.isArray(input))
      return reply.code(400).send(failure('BAD_REQUEST'));
    const data = input as Record<string, unknown>;
    if (Object.hasOwn(data, 'extensions'))
      return reply.code(400).send(failure('BAD_REQUEST'));
    if (
      typeof data.query === 'string' &&
      Buffer.byteLength(data.query, 'utf8') > settings.queryBytes
    ) {
      return reply.code(413).send(failure('PAYLOAD_TOO_LARGE'));
    }
  });
  // Nest/Fastify parser/transport errors do not pass Apollo's formatError.
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (
      (request.routeOptions.url !== '/graphql' &&
        request.url.split('?')[0] !== '/graphql') ||
      reply.statusCode < 400 ||
      typeof payload !== 'string'
    )
      return payload;
    try {
      const data = JSON.parse(payload) as {
        errors?: { message: string; extensions?: Record<string, unknown> }[];
      };
      if (Array.isArray(data.errors))
        return JSON.stringify({ errors: data.errors.map(publicError) });
    } catch {
      /* Replace unknown transport payloads, never forward their detail. */
    }
    reply.type('application/json');
    return JSON.stringify(
      failure(
        reply.statusCode === 413
          ? 'PAYLOAD_TOO_LARGE'
          : reply.statusCode >= 500
            ? 'INTERNAL_SERVER_ERROR'
            : 'BAD_REQUEST',
      ),
    );
  });
  return adapter;
}
