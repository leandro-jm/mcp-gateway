import { startFakeUpstream, type FakeUpstream } from '@mcp-gateway/testkit';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorPayload } from '../src/proxy/result';
import { APPROVAL_EVENT } from '../src/mcp/events/approvals';
import { readSse, rpc, rpcRequest } from './events-helpers';
import { startHarness, startInfra, type Harness, type Infra } from './harness';
import { mcpClient, seedRhTenant, type SeededTenant } from './seed';

type Message = Record<string, unknown> & { method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> };

const SUB_META = 'io.modelcontextprotocol/subscriptionId';

describe('MCP events: events/stream (F22.6, ADR-032)', () => {
  let infra: Infra;
  let a: Harness;
  let b: Harness;
  let up: FakeUpstream;
  let baseA: string;
  let baseB: string;
  let seeded: SeededTenant;
  const clients: Client[] = [];
  let marcacao = 0;

  const setEvents = async (events: Record<string, unknown>) => {
    await a.services.repos.tenants.update(seeded.tenantId, { settings: { events } as never });
    await a.services.registry.invalidate(seeded.tenantId);
  };
  /** Opens an approval request of `sub` through a tool call; returns its id. */
  async function pendingApproval(sub: string): Promise<string> {
    const c = await mcpClient(baseA, await a.token({ tenant: 'acme', sub, roles: ['agent'] }));
    clients.push(c);
    const r = await c.callTool({ name: 'rh_marcacao_delete', arguments: { id: up.data.marcacoes[marcacao++ % up.data.marcacoes.length]!.id } });
    return (errorPayload(r as never).details as { approvalId: string }).approvalId;
  }
  /** The requester approves on replica `h` (Admin UI login), which publishes the wake-up. */
  async function approveVia(h: Harness, sub: string, approvalId: string): Promise<void> {
    const session = await h.token({ tenant: 'acme', sub, roles: ['agent'] }, { kind: 'session' });
    const res = await h.app.inject({ method: 'POST', url: `/admin/v1/approvals/${approvalId}/approve`, headers: { authorization: `Bearer ${session}`, 'x-tenant': 'acme' }, payload: {} });
    expect(res.statusCode).toBe(200);
  }
  const open = (base: string, token: string, params: Record<string, unknown> = {}, signal?: AbortSignal) =>
    rpcRequest(base, token, 'events/stream', { name: APPROVAL_EVENT, arguments: {}, cursor: null, heartbeatMs: 10_000, ...params }, { id: 42, ...(signal ? { signal } : {}) });
  const methods = (m: Message[]) => m.map((x) => x.method ?? 'result');

  beforeAll(async () => {
    infra = await startInfra();
    a = await startHarness({ infra });
    // a second replica: same database, Redis and master key
    b = await startHarness({ infra, env: { GATEWAY_MASTER_KEY: a.config.GATEWAY_MASTER_KEY } });
    up = await startFakeUpstream();
    baseA = await a.app.listen({ port: 0, host: '127.0.0.1' });
    baseB = await b.app.listen({ port: 0, host: '127.0.0.1' });
    seeded = await seedRhTenant(a, up, {
      policies: [
        { subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: '*' },
        { subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: 'effect:destructive' },
        { subjectType: 'user', subject: '*', effect: 'require_approval', toolPattern: 'effect:destructive', conditions: { approval: { approver: 'self', ttlSec: 600 } } },
      ],
    });
    await setEvents({ enabled: true });
    await b.services.registry.invalidate(seeded.tenantId);
  }, 240_000);
  afterAll(async () => {
    for (const c of clients) await c.close();
    await b?.teardown();
    await a?.teardown();
    await up?.close();
    await infra?.stop();
  });

  it('lists push next to poll', async () => {
    const token = await a.token({ tenant: 'acme', sub: 'st-list', roles: ['agent'] });
    const list = await rpc<{ events: Array<{ delivery: string[] }> }>(baseA, token, 'events/list');
    expect(list.result?.events[0]?.delivery).toEqual(['poll', 'push']);
  });

  it('an invalid subscription is a JSON-RPC error and opens no stream', async () => {
    const token = await a.token({ tenant: 'acme', sub: 'st-bad', roles: ['agent'] });
    const res = await open(baseA, token, { name: 'nope' });
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(((await res.json()) as { error: { code: number } }).error.code).toBe(-32023);
  });

  it('confirms with active, then delivers a decision made on another replica', async () => {
    const sub = 'st-cross';
    const token = await a.token({ tenant: 'acme', sub, roles: ['agent'] });
    const approvalId = await pendingApproval(sub);
    const ac = new AbortController();
    const res = await open(baseB, token, { arguments: { approvalId } }, ac.signal);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const started = Date.now();
    let approved = false;
    const messages = (await readSse(
      res,
      (m) => {
        if (m.length >= 1 && !approved) {
          approved = true;
          void approveVia(a, sub, approvalId);
        }
        return m.some((x) => x.method === 'notifications/events/event');
      },
      9_000,
    )) as Message[];
    ac.abort();
    expect(methods(messages)[0]).toBe('notifications/events/active');
    expect(messages[0]!.params).toMatchObject({ truncated: false, heartbeatMs: 10_000, cursor: expect.any(String), _meta: { [SUB_META]: 42 } });
    const event = messages.find((x) => x.method === 'notifications/events/event')!;
    expect(event.params).toMatchObject({ eventId: `${approvalId}:approved`, name: APPROVAL_EVENT, cursor: expect.any(String), data: { status: 'approved' }, _meta: { [SUB_META]: 42 } });
    // woken by pub/sub: well before the 10 s heartbeat
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it('resumes from a cursor taken on a stream with poll, without repeating', async () => {
    const sub = 'st-resume';
    const token = await a.token({ tenant: 'acme', sub, roles: ['agent'] });
    const ac = new AbortController();
    const res = await open(baseA, token, {}, ac.signal);
    const [active] = (await readSse(res, (m) => m.length >= 1)) as Message[];
    ac.abort();
    const id = await pendingApproval(sub);
    await a.services.repos.approvals.decide(seeded.tenantId, id, { status: 'rejected', decidedBy: sub, note: null });
    await new Promise((r) => setTimeout(r, 2_200));
    const polled = await rpc<{ events: Array<{ eventId: string }>; cursor: string }>(baseA, token, 'events/poll', { name: APPROVAL_EVENT, arguments: {}, cursor: active!.params!.cursor });
    expect(polled.result?.events.map((e) => e.eventId)).toEqual([`${id}:rejected`]);
  });

  it('sends a heartbeat that advances the cursor when nothing happens', async () => {
    const token = await a.token({ tenant: 'acme', sub: 'st-beat', roles: ['agent'] });
    const ac = new AbortController();
    const res = await open(baseA, token, {}, ac.signal);
    const messages = (await readSse(res, (m) => m.some((x) => x.method === 'notifications/events/heartbeat'), 14_000)) as Message[];
    ac.abort();
    const beat = messages.find((x) => x.method === 'notifications/events/heartbeat')!;
    expect(beat.params).toMatchObject({ cursor: expect.any(String), _meta: { [SUB_META]: 42 } });
    expect(beat.params!.cursor).not.toBe(messages[0]!.params!.cursor);
  }, 30_000);

  it('caps open streams per subject and releases the slot on disconnect', async () => {
    await setEvents({ enabled: true, maxStreamsPerSubject: 1 });
    const token = await a.token({ tenant: 'acme', sub: 'st-cap', roles: ['agent'] });
    const ac = new AbortController();
    const first = await open(baseA, token, {}, ac.signal);
    await readSse(first, (m) => m.length >= 1);
    const second = await open(baseA, token);
    expect(((await second.json()) as { error: { code: number; data: unknown } }).error).toMatchObject({ code: -32025, data: { limit: 'streams', max: 1 } });
    ac.abort();
    await new Promise((r) => setTimeout(r, 300));
    const ac2 = new AbortController();
    const third = await open(baseA, token, {}, ac2.signal);
    expect(third.headers.get('content-type')).toContain('text/event-stream');
    ac2.abort();
    await setEvents({ enabled: true });
  });

  it('terminates with NotFound when the tenant turns events off', async () => {
    const token = await a.token({ tenant: 'acme', sub: 'st-off', roles: ['agent'] });
    const res = await open(baseA, token);
    const messages = (await readSse(
      res,
      (m) => {
        if (m.length === 1) void setEvents({ enabled: false });
        return m.some((x) => x.method === 'notifications/events/terminated');
      },
      25_000,
    )) as Message[];
    expect(messages.find((x) => x.method === 'notifications/events/terminated')!.params).toMatchObject({ error: { code: -32023, data: { kind: 'event' } } });
    await setEvents({ enabled: true });
    await b.services.registry.invalidate(seeded.tenantId);
  }, 40_000);

  it('opens and closes 1000 streams without leaking slots or Redis connections', async () => {
    const token = await a.token({ tenant: 'acme', sub: 'st-churn', roles: ['agent'] });
    await setEvents({ enabled: true, maxStreamsPerSubject: 50 });
    const clientsBefore = String(await a.services.redis.client('LIST')).split('\n').filter(Boolean).length;
    const once = async () => {
      const ac = new AbortController();
      const res = await open(baseA, token, {}, ac.signal);
      await readSse(res, (m) => m.length >= 1);
      ac.abort();
    };
    for (let i = 0; i < 1000; i += 25) await Promise.all(Array.from({ length: 25 }, once));
    await new Promise((r) => setTimeout(r, 500));
    expect(a.services.events.streams!.open).toBe(0);
    const clientsAfter = String(await a.services.redis.client('LIST')).split('\n').filter(Boolean).length;
    expect(clientsAfter).toBeLessThanOrEqual(clientsBefore + 1);
    await setEvents({ enabled: true });
  }, 120_000);

  it('on shutdown ends every stream with its final result, never terminated', async () => {
    const token = await b.token({ tenant: 'acme', sub: 'st-down', roles: ['agent'] });
    const res = await open(baseB, token);
    const messages = (await readSse(
      res,
      (m) => {
        if (m.length === 1) void b.services.events.streams!.close();
        return m.some((x) => x.result !== undefined);
      },
      8_000,
    )) as Message[];
    expect(methods(messages)).not.toContain('notifications/events/terminated');
    expect(messages.at(-1)).toMatchObject({ id: 42, result: { resultType: 'complete', _meta: { [SUB_META]: 42 } } });
    // the replica takes no new stream while it drains
    const again = await open(baseB, token);
    expect(((await again.json()) as { error: { code: number } }).error.code).toBe(-32025);
  });
});
