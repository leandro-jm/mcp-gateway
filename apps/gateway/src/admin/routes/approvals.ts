import { Forbidden, NotFound, ValidationError } from '@mcp-gateway/core';
import type { ApprovalRequest } from '@mcp-gateway/db';
import { msg } from '@mcp-gateway/i18n/server';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { z } from 'zod';
import type { Principal } from '../../auth/tokens';
import { wakeEvents } from '../../mcp/events/wake';
import type { Services } from '../../services';
import { isAdmin, requirePrincipal, resolveTenantId } from '../auth';
import { approvalDecisionSchema, approvalQuery, approvalSchema, errorResponses, page, uuidParam } from '../schemas';

/** `self`: only the requester; `role`: anyone with the role except the requester (four eyes). */
export function mayDecide(p: Pick<Principal, 'sub' | 'roles'>, r: Pick<ApprovalRequest, 'approverKind' | 'approverRole' | 'requesterSub'>): boolean {
  if (r.approverKind === 'self') return p.sub === r.requesterSub;
  return r.approverRole !== null && p.roles.includes(r.approverRole) && p.sub !== r.requesterSub;
}

function effectiveStatus(r: ApprovalRequest, now = Date.now()): ApprovalRequest['status'] {
  return (r.status === 'pending' || r.status === 'approved') && r.expiresAt.getTime() <= now ? 'expired' : r.status;
}

/**
 * Approval queue (F21.6, ADR-031). Anyone in the tenant sees what they asked for and what they may
 * decide; gateway-admin also sees everything, but decides only like anyone else. Decisions need a
 * session token (Admin UI login): an agent holding an API or OAuth token cannot approve itself (T20).
 */
export const approvalRoutes: FastifyPluginAsyncZod<{ services: Services }> = async (app, { services }) => {
  const repo = services.repos.approvals;
  const tags = ['approvals'];

  const dto = (p: Principal, r: ApprovalRequest): z.input<typeof approvalSchema> => {
    const status = effectiveStatus(r);
    return {
      id: r.id,
      status,
      tool: { id: r.toolId, name: r.toolName, version: r.toolVersion, effect: r.toolEffect },
      requester: r.requesterSub,
      clientId: r.clientId,
      approver: { kind: r.approverKind, role: r.approverRole },
      ruleId: r.ruleId,
      canDecide: status === 'pending' && mayDecide(p, r),
      url: services.approvals.urlOf(r.id),
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      decidedBy: r.decidedBy,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      note: r.decisionNote,
      consumedAt: r.consumedAt?.toISOString() ?? null,
    };
  };

  /** The request, if the caller may see it (requester, eligible decider or gateway-admin); 404 otherwise. */
  const load = async (tenantId: string, p: Principal, id: string): Promise<ApprovalRequest> => {
    const r = await repo.get(tenantId, id);
    if (!r || !(isAdmin(p) || r.requesterSub === p.sub || mayDecide(p, r))) throw new NotFound('approval', id);
    return r;
  };

  app.get('/approvals', {
    schema: { tags, summary: 'Approval requests the caller asked for or may decide', querystring: approvalQuery, response: { 200: page(approvalSchema), ...errorResponses } },
    handler: async (req) => {
      const tenantId = await resolveTenantId(services, req);
      const p = requirePrincipal(req);
      const { scope, status, limit } = req.query;
      if (scope === 'all' && !isAdmin(p)) throw new Forbidden(msg('auth.requiresRole', { roles: 'gateway-admin' }));
      const rows = await repo.list(tenantId, {
        ...(scope === 'decidable' ? { decidableBy: { sub: p.sub, roles: p.roles } } : scope === 'mine' ? { requesterSub: p.sub } : {}),
        // `pending` excludes what already expired; `expired` includes requests not swept yet
        ...(status && status !== 'expired' ? { status } : {}),
        limit,
      });
      const items = rows.map((r) => dto(p, r)).filter((r) => !status || r.status === status);
      return { items, total: items.length };
    },
  });

  app.get('/approvals/:id', {
    schema: { tags, summary: 'One approval request with its redacted arguments', params: uuidParam, response: { 200: approvalSchema, ...errorResponses } },
    handler: async (req) => {
      const tenantId = await resolveTenantId(services, req);
      const p = requirePrincipal(req);
      const r = await load(tenantId, p, req.params.id);
      const preview = effectiveStatus(r) === 'expired' ? null : await services.approvals.readPreview(tenantId, r);
      return { ...dto(p, r), ...(preview ? { args: preview.args, argsTruncated: preview.truncated === true } : {}) };
    },
  });

  for (const action of ['approve', 'reject'] as const) {
    app.post(`/approvals/:id/${action}`, {
      schema: {
        tags,
        summary: action === 'approve' ? 'Approves one call (session token only)' : 'Rejects one call (session token only)',
        params: uuidParam,
        body: approvalDecisionSchema,
        response: { 200: approvalSchema, ...errorResponses },
      },
      handler: async (req) => {
        const tenantId = await resolveTenantId(services, req);
        const p = requirePrincipal(req);
        if (p.tokenKind !== 'session') throw new Forbidden(msg('admin.approvalSessionRequired'));
        const r = await load(tenantId, p, req.params.id);
        if (!mayDecide(p, r)) {
          throw new Forbidden(msg(r.approverKind === 'role' && r.requesterSub === p.sub ? 'admin.approvalOwnRoleRequest' : 'admin.approvalNotDecider'));
        }
        const decided = await repo.decide(tenantId, r.id, { status: action === 'approve' ? 'approved' : 'rejected', decidedBy: p.sub, note: req.body.note || null });
        if (!decided) throw new ValidationError(msg('admin.approvalNotPending'));
        // push streams of the requester pick the decision up now instead of on the next heartbeat (ADR-032)
        await wakeEvents(services.redis, tenantId, decided.requesterSub, services.logger);
        // the note is free text: it stays in the request, not in the audit trail
        await services.repos.audit.record(tenantId, {
          action: `approval.${action}`,
          subject: p.sub,
          clientId: p.clientId,
          toolId: r.toolId,
          toolName: r.toolName,
          decision: 'applied',
          details: { approvalId: r.id, requester: r.requesterSub, approver: r.approverKind, ...(r.approverRole ? { role: r.approverRole } : {}) },
        });
        return dto(p, decided);
      },
    });
  }
};
