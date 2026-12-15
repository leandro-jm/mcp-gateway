import { approvalRequests } from '@mcp-gateway/db';
import { startFakeUpstream, type FakeUpstream } from '@mcp-gateway/testkit';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APPROVAL_META_KEY } from '../src/approvals/service';
import { CALL_ID_META } from '../src/proxy/executor';
import { errorPayload } from '../src/proxy/result';
import { startHarness, type Harness } from './harness';
import { mcpClient, seedRhTenant, type SeededTenant } from './seed';

type CallResult = Awaited<ReturnType<Client['callTool']>>;

describe('human approval in the data plane (F21.5, ADR-031)', () => {
  let h: Harness;
  let up: FakeUpstream;
  let base: string;
  let seeded: SeededTenant;
  let admin: string;
  let agent: Client;
  const clients: Client[] = [];

  const adminCall = (method: string, url: string, body?: unknown) =>
    h.app.inject({ method: method as 'GET', url: `/admin/v1${url}`, headers: { authorization: `Bearer ${admin}`, 'x-tenant': 'acme' }, ...(body ? { payload: body as object } : {}) });
  const del = (c: Client, id: string) => c.callTool({ name: 'rh_marcacao_delete', arguments: { id } });
  const details = (r: CallResult) => errorPayload(r as never).details as { status: string; approvalId?: string; url?: string; expiresAt?: string };
  const metaOf = (r: CallResult) => (r._meta as Record<string, unknown> | undefined)?.[APPROVAL_META_KEY];
  const callIdOf = (r: CallResult) => (r._meta as Record<string, string>)[CALL_ID_META]!;
  const approve = (id: string, by = 'user-1') => h.services.repos.approvals.decide(seeded.tenantId, id, { status: 'approved', decidedBy: by, note: null });
  const marcacao = (i: number) => up.data.marcacoes[i]!.id;

  beforeAll(async () => {
    h = await startHarness();
    up = await startFakeUpstream();
    base = await h.app.listen({ port: 0, host: '127.0.0.1' });
    admin = await h.adminToken('acme');
    seeded = await seedRhTenant(h, up, {
      policies: [
        { subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: '*' },
        { subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: 'effect:destructive' },
        { subjectType: 'user', subject: '*', effect: 'require_approval', toolPattern: 'effect:destructive', conditions: { approval: { approver: 'self', ttlSec: 600 } } },
      ],
    });
    agent = await mcpClient(base, await h.token({ tenant: 'acme', sub: 'user-1', roles: ['agent'] }));
    clients.push(agent);
  });
  afterAll(async () => {
    for (const c of clients) await c.close();
    await h?.teardown();
    await up?.close();
  });

  it('a covered call is held until approved, then runs once with the same arguments', async () => {
    const first = await del(agent, marcacao(0));
    expect(first.isError).toBe(true);
    const pending = details(first);
    expect(errorPayload(first as never)).toMatchObject({ error: 'APPROVAL_REQUIRED' });
    expect(pending).toMatchObject({ status: 'pending', approvalId: expect.any(String), url: `http://gateway.test/approvals/${pending.approvalId}` });
    const text = (first.content as Array<{ text: string }>)[0]!.text;
    expect(text).toContain(pending.url);
    expect(text).toContain('the same arguments');
    // the client host reads the same state from `_meta`, without parsing the model's text
    expect(metaOf(first)).toEqual({ status: 'pending', approvalId: pending.approvalId, url: pending.url, expiresAt: pending.expiresAt });

    // repeating before the decision reuses the same request
    expect(details(await del(agent, marcacao(0)))).toMatchObject({ status: 'pending', approvalId: pending.approvalId });
    const before = up.data.marcacoes.length;
    expect(before).toBeGreaterThan(0);

    // the preview keeps the (redacted) arguments for the approver, encrypted at rest
    const row = await h.services.repos.approvals.get(seeded.tenantId, pending.approvalId!);
    expect(row).toMatchObject({ status: 'pending', requesterSub: 'user-1', toolName: 'rh_marcacao_delete', toolEffect: 'destructive', approverKind: 'self' });
    expect(row!.argsPreview).not.toContain(marcacao(0));
    expect(await h.services.approvals.readPreview(seeded.tenantId, row!)).toEqual({ args: { id: marcacao(0) } });

    expect(await approve(pending.approvalId!)).toMatchObject({ status: 'approved' });
    // other arguments are not covered by that approval
    const other = await del(agent, marcacao(1));
    expect(details(other)).toMatchObject({ status: 'pending' });
    expect(details(other).approvalId).not.toBe(pending.approvalId);

    const ran = await del(agent, marcacao(0));
    expect(ran.isError).toBeFalsy();
    expect(up.data.marcacoes.length).toBe(before - 1);
    expect(await h.services.repos.approvals.get(seeded.tenantId, pending.approvalId!)).toMatchObject({
      status: 'consumed',
      consumedCallId: callIdOf(ran),
      argsPreview: null,
    });

    // single use: the same call needs a new approval
    const again = details(await del(agent, marcacao(0)));
    expect(again.status).toBe('pending');
    expect(again.approvalId).not.toBe(pending.approvalId);

    // call events and audit keep the outcome, never the arguments
    await h.services.callEvents.flush();
    const ev = await h.services.repos.callEvents.get(seeded.tenantId, callIdOf(ran));
    expect(ev).toMatchObject({ decision: 'allow', approval: { required: true, outcome: 'approved', via: 'queue', requestId: pending.approvalId } });
    const held = await h.services.repos.callEvents.get(seeded.tenantId, callIdOf(first));
    expect(held).toMatchObject({ decision: 'deny', errorCode: 'APPROVAL_REQUIRED', errorStage: 'authz', approval: { outcome: 'pending' } });
    const denied = await h.services.repos.audit.list(seeded.tenantId, { decision: 'deny' });
    expect(denied.find((a) => a.details && (a.details as { reason?: string }).reason === 'approval_required')).toBeDefined();
  });

  it('a rejection or expiry is reported once; the next call opens a new request', async () => {
    const id = marcacao(2);
    const first = details(await del(agent, id));
    await h.services.repos.approvals.decide(seeded.tenantId, first.approvalId!, { status: 'rejected', decidedBy: 'user-1', note: 'no' });
    const rejected = await del(agent, id);
    expect(details(rejected)).toMatchObject({ status: 'rejected', approvalId: first.approvalId });
    expect(metaOf(rejected)).toEqual({ status: 'rejected', approvalId: first.approvalId });
    const second = details(await del(agent, id));
    expect(second.status).toBe('pending');
    expect(second.approvalId).not.toBe(first.approvalId);

    await h.services.db.update(approvalRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(approvalRequests.id, second.approvalId!));
    expect(details(await del(agent, id))).toMatchObject({ status: 'expired', approvalId: second.approvalId });
    expect(details(await del(agent, id)).status).toBe('pending');
    // an approval decided after it expired is refused
    expect(await approve(second.approvalId!)).toBeUndefined();
  });

  it('a service account cannot get a self approval; a role approver works for it', async () => {
    const bot = await mcpClient(base, await h.token({ tenant: 'acme', sub: 'svc-bot', roles: ['agent'] }, { userKind: 'service' }));
    clients.push(bot);
    const r = await del(bot, marcacao(3));
    expect(details(r)).toEqual({ status: 'unavailable' });
    expect(metaOf(r)).toEqual({ status: 'unavailable' });
    expect((await h.services.repos.approvals.list(seeded.tenantId, { requesterSub: 'svc-bot' })).length).toBe(0);

    const rule = await adminCall('POST', '/policies', {
      subjectType: 'user',
      subject: 'svc-bot',
      effect: 'require_approval',
      toolPattern: 'rh_marcacao_delete',
      conditions: { approval: { approver: 'role', role: 'rh-gestor' } },
    });
    expect(rule.statusCode).toBe(201);
    const held = details(await del(bot, marcacao(3)));
    expect(held.status).toBe('pending');
    expect(await h.services.repos.approvals.get(seeded.tenantId, held.approvalId!)).toMatchObject({ approverKind: 'role', approverRole: 'rh-gestor' });
    await approve(held.approvalId!, 'gestor');
    expect((await del(bot, marcacao(3))).isError).toBeFalsy();
    await adminCall('DELETE', `/policies/${rule.json().id}`);
  });

  it('the pending cap per subject is enforced', async () => {
    const setCap = async (settings: Record<string, unknown>) => {
      await h.services.repos.tenants.update(seeded.tenantId, { settings: settings as never });
      await h.services.registry.invalidate(seeded.tenantId);
    };
    await setCap({ approvals: { maxPendingPerSubject: 1 } });
    const capped = await mcpClient(base, await h.token({ tenant: 'acme', sub: 'user-cap', roles: ['agent'] }));
    clients.push(capped);
    expect(details(await del(capped, marcacao(4))).status).toBe('pending');
    const second = await del(capped, marcacao(5));
    expect(details(second)).toEqual({ status: 'unavailable' });
    expect((second.content as Array<{ text: string }>)[0]!.text).toContain('limit 1');
    await setCap({});
  });

  it('the playground approves the caller’s own call; a simulated subject or an API token does not', async () => {
    const session = await h.token({ tenant: 'acme', sub: 'admin-person', roles: ['gateway-admin', 'agent'] }, { kind: 'session' });
    const api = await h.token({ tenant: 'acme', sub: 'admin-person', roles: ['gateway-admin', 'agent'] });
    const play = (token: string, body: Record<string, unknown>) =>
      h.app.inject({ method: 'POST', url: '/admin/v1/playground/call', headers: { authorization: `Bearer ${token}`, 'x-tenant': 'acme' }, payload: body });
    const body = { tool: 'rh_marcacao_delete', arguments: { id: marcacao(6) } };

    const viaApi = (await play(api, body)).json();
    expect(viaApi.decision).toBe('error');
    expect(JSON.parse(viaApi.result.content[0].text)).toMatchObject({ error: 'APPROVAL_REQUIRED', details: { status: 'pending' } });
    const simulated = (await play(session, { ...body, subject: { sub: 'someone-else', roles: ['agent'] } })).json();
    expect(JSON.parse(simulated.result.content[0].text)).toMatchObject({ error: 'APPROVAL_REQUIRED' });

    const own = (await play(session, body)).json();
    expect(own).toMatchObject({ decision: 'allow', status: 204 });
  });

  it('Admin API (F21.6): the requester lists, reads and decides its own request from a session', async () => {
    const session = await h.token({ tenant: 'acme', sub: 'user-1', roles: ['agent'] }, { kind: 'session' });
    const api = await h.token({ tenant: 'acme', sub: 'user-1', roles: ['agent'] });
    const as = (token: string, method: string, url: string, body?: unknown) =>
      h.app.inject({ method: method as 'GET', url: `/admin/v1${url}`, headers: { authorization: `Bearer ${token}`, 'x-tenant': 'acme' }, ...(body ? { payload: body as object } : {}) });

    // a person with only the agent role signs in to the Admin UI to decide; nothing else opens up
    expect((await as(session, 'GET', '/me')).json()).toMatchObject({ sub: 'user-1', isAdmin: false, isOwner: false });
    expect((await as(session, 'GET', '/tools')).statusCode).toBe(403);
    expect((await as(session, 'GET', '/policies')).statusCode).toBe(403);

    const held = details(await del(agent, marcacao(7)));
    const list = (await as(session, 'GET', '/approvals?status=pending')).json();
    expect(list.items.map((i: { id: string }) => i.id)).toContain(held.approvalId);
    const one = (await as(session, 'GET', `/approvals/${held.approvalId}`)).json();
    expect(one).toMatchObject({
      status: 'pending',
      canDecide: true,
      approver: { kind: 'self', role: null },
      tool: { name: 'rh_marcacao_delete', effect: 'destructive' },
      args: { id: marcacao(7) },
      url: held.url,
    });

    // the agent's own API token cannot approve (T20)
    const self = await as(api, 'POST', `/approvals/${held.approvalId}/approve`, {});
    expect(self.statusCode).toBe(403);
    expect(self.json().message).toContain('session');
    // someone else cannot even see it
    const other = await h.token({ tenant: 'acme', sub: 'user-2', roles: ['agent'] }, { kind: 'session' });
    expect((await as(other, 'GET', `/approvals/${held.approvalId}`)).statusCode).toBe(404);
    expect((await as(other, 'POST', `/approvals/${held.approvalId}/approve`, {})).statusCode).toBe(404);
    expect((await as(other, 'GET', '/approvals?scope=all')).statusCode).toBe(403);

    const ok = await as(session, 'POST', `/approvals/${held.approvalId}/approve`, { note: 'checked' });
    expect(ok.json()).toMatchObject({ status: 'approved', decidedBy: 'user-1', note: 'checked', canDecide: false });
    expect((await as(session, 'POST', `/approvals/${held.approvalId}/reject`, {})).statusCode).toBe(400);
    const [audit] = await h.services.repos.audit.list(seeded.tenantId, { action: 'approval.approve' });
    expect(audit).toMatchObject({ subject: 'user-1', toolName: 'rh_marcacao_delete', details: { approvalId: held.approvalId, approver: 'self' } });
    expect(JSON.stringify(audit!.details)).not.toContain('checked');

    expect((await del(agent, marcacao(7))).isError).toBeFalsy();
    expect((await as(session, 'GET', `/approvals/${held.approvalId}`)).json()).toMatchObject({ status: 'consumed' });
    expect((await as(session, 'GET', `/approvals/${held.approvalId}`)).json().args).toBeUndefined();
  });
});
