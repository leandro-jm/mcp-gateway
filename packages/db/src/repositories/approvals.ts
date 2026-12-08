import { and, desc, eq, gt, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { ToolEffect } from '@mcp-gateway/core';
import type { Db } from '../client';
import { approvalRequests } from '../schema';

export type ApprovalRequest = typeof approvalRequests.$inferSelect;
export type ApprovalStatus = ApprovalRequest['status'];

/** What ties an approval to one call (ADR-031): who, which tool and version, which arguments. */
export interface ApprovalBinding {
  requesterSub: string;
  toolId: string;
  toolVersion: number;
  argsHash: string;
}

export interface ApprovalCreateInput extends ApprovalBinding {
  toolName: string;
  toolEffect: ToolEffect;
  clientId: string | null;
  ruleId: string;
  approverKind: 'self' | 'role';
  approverRole: string | null;
  argsPreview: string | null;
  callId: string;
  expiresAt: Date;
}

export interface ApprovalFilter {
  status?: ApprovalStatus;
  /** Requests this person may decide: their own `self` ones and `role` ones of their roles, never their own. */
  decidableBy?: { sub: string; roles: string[] };
  /** Requests made by this person (any approver). */
  requesterSub?: string;
  limit?: number;
}

const bound = (tenantId: string, b: ApprovalBinding): SQL =>
  and(
    eq(approvalRequests.tenantId, tenantId),
    eq(approvalRequests.requesterSub, b.requesterSub),
    eq(approvalRequests.toolId, b.toolId),
    eq(approvalRequests.toolVersion, b.toolVersion),
    eq(approvalRequests.argsHash, b.argsHash),
  )!;

/** Human approval requests of calls covered by a `require_approval` rule (ADR-031). */
export class ApprovalsRepo {
  constructor(private readonly db: Db) {}

  async create(tenantId: string, input: ApprovalCreateInput): Promise<ApprovalRequest> {
    const [row] = await this.db
      .insert(approvalRequests)
      .values({ ...input, tenantId, status: 'pending' })
      .returning();
    return row!;
  }

  async get(tenantId: string, id: string): Promise<ApprovalRequest | undefined> {
    const [row] = await this.db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.tenantId, tenantId), eq(approvalRequests.id, id)));
    return row;
  }

  /**
   * The newest request with this binding that the agent has not seen settled yet: pending,
   * approved, or a rejection/expiry not reported (`consumed_at` marks both a used approval and a
   * reported outcome).
   */
  async latest(tenantId: string, binding: ApprovalBinding): Promise<ApprovalRequest | undefined> {
    const [row] = await this.db
      .select()
      .from(approvalRequests)
      .where(and(bound(tenantId, binding), isNull(approvalRequests.consumedAt)))
      .orderBy(desc(approvalRequests.createdAt))
      .limit(1);
    return row;
  }

  /**
   * Uses an approved, unexpired request with this binding, once: the update only matches while
   * the row is still `approved`, so two concurrent calls cannot both run.
   */
  async consume(tenantId: string, binding: ApprovalBinding, callId: string, now = new Date()): Promise<ApprovalRequest | undefined> {
    const candidate = this.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(and(bound(tenantId, binding), eq(approvalRequests.status, 'approved'), gt(approvalRequests.expiresAt, now)))
      .orderBy(desc(approvalRequests.decidedAt))
      .limit(1);
    const [row] = await this.db
      .update(approvalRequests)
      .set({ status: 'consumed', consumedAt: now, consumedCallId: callId, argsPreview: null })
      .where(and(eq(approvalRequests.tenantId, tenantId), eq(approvalRequests.status, 'approved'), inArray(approvalRequests.id, candidate)))
      .returning();
    return row;
  }

  /** Marks a rejection or expiry as reported to the agent: the next identical call opens a new request. */
  async acknowledge(tenantId: string, id: string, now = new Date()): Promise<void> {
    await this.db
      .update(approvalRequests)
      .set({ consumedAt: now, argsPreview: null })
      .where(and(eq(approvalRequests.tenantId, tenantId), eq(approvalRequests.id, id), isNull(approvalRequests.consumedAt)));
  }

  async setPreview(tenantId: string, id: string, preview: string): Promise<void> {
    await this.db
      .update(approvalRequests)
      .set({ argsPreview: preview })
      .where(and(eq(approvalRequests.tenantId, tenantId), eq(approvalRequests.id, id)));
  }

  async countPending(tenantId: string, requesterSub: string, now = new Date()): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.tenantId, tenantId),
          eq(approvalRequests.requesterSub, requesterSub),
          eq(approvalRequests.status, 'pending'),
          gt(approvalRequests.expiresAt, now),
        ),
      );
    return row?.n ?? 0;
  }

  async list(tenantId: string, f: ApprovalFilter = {}): Promise<ApprovalRequest[]> {
    const conds: SQL[] = [eq(approvalRequests.tenantId, tenantId)];
    if (f.status) conds.push(eq(approvalRequests.status, f.status));
    if (f.requesterSub) conds.push(eq(approvalRequests.requesterSub, f.requesterSub));
    if (f.decidableBy) {
      const { sub, roles } = f.decidableBy;
      const own = and(eq(approvalRequests.approverKind, 'self'), eq(approvalRequests.requesterSub, sub));
      const byRole = roles.length
        ? and(eq(approvalRequests.approverKind, 'role'), inArray(approvalRequests.approverRole, roles), sql`${approvalRequests.requesterSub} <> ${sub}`)
        : undefined;
      conds.push((byRole ? or(own, byRole) : own)!);
    }
    return this.db
      .select()
      .from(approvalRequests)
      .where(and(...conds))
      .orderBy(desc(approvalRequests.createdAt))
      .limit(Math.min(f.limit ?? 100, 500));
  }

  /**
   * Records a decision on a pending, unexpired request; `undefined` when it was decided or
   * expired meanwhile. A rejection drops the argument preview right away.
   */
  async decide(
    tenantId: string,
    id: string,
    decision: { status: 'approved' | 'rejected'; decidedBy: string; note: string | null },
    now = new Date(),
  ): Promise<ApprovalRequest | undefined> {
    const [row] = await this.db
      .update(approvalRequests)
      .set({
        status: decision.status,
        decidedBy: decision.decidedBy,
        decidedAt: now,
        decisionNote: decision.note,
        ...(decision.status === 'rejected' ? { argsPreview: null } : {}),
      })
      .where(
        and(
          eq(approvalRequests.tenantId, tenantId),
          eq(approvalRequests.id, id),
          eq(approvalRequests.status, 'pending'),
          gt(approvalRequests.expiresAt, now),
        ),
      )
      .returning();
    return row;
  }
}

/**
 * Expiry and retention of approval requests across tenants (maintenance job). Never exposed by
 * the Admin API.
 * @cross-tenant
 */
export class ApprovalMaintenance {
  constructor(private readonly db: Db) {}

  /** Pending or approved requests past their validity become `expired` and lose their preview. */
  async expire(now = new Date()): Promise<number> {
    const rows = await this.db
      .update(approvalRequests)
      .set({ status: 'expired', argsPreview: null })
      .where(and(inArray(approvalRequests.status, ['pending', 'approved']), lt(approvalRequests.expiresAt, now)))
      .returning({ id: approvalRequests.id });
    return rows.length;
  }

  /** Deletes requests older than `before` (any status). */
  async prune(before: Date): Promise<number> {
    const rows = await this.db.delete(approvalRequests).where(lt(approvalRequests.createdAt, before)).returning({ id: approvalRequests.id });
    return rows.length;
  }
}
