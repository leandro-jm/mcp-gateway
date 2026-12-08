import { canonicalJson } from '@mcp-gateway/call-analytics';
import { effectSeverity, Forbidden, NotFound, ValidationError } from '@mcp-gateway/core';
import type { Source } from '@mcp-gateway/db';
import { buildManualTool, effectFor, ManualToolError, type ManualToolSpec } from '@mcp-gateway/openapi-toolgen';
import { msg } from '@mcp-gateway/i18n/server';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { z } from 'zod';
import type { Principal } from '../../auth/tokens';
import type { Services } from '../../services';
import { isAdmin, requirePrincipal, resolveTenantId, ROLE } from '../auth';
import { toolDto } from '../dto';
import { errorResponses, manualToolSchema, toolSchema, uuidParam } from '../schemas';
import { canManageTool } from './tools';

type ManualBody = z.output<typeof manualToolSchema>;

/**
 * The effect drives policy (high-risk tools need an explicit allow, ADR-031), so only
 * gateway-admin may declare any effect or legacy annotations; an owner may only raise the effect
 * derived from the method and path, never lower it.
 */
function build(body: ManualBody, admin: boolean) {
  try {
    if (admin) return buildManualTool(body as ManualToolSpec);
    const derived = effectFor({ method: body.method, path: body.path }).effect;
    const raised = body.effect && effectSeverity(body.effect) > effectSeverity(derived) ? body.effect : undefined;
    return buildManualTool({ ...body, annotations: undefined, effect: raised } as ManualToolSpec);
  } catch (err) {
    if (err instanceof ManualToolError) throw new ValidationError(err.msg);
    throw err;
  }
}

/** A manual tool calls the source with its credential: owners only build on their team's sources. */
function assertCanUseSource(principal: Principal, source: Pick<Source, 'ownerTeam'>): void {
  if (!canManageTool(principal, source)) throw new Forbidden(msg('admin.sourceManageForbidden', { team: source.ownerTeam ?? msg('admin.noTeam') }));
}

export const manualToolRoutes: FastifyPluginAsyncZod<{ services: Services }> = async (app, { services }) => {
  const { tools, sources, audit } = services.repos;
  const config = { roles: [ROLE.admin, ROLE.owner] };
  const tags = ['tools'];

  app.post('/tools/manual', {
    config,
    schema: {
      tags,
      summary: 'Creates a manual tool (endpoint without OpenAPI); starts disabled',
      body: manualToolSchema,
      response: { 201: toolSchema, ...errorResponses },
    },
    handler: async (req, reply) => {
      const tenantId = await resolveTenantId(services, req);
      const principal = requirePrincipal(req);
      const source = await sources.get(tenantId, req.body.sourceId);
      assertCanUseSource(principal, source);
      const ownerTeam = req.body.ownerTeam ?? source.ownerTeam;
      if (!canManageTool(principal, { ownerTeam })) throw new ValidationError(msg('admin.ownerOwnTeamTool'));
      const b = build(req.body, isAdmin(principal));
      const tool = await tools.create(tenantId, {
        kind: 'manual',
        sourceId: source.id,
        operationKey: null,
        name: req.body.name,
        title: req.body.title ?? null,
        description: req.body.description,
        operationRef: b.operationRef,
        inputSchema: b.inputSchema,
        outputSchema: b.outputSchema,
        effect: b.effect,
        effectSource: b.effectSource,
        annotations: b.annotations,
        state: 'disabled',
        ownerTeam,
        tags: ['manual', source.name],
      });
      await audit.record(tenantId, {
        action: 'tool.create_manual',
        subject: principal.sub,
        clientId: principal.clientId,
        toolId: tool.id,
        toolName: tool.name,
        decision: 'applied',
      });
      return reply.code(201).send(toolDto(tool));
    },
  });

  app.put('/tools/:id/manual', {
    config,
    schema: {
      tags,
      summary: 'Updates the definition of a manual tool (creates a new version)',
      params: uuidParam,
      body: manualToolSchema,
      response: { 200: toolSchema, ...errorResponses },
    },
    handler: async (req) => {
      const tenantId = await resolveTenantId(services, req);
      const principal = requirePrincipal(req);
      const current = await tools.get(tenantId, req.params.id);
      if (current.kind !== 'manual') throw new NotFound('manualTool', req.params.id);
      if (!canManageTool(principal, current) && !isAdmin(principal)) throw new NotFound('manualTool', req.params.id);
      // Policies match the name: renaming would let an owner aim at another rule's pattern (as in PATCH /tools/:id).
      if (req.body.name !== current.name && !isAdmin(principal)) throw new Forbidden(msg('admin.renameAdminOnly'));
      const source = await sources.get(tenantId, req.body.sourceId);
      assertCanUseSource(principal, source);
      const b = build(req.body, isAdmin(principal));
      // A new name, call or effect is a new tool for policies and composites (ADR-003 T10): back to review.
      const changed =
        req.body.name !== current.name ||
        source.id !== current.sourceId ||
        canonicalJson(b.operationRef) !== canonicalJson(current.operationRef) ||
        canonicalJson(b.annotations) !== canonicalJson(current.annotations);
      const updated = await tools.update(
        tenantId,
        current.id,
        {
          sourceId: source.id,
          name: req.body.name,
          title: req.body.title ?? null,
          description: req.body.description,
          operationRef: b.operationRef,
          inputSchema: b.inputSchema,
          outputSchema: b.outputSchema,
          effect: b.effect,
          effectSource: b.effectSource,
          annotations: b.annotations,
          version: current.version + 1,
        },
        { diff: { summary: 'manual definition updated', by: principal.sub } },
      );
      if (!changed) return toolDto(updated);
      const reviewed = updated.state === 'enabled' ? await tools.setState(tenantId, updated.id, 'enabled', 'disabled') : updated;
      await services.repos.composites.invalidateDependents(tenantId, [{ id: current.id, name: toolDto(current).name, reason: msg('db.reasonManualDefinitionChanged') }]);
      await audit.record(tenantId, {
        action: 'tool.update_manual',
        subject: principal.sub,
        clientId: principal.clientId,
        toolId: current.id,
        toolName: toolDto(reviewed).name,
        decision: 'applied',
        details: { from: current.state, to: reviewed.state },
      });
      return toolDto(reviewed);
    },
  });
};
