import type { JsonObject } from '@mcp-gateway/db';
import { tools as toolsTable } from '@mcp-gateway/db';
import { startFakeUpstream, type FakeUpstream } from '@mcp-gateway/testkit';
import { infer, META_KEYS, type ToolLike } from '@mcp-ui-kit/view-spec';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorPayload } from '../../src/proxy/result';
import { startHarness, type Harness } from '../harness';
import { mintOAuthToken } from '../oauth-helpers';
import { mcpClient, modernMcpClient, seedRhTenant, type SeededTenant } from '../seed';

type CallResult = Awaited<ReturnType<Client['callTool']>>;

const UI = { capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } } };

const APAGAR = `
name: rh_apagar_marcacao
description: Apaga uma marcação de ponto
input:
  type: object
  required: [id]
  properties:
    id: { type: string }
steps:
  - id: apagar
    tool: rh_marcacao_delete
    args: { id: "$input.id" }
output: '{"ok": true}'
`;

/**
 * Human approval threats (ADR-003 T20–T22, ADR-031): the agent approving itself, an approval
 * replayed or swapped onto another call, and an approval screen that misleads the person.
 */
describe('security: human approval (T20–T22)', () => {
  let h: Harness;
  let up: FakeUpstream;
  let base: string;
  let seeded: SeededTenant;
  let admin: string;
  const clients: Client[] = [];

  const as = (token: string, method: string, url: string, body?: unknown, tenant = 'acme') =>
    h.app.inject({ method: method as 'GET', url: `/admin/v1${url}`, headers: { authorization: `Bearer ${token}`, 'x-tenant': tenant }, ...(body ? { payload: body as object } : {}) });
  const details = (r: CallResult) => (errorPayload(r as never).details ?? {}) as { status?: string; approvalId?: string };
  const deletes = () => up.requests.filter((r) => r.method === 'DELETE').length;
  const marcacao = (i: number) => up.data.marcacoes[i]!.id;
  const client = async (sub: string, roles = ['agent']) => {
    const c = await mcpClient(base, await h.token({ tenant: 'acme', sub, roles }));
    clients.push(c);
    return c;
  };
  const session = (sub: string, roles = ['agent'], tenant = 'acme') => h.token({ tenant, sub, roles }, { kind: 'session' });

  beforeAll(async () => {
    h = await startHarness();
    up = await startFakeUpstream();
    base = await h.app.listen({ port: 0, host: '127.0.0.1' });
    admin = await h.adminToken('acme');
    seeded = await seedRhTenant(h, up, {
      policies: [
        { subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: '*' },
        { subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: 'effect:destructive' },
        // the requester approves its own deletions; creating a marcação needs a manager (four eyes)
        { subjectType: 'user', subject: '*', effect: 'require_approval', toolPattern: 'rh_marcacao_delete' },
        {
          subjectType: 'user',
          subject: '*',
          effect: 'require_approval',
          toolPattern: 'rh_marcacao_create',
          conditions: { approval: { approver: 'role', role: 'rh-gestor' } },
        },
      ],
    });
  });
  afterAll(async () => {
    for (const c of clients) await c.close();
    await h?.teardown();
    await up?.close();
  });

  describe('T20: the agent cannot approve its own call', () => {
    it('API and OAuth tokens never decide; only a session does', async () => {
      const agent = await client('t20-user');
      const held = details(await agent.callTool({ name: 'rh_marcacao_delete', arguments: { id: marcacao(0) } }));
      expect(held.status).toBe('pending');

      const apiToken = await h.token({ tenant: 'acme', sub: 't20-user', roles: ['agent'] });
      const viaApi = await as(apiToken, 'POST', `/approvals/${held.approvalId}/approve`, {});
      expect(viaApi.statusCode).toBe(403);
      expect(viaApi.json().details).toBeUndefined();

      const oauth = await mintOAuthToken(h, { sub: 't20-user', tenant: 'acme' });
      expect((await as(oauth.token, 'POST', `/approvals/${held.approvalId}/approve`, {})).statusCode).toBe(401);

      expect(await h.services.repos.approvals.get(seeded.tenantId, held.approvalId!)).toMatchObject({ status: 'pending', decidedBy: null });
      // the gateway-admin may see it, but a `self` request is only the requester's to decide
      expect((await as(admin, 'GET', `/approvals/${held.approvalId}`)).statusCode).toBe(200);
      const adminSession = await session('t20-admin', ['gateway-admin']);
      expect((await as(adminSession, 'POST', `/approvals/${held.approvalId}/approve`, {})).statusCode).toBe(403);
    });

    it('a role request is never decided by whoever made it, even holding the role', async () => {
      const colab = up.data.colaboradores[0]!;
      const args = { colaborador_id: colab.id, data_hora: '2026-10-01T08:00:00Z', tipo: 'entrada' };
      const manager = await client('t20-manager', ['agent', 'rh-gestor']);
      const held = details(await manager.callTool({ name: 'rh_marcacao_create', arguments: args }));
      expect(held.status).toBe('pending');

      const own = await as(await session('t20-manager', ['agent', 'rh-gestor']), 'POST', `/approvals/${held.approvalId}/approve`, {});
      expect(own.statusCode).toBe(403);
      expect(own.json().message).toMatch(/four eyes/);
      // without the role the request is not even visible
      expect((await as(await session('t20-nobody'), 'GET', `/approvals/${held.approvalId}`)).statusCode).toBe(404);
      // another manager decides it
      const peer = await session('t20-peer', ['rh-gestor']);
      expect((await as(peer, 'GET', '/approvals')).json().items.map((i: { id: string }) => i.id)).toContain(held.approvalId);
      expect((await as(peer, 'POST', `/approvals/${held.approvalId}/approve`, {})).json()).toMatchObject({ status: 'approved', decidedBy: 't20-peer' });
      expect((await manager.callTool({ name: 'rh_marcacao_create', arguments: args })).isError).toBeFalsy();
    });

    it('a view confirmation satisfies only a self approver', async () => {
      const views = async (name: string) => {
        const t = await h.services.repos.tools.get(seeded.tenantId, seeded.tools[name]!);
        const tool: ToolLike = { name: t.name, inputSchema: t.inputSchema, ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}), annotations: t.annotations };
        await h.services.repos.toolViews.upsert(seeded.tenantId, t.id, infer(tool)! as unknown as JsonObject, 'active');
      };
      await views('rh_marcacao_delete');
      await h.services.registry.invalidate(seeded.tenantId);
      const ui = await modernMcpClient(base, await h.token({ tenant: 'acme', sub: 't20-ui', roles: ['agent'] }), '/mcp', UI);
      try {
        const target = marcacao(1);
        const first = await ui.callTool({ name: 'rh_marcacao_delete', arguments: { id: target } });
        const token = (first._meta?.[META_KEYS.views] as { confirmToken: string }).confirmToken;
        const before = deletes();
        // T21: a confirmation of one call does not confirm another
        const swapped = await ui.callTool({ name: 'rh_marcacao_delete', arguments: { id: marcacao(2) }, _meta: { [META_KEYS.confirm]: token } });
        expect((swapped._meta?.[META_KEYS.views] as { phase: string }).phase).toBe('input');
        expect(deletes()).toBe(before);
        // the token was not burned by the swap attempt; with the right arguments the person's confirmation is the approval
        const confirmed = await ui.callTool({ name: 'rh_marcacao_delete', arguments: { id: target }, _meta: { [META_KEYS.confirm]: token } });
        expect(confirmed.isError).toBeFalsy();
        expect(deletes()).toBe(before + 1);
        expect((await h.services.repos.approvals.list(seeded.tenantId, { requesterSub: 't20-ui' })).length).toBe(0);
      } finally {
        await ui.close();
        await h.services.repos.toolViews.delete(seeded.tenantId, seeded.tools.rh_marcacao_delete!);
        await h.services.registry.invalidate(seeded.tenantId);
      }
    });
  });

  describe('T21: an approval covers exactly one call', () => {
    it('it is used once, only with the same arguments, and two racing calls run once', async () => {
      const agent = await client('t21-user');
      const target = marcacao(3);
      const call = (id = target) => agent.callTool({ name: 'rh_marcacao_delete', arguments: { id } });
      const held = details(await call());
      await as(await session('t21-user'), 'POST', `/approvals/${held.approvalId}/approve`, {});

      const before = deletes();
      expect(details(await call(marcacao(4))).status).toBe('pending');
      expect(deletes()).toBe(before);

      const results = await Promise.all([call(), call()]);
      expect(results.filter((r) => !r.isError)).toHaveLength(1);
      expect(deletes()).toBe(before + 1);
      // replaying the consumed approval opens a new request instead of running again
      expect(details(await call()).status).toBe('pending');
      expect(deletes()).toBe(before + 1);
    });

    it('a new tool version voids an approval of the old one', async () => {
      const agent = await client('t21-version');
      const target = marcacao(5);
      const held = details(await agent.callTool({ name: 'rh_marcacao_delete', arguments: { id: target } }));
      await as(await session('t21-version'), 'POST', `/approvals/${held.approvalId}/approve`, {});
      await h.services.db
        .update(toolsTable)
        .set({ version: sql`${toolsTable.version} + 1` })
        .where(eq(toolsTable.id, seeded.tools.rh_marcacao_delete!));
      await h.services.registry.invalidate(seeded.tenantId);
      const before = deletes();
      const r = await agent.callTool({ name: 'rh_marcacao_delete', arguments: { id: target } });
      expect(details(r).status).toBe('pending');
      expect(details(r).approvalId).not.toBe(held.approvalId);
      expect(deletes()).toBe(before);
    });

    it('approvals and requests stay inside their tenant', async () => {
      const agent = await client('t21-tenant');
      const held = details(await agent.callTool({ name: 'rh_marcacao_delete', arguments: { id: marcacao(6) } }));
      const outsider = await session('t21-tenant-b', ['agent', 'gateway-admin'], 'globex');
      expect((await as(outsider, 'GET', `/approvals/${held.approvalId}`, undefined, 'globex')).statusCode).toBe(404);
      expect((await as(outsider, 'POST', `/approvals/${held.approvalId}/approve`, {}, 'globex')).statusCode).toBe(404);
      expect((await as(outsider, 'GET', `/approvals/${held.approvalId}`)).statusCode).toBe(403);
      expect((await as(outsider, 'GET', '/approvals?scope=all', undefined, 'globex')).json().items).toEqual([]);
    });

    it('a step that needs approval runs only under the composite approval, decided once for the whole call', async () => {
      const owner = await h.token({ roles: ['tool-owner'], tenant: 'acme', groups: ['team-rh'], sub: 't21-owner' });
      const created = await as(owner, 'POST', '/composites', { source: APAGAR });
      expect(created.statusCode).toBe(201);
      expect((await as(owner, 'POST', `/tools/${created.json().toolId}/enable`)).statusCode).toBe(200);

      const agent = await client('t21-composite');
      const target = marcacao(7);
      const before = deletes();
      const held = details(await agent.callTool({ name: 'rh_apagar_marcacao', arguments: { id: target } }));
      expect(held.status).toBe('pending');
      expect(await h.services.repos.approvals.get(seeded.tenantId, held.approvalId!)).toMatchObject({ toolName: 'rh_apagar_marcacao', approverKind: 'self' });
      expect(deletes()).toBe(before);

      await as(await session('t21-composite'), 'POST', `/approvals/${held.approvalId}/approve`, {});
      const ran = await agent.callTool({ name: 'rh_apagar_marcacao', arguments: { id: target } });
      expect(ran.isError).toBeFalsy();
      expect(deletes()).toBe(before + 1);
    });
  });

  describe('T22: the approval screen shows the real call', () => {
    it('the person sees the arguments the agent sent, PII masked, and no text written by the agent', async () => {
      const colab = up.data.colaboradores[1]!;
      const args = { colaborador_id: colab.id, data_hora: '2026-10-02T08:00:00Z', tipo: 'saida', cpf: colab.cpf };
      const agent = await client('t22-user');
      const held = details(await agent.callTool({ name: 'rh_marcacao_create', arguments: args }));
      const view = (await as(await session('t22-peer', ['rh-gestor']), 'GET', `/approvals/${held.approvalId}`)).json();
      expect(view.tool).toMatchObject({ name: 'rh_marcacao_create', effect: 'write' });
      expect(view.args).toMatchObject({ colaborador_id: colab.id, data_hora: args.data_hora, tipo: 'saida' });
      expect(view.args.cpf).not.toBe(colab.cpf);
      expect(JSON.stringify(view)).not.toContain(colab.cpf);
      // only gateway-generated fields: nothing the model wrote can pose as an explanation
      expect(Object.keys(view).sort()).toEqual(
        ['approver', 'args', 'argsTruncated', 'canDecide', 'clientId', 'consumedAt', 'createdAt', 'decidedAt', 'decidedBy', 'expiresAt', 'id', 'note', 'requester', 'ruleId', 'status', 'tool', 'url'].sort(),
      );
      // stored encrypted, never in clear
      const row = await h.services.repos.approvals.get(seeded.tenantId, held.approvalId!);
      expect(row!.argsPreview).not.toContain(colab.id);
    });
  });
});
