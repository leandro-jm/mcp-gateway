import Fastify, { type FastifyInstance } from 'fastify';
import { Server } from '@modelcontextprotocol/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { CallContext } from '../src/proxy/executor';
import { classify, McpSurface } from '../src/mcp/surface';
import { readSse, rpc, rpcRequest } from './events-helpers';

/**
 * The surface pipes 2026-07-28 responses instead of buffering them, and cancels the handler when
 * the client goes away (F22.5, ADR-032 §5). Exercised with a long handler that sends notifications.
 */
describe('McpSurface streaming (F22.5)', () => {
  let app: FastifyInstance;
  let base: string;
  const aborted: string[] = [];
  const ctx = { tenantId: 't', principal: { sub: 'u', locale: 'en', roles: [], groups: [], claims: {} } } as unknown as CallContext;

  function build(): Server {
    const server = new Server({ name: 'test', version: '1' }, { capabilities: {} });
    server.setRequestHandler('test/slow', { params: z.object({ name: z.string(), ticks: z.number() }).loose() }, async (p, h) => {
      if (p.name === 'bad') throw new Error('rejected before streaming');
      for (let i = 0; i < p.ticks && !h.mcpReq.signal.aborted; i++) {
        await h.mcpReq.notify({ method: 'notifications/test/tick', params: { i } } as never);
        await new Promise((r) => setTimeout(r, 150));
      }
      if (h.mcpReq.signal.aborted) aborted.push(p.name);
      return { done: true } as never;
    });
    server.setRequestHandler('test/wait', { params: z.object({}).loose() }, async (_p, h) => {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 3_000);
        h.mcpReq.signal.addEventListener('abort', () => {
          clearTimeout(t);
          aborted.push('wait');
          resolve();
        });
      });
      return {} as never;
    });
    server.setRequestHandler('test/quick', { params: z.object({}).loose() }, async (_p, h) => {
      await h.mcpReq.notify({ method: 'notifications/test/tick', params: {} } as never);
      return { quick: true } as never;
    });
    return server;
  }

  beforeAll(async () => {
    const surface = new McpSurface(build, { streams: (body) => (body as { method?: string }).method === 'test/slow' });
    app = Fastify();
    app.post('/mcp', async (req, reply) => {
      await surface.serve(req, reply, ctx, await classify(req, reply));
      return reply;
    });
    base = await app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterAll(async () => {
    await app?.close();
  });

  it('streams notifications as they are sent, then the result', async () => {
    const started = Date.now();
    const res = await rpcRequest(base, 'x', 'test/slow', { name: 'ok', ticks: 3 });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const first = await readSse(res, (m) => m.length >= 1);
    // the first tick arrives long before the handler ends (3 × 150 ms)
    expect(Date.now() - started).toBeLessThan(400);
    expect(first[0]).toMatchObject({ method: 'notifications/test/tick', params: { i: 0 } });
  });

  it('cancels the handler when the client disconnects', async () => {
    const ac = new AbortController();
    const res = await rpcRequest(base, 'x', 'test/slow', { name: 'gone', ticks: 50 }, { signal: ac.signal });
    await readSse(res, (m) => m.length >= 1);
    ac.abort();
    await new Promise((r) => setTimeout(r, 600));
    expect(aborted).toContain('gone');
  });

  it('cancels a JSON request that has not answered yet when the client disconnects', async () => {
    const ac = new AbortController();
    const pending = rpcRequest(base, 'x', 'test/wait', {}, { signal: ac.signal }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 200));
    ac.abort();
    await pending;
    await new Promise((r) => setTimeout(r, 300));
    expect(aborted).toContain('wait');
  });

  it('a request outside the stream selector stays plain JSON and drops notifications', async () => {
    const reply = await rpc(base, 'x', 'test/quick', {});
    expect(reply).toMatchObject({ status: 200, result: { quick: true } });
  });

  it('an error before the first notification is plain JSON, without opening a stream', async () => {
    const res = await rpcRequest(base, 'x', 'test/slow', { name: 'bad', ticks: 1 });
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(((await res.json()) as { error?: unknown }).error).toBeDefined();
  });
});
