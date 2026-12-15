import type { ApprovalInfo } from '@mcp-gateway/call-analytics';
import { decryptJson, encryptJson, GatewayError, readApprovalSettings, readEventSettings, type McpToolErrorResult } from '@mcp-gateway/core';
import type { Locale } from '@mcp-gateway/i18n';
import type { ApprovalBinding, ApprovalRequest, ApprovalsRepo, Keyring } from '@mcp-gateway/db';
import { msg, type ServerMessage } from '@mcp-gateway/i18n/server';
import type { ApprovalObligation } from '@mcp-gateway/policy';
import type { Principal } from '../auth/tokens';
import type { Logger } from '../logger';
import type { PiiService } from '../proxy/pii';
import type { SnapshotTool } from '../registry/snapshot';
import type { CallContext } from '../proxy/executor';
import { APPROVAL_EVENT } from '../mcp/events/approvals';
import { EVENTS_EXTENSION } from '../mcp/events/protocol';

/** Largest argument preview kept for the approver (bytes of JSON, ADR-031). */
export const APPROVAL_PREVIEW_MAX_BYTES = 8 * 1024;

/** What the call event keeps about the approval (ADR-031 §6): no arguments, no free text. */
export type ApprovalEventInfo = ApprovalInfo;
export type ApprovalOutcome = ApprovalInfo['outcome'];
export type ApprovalVia = NonNullable<ApprovalInfo['via']>;

/**
 * `_meta` key of a held call's result: the approval state for the client host (status,
 * approvalId, url, expiresAt, subscribe), so a chat UI renders it without parsing the text the
 * model reads. Same object as `details` in the text payload; never arguments or preview.
 */
export const APPROVAL_META_KEY = 'io.github.leandro-jm.mcp-gateway/approval';

/** Approval state a client reads from `_meta[APPROVAL_META_KEY]`. */
export interface ApprovalMeta {
  status: ApprovalOutcome;
  approvalId?: string;
  url?: string;
  expiresAt?: string;
  subscribe?: { event: string; arguments: { approvalId: string } };
}

/**
 * The call needs a human approval that it does not have yet (pending, rejected, expired or not
 * possible at all). Delivered as a tool error, so the agent can tell the user what to do.
 */
export class ApprovalRequired extends GatewayError {
  readonly code = 'APPROVAL_REQUIRED';
  readonly httpStatus = 403;
  readonly delivery = 'tool';
  constructor(
    message: ServerMessage,
    readonly info: ApprovalEventInfo,
    details?: Omit<ApprovalMeta, 'status'>,
  ) {
    super(message, { status: info.outcome, ...details });
  }

  override toToolResult(locale?: Locale): McpToolErrorResult {
    return { ...super.toToolResult(locale), _meta: { [APPROVAL_META_KEY]: this.details as ApprovalMeta } };
  }
}

/** Argument preview shown to the approver: redacted by the tenant PII rules, capped, encrypted. */
export interface ApprovalPreview {
  args: unknown;
  truncated?: true;
}

export interface ApprovalServiceDeps {
  repo: ApprovalsRepo;
  keyring: Pick<Keyring, 'dataKey'>;
  pii: Pick<PiiService, 'redactForLog'>;
  /** Base URL of the Admin UI, where the approval page lives. */
  adminUiUrl: string;
  logger: Logger;
}

/**
 * A person calling from the Admin UI (session token) as themselves: their own `self` approval is
 * given by the act of calling (playground, dry-run). Never for another simulated subject, nor for
 * API or OAuth tokens, which an agent may hold (ADR-031, T20).
 */
export function isInteractive(caller: Pick<Principal, 'sub' | 'tokenKind'>, subject: Pick<Principal, 'sub'>): boolean {
  return caller.tokenKind === 'session' && caller.sub === subject.sub;
}

/** Who must approve, as shown to the agent and the user. */
export function approverLabel(o: Pick<ApprovalObligation, 'approver' | 'role'>): ServerMessage {
  return o.approver === 'role' ? msg('approval.approverRole', { role: o.role ?? '' }) : msg('approval.approverSelf');
}

const previewAad = (tenantId: string, id: string) => `approval:${tenantId}:${id}`;

/**
 * The client can wait for the decision on the approval event instead of retrying (ADR-032): a
 * 2026-07-28 client that declared the events extension, in a tenant that publishes events.
 */
export function canSubscribeToApprovals(ctx: CallContext): boolean {
  return ctx.client?.era === 'modern' && ctx.client.extensions.includes(EVENTS_EXTENSION) && readEventSettings(ctx.snapshot.tenant.settings).enabled;
}

/**
 * Human approval of calls covered by a `require_approval` rule (ADR-031 §4): checked after the
 * policy allowed the call and before any upstream byte.
 */
export class ApprovalService {
  constructor(private readonly deps: ApprovalServiceDeps) {}

