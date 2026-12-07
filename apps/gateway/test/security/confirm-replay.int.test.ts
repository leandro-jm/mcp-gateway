import { generateDataKey } from '@mcp-gateway/core';
import type { JsonObject } from '@mcp-gateway/db';
import { startFakeUpstream, type FakeUpstream } from '@mcp-gateway/testkit';
import { infer, META_KEYS, type ToolLike } from '@mcp-ui-kit/view-spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, startInfra, type Harness, type Infra } from '../harness';
import { modernMcpClient, seedRhTenant } from '../seed';

const UI = { capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } } };

/** A plan-view confirmation (ADR-022) is single use across every replica, not per process. */
describe('security: confirmation token replay across replicas', () => {
  let infra: Infra;
  let a: Harness;
  let b: Harness;
  let up: FakeUpstream;
  let baseA: string;
  let baseB: string;
  let token: string;

  beforeAll(async () => {
    infra = await startInfra();
    const env = { GATEWAY_MASTER_KEY: generateDataKey().toString('base64') };
    a = await startHarness({ infra, env });
    b = await startHarness({ infra, env });
    up = await startFakeUpstream();
    const seeded = await seedRhTenant(a, up);
    const t = await a.services.repos.tools.get(seeded.tenantId, seeded.tools.rh_marcacao_delete!);
    const tool: ToolLike = { name: t.name, inputSchema: t.inputSchema, ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}), annotations: t.annotations };
    await a.services.repos.toolViews.upsert(seeded.tenantId, t.id, infer(tool)! as unknown as JsonObject, 'active');
    await a.services.registry.invalidate(seeded.tenantId);
    await b.services.registry.invalidate(seeded.tenantId);
    baseA = await a.app.listen({ port: 0, host: '127.0.0.1' });
    baseB = await b.app.listen({ port: 0, host: '127.0.0.1' });
    token = await a.token({ tenant: 'acme' });
  }, 240_000);
  afterAll(async () => {
    await a?.teardown();
    await b?.teardown();
    await up?.close();
    await infra?.stop();
  });

  it('a token consumed on one replica is refused on another', async () => {
    const onA = await modernMcpClient(baseA, token, '/mcp', UI);
    const onB = await modernMcpClient(baseB, token, '/mcp', UI);
    const target = { id: up.data.marcacoes[0]!.id };
    const deletes = () => up.requests.filter((r) => r.method === 'DELETE').length;
    try {
      const first = await onA.callTool({ name: 'rh_marcacao_delete', arguments: target });
      const confirm = { [META_KEYS.confirm]: (first._meta?.[META_KEYS.views] as { confirmToken: string }).confirmToken };
      const before = deletes();
      expect((await onA.callTool({ name: 'rh_marcacao_delete', arguments: target, _meta: confirm })).isError).toBeFalsy();
      expect(deletes()).toBe(before + 1);
      const replay = await onB.callTool({ name: 'rh_marcacao_delete', arguments: target, _meta: confirm });
      expect((replay._meta?.[META_KEYS.views] as { phase: string } | undefined)?.phase).toBe('input');
      expect(deletes()).toBe(before + 1);
    } finally {
      await onA.close();
      await onB.close();
    }
  });
});
