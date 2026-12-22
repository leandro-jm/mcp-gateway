import { MCP_APPS_EXTENSION } from '@mcp-ui-kit/view-spec';
import { trace } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';
import type { RegistrySnapshot, SnapshotTool } from '../registry/snapshot';
import { ToolExecutor, type CallContext } from './executor';

/**
 * Repro for leandro-jm/mcp-gateway#46: the input phase of a plan tool that declares an
 * outputSchema returns neither `structuredContent` nor `isError`, so a client that enforces
 * the output schema (the MCP SDK does) rejects a result that is not an error.
 */
const baseTool = {
  id: 'tool-rh-marcacao-create',
  kind: 'openapi',
  sourceId: 'source-hr',
  compositeDefId: null,
  name: 'rh_marcacao_create',
  baseName: 'rh_marcacao_create',
  title: 'Criar marcação',
  description: 'Creates a time entry.',
  inputSchema: { type: 'object', properties: { colaboradorId: { type: 'string' } }, required: ['colaboradorId'] },
  outputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  effect: 'write',
  annotations: {},
  state: 'enabled',
  operationRef: { method: 'post', path: '/marcacoes', mapping: {} },
  ownerTeam: null,
  version: 1,
  tags: [],
};

const withSchema = baseTool as unknown as SnapshotTool;
const withoutSchema = { ...baseTool, outputSchema: null } as unknown as SnapshotTool;

const snapshotFor = (tool: SnapshotTool) => ({
  tenant: { id: 'tenant-acme', slug: 'acme', status: 'active', settings: {} },
  builtAt: new Date().toISOString(),
  generation: 1,
  tools: [tool],
  sources: [],
  virtualServers: [],
  policies: [
    { id: 'policy-allow-agents', tenantId: 'tenant-acme', subjectType: 'role', subject: 'agent', effect: 'allow', toolPattern: '*', conditions: {}, priority: 0, description: 'agents may call every tool' },
  ],
  piiRules: [],
  projections: [],
  composites: [],
  toolViews: [{ toolId: tool.id, views: { input: { kind: 'plan' } } }],
}) as unknown as RegistrySnapshot;

const ctxFor = (tool: SnapshotTool): CallContext => ({
  tenantId: 'tenant-acme',
  principal: {
    sub: 'agente-1',
    tenant: 'acme',
    roles: ['agent'],
    groups: [],
    clientId: undefined,
    claims: {},
    locale: 'en',
  },
  snapshot: snapshotFor(tool),
  client: { era: 'modern', extensions: [MCP_APPS_EXTENSION] },
});

const noop = () => {};
const noopMetric = { observe: noop, inc: noop, add: noop, record: noop, set: noop };
/** Every metric the wide event derives, answered with a no-op instrument. */
const anyMetric = () => new Proxy({}, { get: () => noopMetric });

const executor = () =>
  new ToolExecutor({
    adapter: {},
    validator: { validate: noop },
    rateLimiter: { check: async () => ({ allowed: true }) },
    circuit: {},
    audit: { record: async () => {} },
    pii: { analyticsKey: () => 'test-key' },
    artifacts: { enabled: false, shouldOffload: () => false, offload: async () => undefined, resolveRefs: async (r: unknown) => r },
    logger: { info: noop, warn: noop, error: noop, debug: noop, child() { return this; } },
    metrics: anyMetric(),
    tracer: trace.getTracer('test'),
    sink: { write: noop, flush: async () => {}, close: async () => {} },
    allowPrivateNetworks: true,
  } as never);

/** The public path an MCP client takes: tools/call with no confirm token in `_meta`. */
const inputPhase = async (tool: SnapshotTool): Promise<Record<string, unknown>> =>
  (await executor().call(ctxFor(tool), tool.name, { colaboradorId: 'c-1' })) as unknown as Record<string, unknown>;

describe('plan input phase (#46)', () => {
  it('marks the input phase as an error when the tool declares an outputSchema', async () => {
    const result = await inputPhase(withSchema);
    // A client that enforces the output schema accepts a result only if it is an error or carries
    // structuredContent. The input phase did not run the tool, so it is an error result.
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
  });

  it('leaves the input phase a normal result when the tool declares no outputSchema', async () => {
    const result = await inputPhase(withoutSchema);
    // Nothing validates a result against a schema that does not exist, so a confirmation is not an error.
    expect(result.isError).toBeUndefined();
  });
});
