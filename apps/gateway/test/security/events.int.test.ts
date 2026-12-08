import { afterInstant } from '@mcp-gateway/events';
import { startFakeUpstream, type FakeUpstream } from '@mcp-gateway/testkit';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APPROVAL_EVENT } from '../../src/mcp/events/approvals';
import { errorPayload } from '../../src/proxy/result';
import { readSse, rpc, rpcRequest } from '../events-helpers';
import { startHarness, type Harness } from '../harness';
import { mcpClient, seedRhTenant, type SeededTenant } from '../seed';

type Message = Record<string, unknown> & { method?: string; params?: Record<string, unknown> };
interface Poll {
  events: Array<{ eventId: string; data: Record<string, unknown> }>;
  cursor: string;
  nextPollMs: number;
}

const REPLICA_CAP = 4;
const ON = { enabled: true, maxStreamsPerSubject: 50 };

/**
 * MCP events threats (ADR-003 T23–T25, ADR-032): events of another principal or tenant, exhaustion
 * through streams and polls, and a stream that outlives the access that opened it.
 */
describe('security: MCP events (T23–T25)', () => {
  let h: Harness;
  let up: FakeUpstream;
  let base: string;
  let acme: SeededTenant;
  let globex: SeededTenant;
  const clients: Client[] = [];
  let marcacao = 0;

  const setEvents = async (t: SeededTenant, events: Record<string, unknown>) => {
    await h.services.repos.tenants.update(t.tenantId, { settings: { events } as never });
    await h.services.registry.invalidate(t.tenantId);
  };
  /** An approval of `sub` in `tenant`, decided 5 s ago with a note, past the settle window. */
  async function decided(tenant: string, sub: string, t: SeededTenant): Promise<{ id: string; argument: string }> {
    const c = await mcpClient(base, await h.token({ tenant, sub, roles: ['agent'] }));
    clients.push(c);
    const argument = up.data.marcacoes[marcacao++ % up.data.marcacoes.length]!.id;
    const r = await c.callTool({ name: 'rh_marcacao_delete', arguments: { id: argument } });
    const id = (errorPayload(r as never).details as { approvalId: string }).approvalId;
    await h.services.repos.approvals.decide(t.tenantId, id, { status: 'approved', decidedBy: sub, note: 'confidential note' }, new Date(Date.now() - 5_000));
    return { id, argument };
  }
  const poll = (token: string, params: Record<string, unknown> = {}) => rpc<Poll>(base, token, 'events/poll', { name: APPROVAL_EVENT, arguments: {}, cursor: null, ...params });
  const hourAgo = (t: SeededTenant, sub: string) => h.services.events.encodeCursor({ name: APPROVAL_EVENT, scope: { tenantId: t.tenantId, sub } }, afterInstant(Date.now() - 3_600_000));
  const open = (token: string, signal?: AbortSignal) =>
    rpcRequest(base, token, 'events/stream', { name: APPROVAL_EVENT, arguments: {}, cursor: null, heartbeatMs: 10_000 }, { id: 7, ...(signal ? { signal } : {}) });
  const terminated = (m: Message[]) => m.find((x) => x.method === 'notifications/events/terminated')?.params;
  /** Opens a stream, runs `cut` once it is active and returns what arrived until it terminated. */
  async function cutOff(token: string, cut: () => Promise<void>): Promise<Message[]> {
    const res = await open(token);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    let fired = false;
    return (await readSse(
      res,
      (m) => {
        if (!fired && m.length >= 1) {
          fired = true;
          void cut();
        }
        return terminated(m as Message[]) !== undefined;
      },
      25_000,
    )) as Message[];
  }

  beforeAll(async () => {
    h = await startHarness({ env: { EVENTS_MAX_STREAMS_PER_REPLICA: String(REPLICA_CAP) } });
    up = await startFakeUpstream();
    base = await h.app.listen({ port: 0, host: '127.0.0.1' });
    const policies: NonNullable<Parameters<typeof seedRhTenant>[2]>['policies'] = [
      { subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: '*' },
      { subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: 'effect:destructive' },
      { subjectType: 'user', subject: '*', effect: 'require_approval', toolPattern: 'effect:destructive', conditions: { approval: { approver: 'self', ttlSec: 600 } } },
    ];
    acme = await seedRhTenant(h, up, { policies });
    globex = await seedRhTenant(h, up, { slug: 'globex', policies });
    await setEvents(acme, ON);
    await setEvents(globex, ON);
  }, 120_000);
  afterAll(async () => {
    for (const c of clients) await c.close();
    await h?.teardown();
    await up?.close();
  });

  describe('T23: events of another principal or tenant', () => {
    it('a subject never sees the decisions of another subject or of the same name in another tenant', async () => {
      const victim = await decided('acme', 'victim', acme);
      const twin = await decided('globex', 'victim', globex);
      const attacker = await h.token({ tenant: 'acme', sub: 'attacker', roles: ['agent'] });
      expect((await poll(attacker, { cursor: await hourAgo(acme, 'attacker') })).result?.events).toEqual([]);

      const own = await h.token({ tenant: 'acme', sub: 'victim', roles: ['agent'] });
      const mine = (await poll(own, { cursor: await hourAgo(acme, 'victim') })).result!.events.map((e) => e.data.approvalId);
      expect(mine).toContain(victim.id);
      expect(mine).not.toContain(twin.id);
    });

    it('an approvalId of another subject or tenant is NotFound, like one that does not exist', async () => {
      const other = await decided('acme', 'owner-a', acme);
      const foreign = await decided('globex', 'owner-b', globex);
      const attacker = await h.token({ tenant: 'acme', sub: 'attacker', roles: ['agent'] });
      for (const approvalId of [other.id, foreign.id, '00000000-0000-4000-8000-000000000000']) {
        expect((await poll(attacker, { arguments: { approvalId } })).error).toMatchObject({ code: -32023, data: { kind: 'approval' } });
      }
      // the same through events/stream: a JSON-RPC error and no stream
      const res = await rpcRequest(base, attacker, 'events/stream', { name: APPROVAL_EVENT, arguments: { approvalId: other.id }, cursor: null }, { id: 8 });
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(((await res.json()) as { error: { code: number } }).error.code).toBe(-32023);
    });

    it('a cursor of another subject or tenant, or a tampered one, is InvalidParams', async () => {
      const attacker = await h.token({ tenant: 'acme', sub: 'attacker', roles: ['agent'] });
      const victimCursor = await hourAgo(acme, 'victim');
      expect((await poll(attacker, { cursor: victimCursor })).error?.code).toBe(-32602);
      // the victim's twin in globex cannot use the acme cursor either (other tenant key and scope)
      const twin = await h.token({ tenant: 'globex', sub: 'victim', roles: ['agent'] });
      expect((await poll(twin, { cursor: victimCursor })).error?.code).toBe(-32602);

      const own = await hourAgo(acme, 'attacker');
      const [v, payload, mac] = own.split('.');
      const forged = JSON.parse(Buffer.from(payload!, 'base64url').toString()) as Record<string, unknown>;
      const tampered = `${v}.${Buffer.from(JSON.stringify({ ...forged, a: 0 })).toString('base64url')}.${mac}`;
      expect((await poll(attacker, { cursor: tampered })).error?.code).toBe(-32602);
      const flipped = `${v}.${payload}.${mac!.slice(0, -2)}${mac!.endsWith('AA') ? 'BB' : 'AA'}`;
      expect((await poll(attacker, { cursor: flipped })).error?.code).toBe(-32602);
    });

    it('the payload carries no arguments, preview or decision note', async () => {
      const { id, argument } = await decided('acme', 'payload-check', acme);
      const token = await h.token({ tenant: 'acme', sub: 'payload-check', roles: ['agent'] });
      const r = await poll(token, { arguments: { approvalId: id }, cursor: await hourAgo(acme, 'payload-check') });
      const [event] = r.result!.events;
      expect(Object.keys(event!.data).sort()).toEqual(['approvalId', 'decidedAt', 'expiresAt', 'status', 'toolName', 'url']);
      const text = JSON.stringify(r.result);
      expect(text).not.toContain(argument);
      expect(text).not.toContain('confidential note');
    });

    it('a stream does not push a decision of another subject of the same tenant', async () => {
      const token = await h.token({ tenant: 'acme', sub: 'quiet', roles: ['agent'] });
      const ac = new AbortController();
      const messages = (await readSse(
        await open(token, ac.signal),
        (m) => {
          if (m.length === 1) void decided('acme', 'noisy', acme).then(() => h.services.events.streams?.wake(acme.tenantId));
          return m.some((x) => (x as Message).method === 'notifications/events/heartbeat');
        },
        20_000,
      )) as Message[];
      ac.abort();
      expect(messages.map((m) => m.method)).not.toContain('notifications/events/event');
    }, 30_000);
  });

  describe('T24: exhaustion through polls and streams', () => {
    it('polls beyond the tenant budget get ResourceExhausted, and the budget is per subject', async () => {
      await setEvents(acme, { ...ON, pollsPerMinute: 2 });
      const token = await h.token({ tenant: 'acme', sub: 'poller', roles: ['agent'] });
      expect((await poll(token)).result).toBeDefined();
      expect((await poll(token)).result).toBeDefined();
      expect((await poll(token)).error).toMatchObject({ code: -32025, data: { limit: 'polls' } });
      const other = await h.token({ tenant: 'acme', sub: 'other-poller', roles: ['agent'] });
      expect((await poll(other)).result).toBeDefined();
      await setEvents(acme, ON);
    });

    it('caps maxEvents and never recommends polling faster than the floor', async () => {
      const sub = 'bulk';
      for (let i = 0; i < 3; i++) await decided('acme', sub, acme);
      const token = await h.token({ tenant: 'acme', sub, roles: ['agent'] });
      const r = await poll(token, { maxEvents: 1_000_000, cursor: await hourAgo(acme, sub) });
      expect(r.result?.events).toHaveLength(3);
      expect((await poll(token, { maxEvents: 0 })).error?.code).toBe(-32602);
      // the floor is the lowest setting; one below it (refused by the Admin API) fails closed
      await setEvents(acme, { ...ON, pollIntervalMs: 1_000 });
      try {
        expect((await poll(token)).result?.nextPollMs).toBe(1_000);
        await setEvents(acme, { ...ON, pollIntervalMs: 10 });
        expect((await poll(token)).error?.code).toBe(-32601);
      } finally {
        await setEvents(acme, ON);
      }
    });

    it('caps open streams per replica and frees the slots when clients go away', async () => {
      const controllers: AbortController[] = [];
      for (let i = 0; i < REPLICA_CAP; i++) {
        const ac = new AbortController();
        controllers.push(ac);
        const res = await open(await h.token({ tenant: 'acme', sub: `crowd-${i}`, roles: ['agent'] }), ac.signal);
        expect(res.headers.get('content-type')).toContain('text/event-stream');
        await readSse(res, (m) => m.length >= 1);
      }
      expect(h.services.events.streams?.open).toBe(REPLICA_CAP);
      // another tenant, another subject: the replica ceiling still holds
      const late = await open(await h.token({ tenant: 'globex', sub: 'late', roles: ['agent'] }));
      expect(((await late.json()) as { error: unknown }).error).toMatchObject({ code: -32025, data: { limit: 'streams' } });

      for (const ac of controllers) ac.abort();
      await expect.poll(() => h.services.events.streams?.open, { timeout: 5_000 }).toBe(0);
    });
  });

  describe('T25: a stream that outlives the access that opened it', () => {
    it('a revoked token ends the stream with Forbidden', async () => {
      const token = await h.token({ tenant: 'acme', sub: 'st-revoked', roles: ['agent'] });
      const messages = await cutOff(token, async () => {
        const user = await h.services.repos.auth.findUser('st-revoked');
        const [t] = await h.services.repos.auth.listTokens(user!.id);
        h.services.verifier.forget(await h.services.repos.auth.revokeToken(user!.id, t!.id));
      });
      expect(terminated(messages)).toMatchObject({ error: { code: -32024 } });
    }, 30_000);

    it('a disabled user ends the stream with Forbidden', async () => {
      const token = await h.token({ tenant: 'acme', sub: 'st-disabled', roles: ['agent'] });
      const messages = await cutOff(token, async () => {
        const user = await h.services.repos.auth.findUser('st-disabled');
        await h.services.repos.users.update(user!.tenantId!, user!.id, { status: 'disabled' });
        h.services.verifier.clear();
      });
      expect(terminated(messages)).toMatchObject({ error: { code: -32024 } });
    }, 30_000);

    it('a suspended tenant ends the stream with Forbidden', async () => {
      const token = await h.token({ tenant: 'globex', sub: 'st-suspended', roles: ['agent'] });
      const messages = await cutOff(token, async () => {
        await h.services.repos.tenants.update(globex.tenantId, { status: 'suspended' });
        await h.services.registry.invalidate(globex.tenantId);
      });
      expect(terminated(messages)).toMatchObject({ error: { code: -32024 } });
      await h.services.repos.tenants.update(globex.tenantId, { status: 'active' });
      await h.services.registry.invalidate(globex.tenantId);
    }, 30_000);

    it('events turned off end the stream with NotFound', async () => {
      const token = await h.token({ tenant: 'acme', sub: 'st-off', roles: ['agent'] });
      const messages = await cutOff(token, () => setEvents(acme, { ...ON, enabled: false }));
      expect(terminated(messages)).toMatchObject({ error: { code: -32023, data: { kind: 'event' } } });
      await setEvents(acme, ON);
    }, 30_000);

    it('every ended stream released its slot', () => {
      expect(h.services.events.streams?.open).toBe(0);
    });
  });
});
