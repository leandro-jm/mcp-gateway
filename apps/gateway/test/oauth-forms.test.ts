import { isGatewayError } from '@mcp-gateway/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerFormParser } from '../src/oauth/forms';

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

describe('OAuth form parser', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    registerFormParser(app);
    app.setErrorHandler((err, _req, reply) =>
      isGatewayError(err) ? reply.code(err.httpStatus).send(err.toJSON()) : reply.code(500).send({ error: 'INTERNAL_ERROR' }),
    );
    app.post('/echo', async (req) => req.body);
    await app.ready();
  });
  afterAll(() => app.close());

  it('parses single values and turns a repeated key into an array', async () => {
    const res = await app.inject({ method: 'POST', url: '/echo', headers: FORM, payload: 'grant_type=authorization_code&scope=a&scope=b' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ grant_type: 'authorization_code', scope: ['a', 'b'] });
  });

  it('rejects a body with thousands of repeated keys quickly instead of blocking the event loop', async () => {
    // 64 KB of `a&a&a...`: the quadratic parser took ~1 s of event loop on this input
    const payload = 'a&'.repeat(32 * 1024);
    const started = performance.now();
    const res = await app.inject({ method: 'POST', url: '/echo', headers: FORM, payload });
    const elapsed = performance.now() - started;
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    expect(elapsed).toBeLessThan(400);
  });

  it('rejects a body with too many distinct parameters', async () => {
    const payload = Array.from({ length: 1000 }, (_, i) => `k${i}=v`).join('&');
    const res = await app.inject({ method: 'POST', url: '/echo', headers: FORM, payload });
    expect(res.statusCode).toBe(400);
  });
});