  /**
   * Returns how the call was approved, or throws `ApprovalRequired`. `argsHash` is the canonical
   * keyed hash of the arguments the agent sent; `args` are the validated arguments (for the
   * preview only).
   */
  async enforce(
    ctx: CallContext,
    tool: SnapshotTool,
    obligation: ApprovalObligation,
    argsHash: string,
    args: Record<string, unknown>,
    callId: string,
  ): Promise<{ via: ApprovalVia; requestId?: string }> {
    const self = obligation.approver === 'self';
    // the human the agent acts for already approved this exact call in a view (ADR-022) or is the
    // one calling from the Admin UI
    if (self && ctx.ui?.confirmed) return { via: 'ui' };
    if (self && ctx.approval?.interactive) return { via: 'interactive' };

    const binding: ApprovalBinding = { requesterSub: ctx.principal.sub, toolId: tool.id, toolVersion: tool.version, argsHash };
    const used = await this.deps.repo.consume(ctx.tenantId, binding, callId);
    if (used) return { via: 'queue', requestId: used.id };

    const label = tool.title ?? tool.name;
    if (self && ctx.principal.kind === 'service') {
      // nobody stands behind a service account to approve its own calls
      throw new ApprovalRequired(msg('approval.unavailableService', { tool: label }), { required: true, outcome: 'unavailable' });
    }

    const now = Date.now();
    const latest = await this.deps.repo.latest(ctx.tenantId, binding);
    if (latest) {
      const expired = latest.status === 'expired' || latest.expiresAt.getTime() <= now;
      if (latest.status === 'pending' && !expired) throw this.pending(latest, label, 'approval.stillPending', canSubscribeToApprovals(ctx));
      if (latest.status === 'approved' && !expired) {
        // decided between the consume above and this read: take it now
        const late = await this.deps.repo.consume(ctx.tenantId, binding, callId);
        if (late) return { via: 'queue', requestId: late.id };
        throw this.pending(latest, label, 'approval.stillPending', canSubscribeToApprovals(ctx));
      }
      // a rejection or an expiry is reported once; the next identical call opens a new request
      await this.deps.repo.acknowledge(ctx.tenantId, latest.id);
      if (latest.status === 'rejected') {
        throw new ApprovalRequired(msg('approval.rejected', { tool: label }), { required: true, outcome: 'rejected', requestId: latest.id }, { approvalId: latest.id });
      }
      if (expired) {
        throw new ApprovalRequired(msg('approval.expired', { tool: label }), { required: true, outcome: 'expired', requestId: latest.id }, { approvalId: latest.id });
      }
    }

    const settings = readApprovalSettings(ctx.snapshot.tenant.settings);
    if ((await this.deps.repo.countPending(ctx.tenantId, ctx.principal.sub)) >= settings.maxPendingPerSubject) {
      throw new ApprovalRequired(msg('approval.tooManyPending', { max: settings.maxPendingPerSubject }), { required: true, outcome: 'unavailable' });
    }
    const request = await this.deps.repo.create(ctx.tenantId, {
      ...binding,
      toolName: tool.name,
      toolEffect: tool.effect,
      clientId: ctx.principal.clientId ?? null,
      ruleId: obligation.ruleId,
      approverKind: obligation.approver,
      approverRole: obligation.approver === 'role' ? (obligation.role ?? null) : null,
      argsPreview: null,
      callId,
      expiresAt: new Date(now + obligation.ttlSec * 1000),
    });
    await this.storePreview(ctx, tool, request.id, args);
    throw this.pending(request, label, 'approval.required', canSubscribeToApprovals(ctx));
  }

  private pending(r: ApprovalRequest, tool: string, key: 'approval.required' | 'approval.stillPending', subscribable = false): ApprovalRequired {
    const url = this.urlOf(r.id);
    const expiresAt = r.expiresAt.toISOString();
    const approver = approverLabel({ approver: r.approverKind, role: r.approverRole ?? undefined });
    const text = msg(key, { tool, url, expiresAt, approver });
    const message = subscribable ? msg('approval.withEventHint', { message: text, hint: msg('approval.eventHint', { event: APPROVAL_EVENT, approvalId: r.id }) }) : text;
    const subscribe = subscribable ? { subscribe: { event: APPROVAL_EVENT, arguments: { approvalId: r.id } } } : {};
    return new ApprovalRequired(message, { required: true, outcome: 'pending', requestId: r.id }, { approvalId: r.id, url, expiresAt, ...subscribe });
  }

  urlOf(id: string): string {
    return `${this.deps.adminUiUrl.replace(/\/+$/, '')}/approvals/${id}`;
  }

  /** Redacted, capped and encrypted copy of the arguments for the approver. Best effort: the request stands without it. */
  private async storePreview(ctx: CallContext, tool: SnapshotTool, id: string, args: Record<string, unknown>): Promise<void> {
    try {
      const redacted = await this.deps.pii.redactForLog({ tenantId: ctx.tenantId, snapshot: ctx.snapshot, locale: ctx.principal.locale }, tool, args);
      const json = JSON.stringify(redacted);
      const preview: ApprovalPreview =
        Buffer.byteLength(json) <= APPROVAL_PREVIEW_MAX_BYTES ? { args: redacted } : { args: json.slice(0, APPROVAL_PREVIEW_MAX_BYTES), truncated: true };
      const key = await this.deps.keyring.dataKey(ctx.tenantId);
      await this.deps.repo.setPreview(ctx.tenantId, id, encryptJson(key, preview, previewAad(ctx.tenantId, id)));
    } catch (err) {
      this.deps.logger.warn({ err, tenantId: ctx.tenantId, approvalId: id }, 'failed to store the approval preview');
    }
  }

  async readPreview(tenantId: string, r: ApprovalRequest): Promise<ApprovalPreview | null> {
    if (!r.argsPreview) return null;
    try {
      return decryptJson<ApprovalPreview>(await this.deps.keyring.dataKey(tenantId), r.argsPreview, previewAad(tenantId, r.id));
    } catch (err) {
      this.deps.logger.warn({ err, tenantId, approvalId: r.id }, 'failed to read the approval preview');
      return null;
    }
  }
}
