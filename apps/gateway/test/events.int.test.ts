import { afterInstant } from '@mcp-gateway/events';
import { startFakeUpstream, type FakeUpstream } from '@mcp-gateway/testkit';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { APPROVAL_META_KEY } from '../src/approvals/service';
import { errorPayload } from '../src/proxy/result';
import { APPROVAL_EVENT } from '../src/mcp/events/approvals';
import { EVENTS_EXTENSION } from '../src/mcp/events/protocol';
import { rpc } from './events-helpers';
import { startHarness, type Harness } from './harness';
import { mcpClient, modernMcpClient, seedRhTenant, type SeededTenant } from './seed';

interface Poll {
  events: Array<{ eventId: string; name: string; timestamp: string; data: Record<string, unknown> }>;
  cursor: string;
  truncated: boolean;
  hasMore: boolean;
  nextPollMs: number;
}

describe('MCP events: events/list and events/poll (F22.4, ADR-032)', () => {
  let h: Harness;
  let up: FakeUpstream;
  let base: string;
  let seeded: SeededTenant;
  let token: string;
  const clients: Client[] = [];

  const setEvents = async (events: Record<string, unknown> | undefined) => {
    await h.services.repos.tenants.update(seeded.tenantId, { settings: (events ? { events } : {}) as never });
    await h.services.registry.invalidate(seeded.tenantId);
  };
  /** A pending approval of `sub`, decided `agoMs` ago (past the settle window). */
  async function decidedApproval(sub: string, status: 'approved' | 'rejected' = 'approved', agoMs = 5_000): Promise<string> {
    const c = await mcpClient(base, await h.token({ tenant: 'acme', sub, roles: ['agent'] }));
    clients.push(c);
    const r = await c.callTool({ name: 'rh_marcacao_delete', arguments: { id: up.data.marcacoes[clients.length % up.data.marcacoes.length]!.id } });
    const approvalId = (errorPayload(r as never).details as { approvalId: string }).approvalId;
    await h.services.repos.approvals.decide(seeded.tenantId, approvalId, { status, decidedBy: sub, note: 'secret note' }, new Date(Date.now() - agoMs));
    return approvalId;
  }
  const poll = (tok: string, params: Record<string, unknown> = {}) => rpc<Poll>(base, tok, 'events/poll', { name: APPROVAL_EVENT, arguments: {}, cursor: null, ...params });

  beforeAll(async () => {
    h = await startHarness();
    up = await startFakeUpstream();
    base = await h.app.listen({ port: 0, host: '127.0.0.1' });
    seeded = await seedRhTenant(h, up, {
      policies: [
        { subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: '*' },
        { subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: 'effect:destructive' },
        { subjectType: 'user', subject: '*', effect: 'require_approval', toolPattern: 'effect:destructive', conditions: { approval: { approver: 'self', ttlSec: 600 } } },
      ],
    });
    token = await h.token({ tenant: 'acme', sub: 'ev-user', roles: ['agent'] });
  });
  afterAll(async () => {
    for (const c of clients) await c.close();
    await h?.teardown();
    await up?.close();
  });

  it('is neither advertised nor served while the tenant has events off', async () => {
    await setEvents(undefined);
    const client = await modernMcpClient(base, token);
    try {
      expect(client.getServerCapabilities()?.extensions?.[EVENTS_EXTENSION]).toBeUndefined();
    } finally {
      await client.close();
    }
    expect((await rpc(base, token, 'events/list')).error?.code).toBe(-32601);
    expect((await poll(token)).error?.code).toBe(-32601);
  });

  it('is advertised in server/discover and lists the approval event when on', async () => {
    await setEvents({ enabled: true });
    const client = await modernMcpClient(base, token);
    try {
      expect(client.getServerCapabilities()?.extensions?.[EVENTS_EXTENSION]).toEqual({});
    } finally {
      await client.close();
    }
    const list = await rpc<{ events: Array<Record<string, unknown>> }>(base, token, 'events/list');
    expect(list.result?.events).toEqual([
      expect.objectContaining({ name: APPROVAL_EVENT, title: 'Approval updated', delivery: ['poll', 'push'], inputSchema: expect.any(Object), payloadSchema: expect.any(Object) }),
    ]);
  });

  it('describes the event in the principal locale', async () => {
    const pt = await h.token({ tenant: 'acme', sub: 'ev-pt', roles: ['agent'], locale: 'pt-BR' });
    const list = await rpc<{ events: Array<{ title: string }> }>(base, pt, 'events/list');
    expect(list.result?.events[0]?.title).toBe('Aprovação atualizada');
  });

  it('a 2025-era client gets method not found', async () => {
    const legacy = await mcpClient(base, token);
    clients.push(legacy);
    await expect(legacy.request({ method: 'events/list', params: {} }, z.any())).rejects.toMatchObject({ code: -32601 });
  });

  it('a null cursor starts now; a decision afterwards arrives once, without arguments or note', async () => {
    const first = await poll(token);
    expect(first.result).toMatchObject({ events: [], truncated: false, hasMore: false, nextPollMs: 5000, cursor: expect.any(String) });
    // decided in the past but committed after the first poll: the cursor started at "now − settle"
    const approvalId = await decidedApproval('ev-user', 'approved', 1_000);
    await new Promise((r) => setTimeout(r, 2_100));
    const second = await poll(token, { cursor: first.result!.cursor });
    expect(second.result?.events).toEqual([
      {
        eventId: `${approvalId}:approved`,
        name: APPROVAL_EVENT,
        timestamp: expect.any(String),
        data: { approvalId, status: 'approved', toolName: 'rh_marcacao_delete', decidedAt: expect.any(String), expiresAt: expect.any(String), url: `http://gateway.test/approvals/${approvalId}` },
      },
    ]);
    expect(JSON.stringify(second.result)).not.toContain('secret note');
    const third = await poll(token, { cursor: second.result!.cursor });
    expect(third.result?.events).toEqual([]);
  });

  it('filters by approvalId and hides other subjects', async () => {
    const mine = await decidedApproval('ev-filter', 'rejected');
    const theirs = await decidedApproval('ev-other');
    const tok = await h.token({ tenant: 'acme', sub: 'ev-filter', roles: ['agent'] });
    const old = await h.services.events.encodeCursor({ name: APPROVAL_EVENT, scope: { tenantId: seeded.tenantId, sub: 'ev-filter' }, approvalId: mine }, afterInstant(Date.now() - 60_000));
    const only = await poll(tok, { arguments: { approvalId: mine }, cursor: old });
    expect(only.result?.events.map((e) => e.eventId)).toEqual([`${mine}:rejected`]);
    const notMine = await poll(tok, { arguments: { approvalId: theirs } });
    expect(notMine.error).toMatchObject({ code: -32023, data: { kind: 'approval' } });
  });

  it('answers the spec errors: unknown event, bad arguments, foreign cursor, missing header', async () => {
    expect((await poll(token, { name: 'nope' })).error).toMatchObject({ code: -32023, data: { kind: 'event' } });
    expect((await poll(token, { arguments: { approvalId: 'not-a-uuid' } })).error?.code).toBe(-32602);
    expect((await poll(token, { arguments: { other: 1 } })).error?.code).toBe(-32602);
    expect((await poll(token, { maxEvents: 'many' })).error?.code).toBe(-32602);
    const foreign = (await poll(await h.token({ tenant: 'acme', sub: 'ev-foreign', roles: ['agent'] }))).result!.cursor;
    expect((await poll(token, { cursor: foreign })).error).toMatchObject({ code: -32602, message: expect.stringContaining('cursor') });
    expect((await poll(token, { cursor: 'v1.garbage.sig' })).error?.code).toBe(-32602);

    const missing = await rpc(base, token, 'events/poll', { name: APPROVAL_EVENT, arguments: {}, cursor: null }, { mcpName: null });
    expect(missing).toMatchObject({ status: 400, error: { code: -32020 } });
    const other = await rpc(base, token, 'events/poll', { name: APPROVAL_EVENT, arguments: {}, cursor: null }, { mcpName: 'other' });
    expect(other).toMatchObject({ status: 400, error: { code: -32020 } });
    const sentinel = `=?base64?${Buffer.from(APPROVAL_EVENT).toString('base64')}?=`;
    expect((await rpc(base, token, 'events/poll', { name: APPROVAL_EVENT, arguments: {}, cursor: null }, { mcpName: sentinel })).status).toBe(200);
  });

  it('marks truncated when maxAgeMs or the replay ceiling moves past the cursor', async () => {
    const sub = { name: APPROVAL_EVENT, scope: { tenantId: seeded.tenantId, sub: 'ev-user' } };
    const hourAgo = await h.services.events.encodeCursor(sub, afterInstant(Date.now() - 3_600_000));
    expect((await poll(token, { cursor: hourAgo, maxAgeMs: 60_000 })).result?.truncated).toBe(true);
    expect((await poll(token, { cursor: hourAgo })).result?.truncated).toBe(false);
    const monthAgo = await h.services.events.encodeCursor(sub, afterInstant(Date.now() - 30 * 86_400_000));
    expect((await poll(token, { cursor: monthAgo })).result?.truncated).toBe(true);
  });

  it('pages with maxEvents and hasMore', async () => {
    const sub = 'ev-pages';
    const ids = [await decidedApproval(sub), await decidedApproval(sub), await decidedApproval(sub)];
    const tok = await h.token({ tenant: 'acme', sub, roles: ['agent'] });
    const start = await h.services.events.encodeCursor({ name: APPROVAL_EVENT, scope: { tenantId: seeded.tenantId, sub } }, afterInstant(Date.now() - 60_000));
    const a = await poll(tok, { cursor: start, maxEvents: 2 });
    expect(a.result).toMatchObject({ hasMore: true });
    expect(a.result?.events).toHaveLength(2);
    const b = await poll(tok, { cursor: a.result!.cursor, maxEvents: 2 });
    expect(b.result).toMatchObject({ hasMore: false });
    expect([...a.result!.events, ...b.result!.events].map((e) => e.data.approvalId).sort()).toEqual(ids.sort());
  });

  it('is served on Omni and virtual servers, not on the observability MCP', async () => {
    expect((await rpc(base, token, 'events/list', {}, { path: '/mcp/omni' })).result?.events).toHaveLength(1);
    const analyst = await h.token({ tenant: 'acme', sub: 'ev-analyst', roles: ['analytics-reader'] });
    expect((await rpc(base, analyst, 'events/list', {}, { path: '/mcp/observability' })).error?.code).toBe(-32601);
  });

  it('isolates tenants: another tenant with events off does not serve them', async () => {
    await seedRhTenant(h, up, { slug: 'globex' });
    const other = await h.token({ tenant: 'globex', sub: 'ev-user', roles: ['agent'] });
    expect((await rpc(base, other, 'events/list')).error?.code).toBe(-32601);
  });

  it('tells a client that declared the extension it can subscribe to the pending approval (F22.7)', async () => {
    await setEvents({ enabled: true });
    const hinted = await h.token({ tenant: 'acme', sub: 'ev-hint', roles: ['agent'] });
    const call = async (capabilities: Record<string, unknown>) => {
      const c = await modernMcpClient(base, hinted, '/mcp', { capabilities: capabilities as never });
      try {
        const r = await c.callTool({ name: 'rh_marcacao_delete', arguments: { id: up.data.marcacoes[0]!.id } });
        // the 2026-07-28 client gets the same state in `_meta` (ADR-031 §4)
        expect((r._meta as Record<string, unknown> | undefined)?.[APPROVAL_META_KEY]).toEqual(errorPayload(r as never).details);
        return errorPayload(r as never);
      } finally {
        await c.close();
      }
    };
    const withExt = await call({ extensions: { [EVENTS_EXTENSION]: {} } });
    const approvalId = (withExt.details as { approvalId: string }).approvalId;
    expect(withExt.details).toMatchObject({ subscribe: { event: APPROVAL_EVENT, arguments: { approvalId } } });
    expect(withExt.message).toContain(`subscribe to the ${APPROVAL_EVENT} event with approvalId ${approvalId}`);

    const without = await call({});
    expect(without.details).not.toHaveProperty('subscribe');
    expect(without.message).not.toContain(APPROVAL_EVENT);

    await setEvents(undefined);
    const off = await call({ extensions: { [EVENTS_EXTENSION]: {} } });
    expect(off.details).not.toHaveProperty('subscribe');
  });

  it('admins read and change the events settings in the Admin API, validated and audited (F22.7)', async () => {
    const admin = await h.adminToken('acme');
    const owner = await h.token({ roles: ['tool-owner'], tenant: 'acme', sub: 'ev-owner' });
    const api = (method: 'GET' | 'PUT', token: string, body?: unknown) =>
      h.app.inject({ method, url: '/admin/v1/settings/events', headers: { authorization: `Bearer ${token}`, 'x-tenant': 'acme' }, ...(body ? { payload: body as object } : {}) });

    await setEvents(undefined);
    expect((await api('GET', admin)).json()).toEqual({ enabled: false, pollIntervalMs: 5000, pollsPerMinute: 120, maxStreamsPerSubject: 5 });
    expect((await api('GET', owner)).statusCode).toBe(403);
    expect((await api('PUT', owner, { enabled: true })).statusCode).toBe(403);

    const bad = await api('PUT', admin, { enabled: true, pollIntervalMs: 10 });
    expect(bad.statusCode).toBe(400);
    expect(JSON.stringify(bad.json())).toContain('events.pollIntervalMs');

    const ok = await api('PUT', admin, { enabled: true, pollIntervalMs: 2000 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ enabled: true, pollIntervalMs: 2000 });
    const [audit] = await h.services.repos.audit.list(seeded.tenantId, { action: 'settings.events.update', limit: 1 });
    expect(audit).toMatchObject({ decision: 'applied', details: { enabled: true } });

    // the data plane picks the change up
    await h.services.registry.invalidate(seeded.tenantId);
    expect((await poll(token)).result?.nextPollMs).toBe(2000);
    await setEvents({ enabled: true });
  });
});
