import { RateLimited, readEventSettings } from '@mcp-gateway/core';
import type { ApprovalEventsRepo, ApprovalsRepo, Keyring } from '@mcp-gateway/db';
import {
  afterInstant,
  cursorKey,
  decodeCursor,
  encodeCursor,
  grantMaxEvents,
  nextPosition,
  pollIntervalMs,
  readUpTo,
  startPosition,
  type CursorScope,
  type Position,
} from '@mcp-gateway/events';
import { msg } from '@mcp-gateway/i18n/server';
import type { CallContext, ToolExecutor } from '../../proxy/executor';
import type { RateLimiter } from '../../proxy/guards';
import type { Metrics } from '../../telemetry/metrics';
import { APPROVAL_EVENT, approvalArguments, approvalDescriptor, approvalOccurrence } from './approvals';
import type { EventStreams } from './stream';
import { EVENTS_EXTENSION, EventsError, type DeliveryMode, type EventDescriptor, type EventOccurrence, type PollResult, type SubscriptionParams } from './protocol';

export interface EventsServiceDeps {
  approvalEvents: Pick<ApprovalEventsRepo, 'since'>;
  approvals: Pick<ApprovalsRepo, 'get'>;
  keyring: Pick<Keyring, 'dataKey'>;
  rateLimiter: Pick<RateLimiter, 'check'>;
  executor: Pick<ToolExecutor, 'eventRecord'>;
  metrics: Metrics;
  /** Link to an approval in the Admin UI. */
  approvalUrl: (id: string) => string;
}

/** A subscription resolved against the catalog and the caller: what to read, for whom. */
export interface ResolvedSubscription {
  name: string;
  scope: CursorScope;
  approvalId?: string;
}

/** An occurrence with the position it sits at (the cursor after it). */
export interface PositionedOccurrence {
  occurrence: EventOccurrence;
  position: Position;
}

/**
 * MCP events of the data plane (ADR-032): the catalog, subscription checks and reads. Poll and
 * the push hub share it, so both modes see the same occurrences, ids and cursors.
 */
export class EventsService {
  /** Push delivery (`events/stream`), attached once the replica's stream hub exists. */
  streams: EventStreams | undefined;

  constructor(private readonly deps: EventsServiceDeps) {}

  get delivery(): DeliveryMode[] {
    return this.streams ? ['poll', 'push'] : ['poll'];
  }

  /** Served to this request? Only 2026-07-28 clients of tenants that turned events on. */
  enabledFor(ctx: CallContext): boolean {
    return ctx.client?.era !== 'legacy' && readEventSettings(ctx.snapshot.tenant.settings).enabled;
  }

  /** `capabilities.extensions` entry for `server/discover`; no list-change notifications yet. */
  capability(): Record<string, Record<string, never>> {
    return { [EVENTS_EXTENSION]: {} };
  }

  list(ctx: CallContext): EventDescriptor[] {
    return [approvalDescriptor(ctx.principal.locale, this.delivery)];
  }

  recordList(ctx: CallContext): void {
    this.deps.executor.eventRecord(ctx, 'events/list')({ mode: 'list', delivered: 0 });
  }

  /** Checks name and arguments for the caller; errors are the spec ones (`NotFound`, `InvalidParams`). */
  async resolve(ctx: CallContext, params: Pick<SubscriptionParams, 'name' | 'arguments'>): Promise<ResolvedSubscription> {
    if (params.name !== APPROVAL_EVENT) throw new EventsError('NotFound', msg('events.unknownEvent', { name: params.name.slice(0, 128) }), { kind: 'event' });
    const args = approvalArguments(params.arguments);
    if (!args) throw new EventsError('InvalidParams', msg('events.invalidParams', { method: params.name, field: 'arguments' }));
    const scope = { tenantId: ctx.tenantId, sub: ctx.principal.sub };
    if (args.approvalId) {
      // another subject's request reads exactly like a missing one (T23)
      const r = await this.deps.approvals.get(ctx.tenantId, args.approvalId);
      if (!r || r.requesterSub !== ctx.principal.sub) throw new EventsError('NotFound', msg('events.approvalNotFound'), { kind: 'approval' });
      return { name: params.name, scope, approvalId: args.approvalId };
    }
    return { name: params.name, scope };
  }

  async decodeCursor(sub: ResolvedSubscription, cursor: string | null): Promise<Position | null> {
    if (cursor === null) return null;
    const pos = decodeCursor(await this.key(sub), sub.scope, cursor);
    if (!pos) throw new EventsError('InvalidParams', msg('events.invalidCursor'));
    return pos;
  }

  async encodeCursor(sub: ResolvedSubscription, pos: Position): Promise<string> {
    return encodeCursor(await this.key(sub), sub.scope, pos);
  }

  private async key(sub: ResolvedSubscription): Promise<Buffer> {
    return cursorKey(await this.deps.keyring.dataKey(sub.scope.tenantId));
  }

  /**
   * Occurrences strictly after `from`, up to the read horizon, at most `limit`. `hasMore` when the
   * batch was cut short; `next` is the position to resume from (it advances through quiet periods).
   */
  async read(sub: ResolvedSubscription, from: Position, limit: number, now = Date.now()): Promise<{ items: PositionedOccurrence[]; hasMore: boolean; next: Position }> {
    const upTo = readUpTo(now);
    const rows = await this.deps.approvalEvents.since(sub.scope.tenantId, {
      requesterSub: sub.scope.sub,
      after: { at: new Date(from.at), id: from.id, kind: from.kind },
      upTo: new Date(upTo),
      limit: limit + 1,
      ...(sub.approvalId ? { approvalId: sub.approvalId } : {}),
    });
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map((o) => ({
      occurrence: approvalOccurrence(o, this.deps.approvalUrl(o.approvalId)),
      position: { at: o.at.getTime(), id: o.approvalId, kind: o.kind },
    }));
    return { items, hasMore, next: nextPosition(from, items.at(-1)?.position, hasMore, upTo) };
  }

  /** Where a subscription starts: `null` = now; otherwise the cursor, bounded by `maxAgeMs` and the replay ceiling. */
  start(cursor: Position | null, maxAgeMs: number | undefined, now = Date.now()): { from: Position; truncated: boolean } {
    return startPosition({ cursor, now, maxAgeMs });
  }

  observeLag(mode: 'poll' | 'push', items: PositionedOccurrence[], now = Date.now()): void {
    for (const i of items) this.deps.metrics.eventsLag.observe({ mode }, Math.max(0, now - i.position.at) / 1000);
  }

  /** `events/poll` (ADR-032 §4). */
  async poll(ctx: CallContext, params: SubscriptionParams): Promise<PollResult> {
    const settings = readEventSettings(ctx.snapshot.tenant.settings);
    try {
      // a bucket apart from the tool limits: waiting for an approval never starves tool calls
      await this.deps.rateLimiter.check([
        { scope: 'events', key: `events:poll:${ctx.tenantId}:${ctx.principal.sub}`, limit: { limit: settings.pollsPerMinute, windowSec: 60 } },
      ]);
    } catch (err) {
      if (!(err instanceof RateLimited)) throw err;
      const retryAfterMs = Number((err.details as { retryAfterMs?: number } | undefined)?.retryAfterMs ?? 1000);
      throw new EventsError('ResourceExhausted', msg('events.tooManyPolls', { seconds: Math.ceil(retryAfterMs / 1000) }), { limit: 'polls', max: settings.pollsPerMinute });
    }
    const sub = await this.resolve(ctx, params);
    const cursor = await this.decodeCursor(sub, params.cursor);
    const now = Date.now();
    const record = this.deps.executor.eventRecord(ctx, 'events/poll');
    const { from, truncated } = cursor === null ? { from: afterInstant(readUpTo(now)), truncated: false } : this.start(cursor, params.maxAgeMs, now);
    const { items, hasMore, next } = await this.read(sub, from, grantMaxEvents(params.maxEvents), now);
    this.observeLag('poll', items, now);
    // polls that found nothing are the common case and stay out of the analytics store (ADR-032 §6)
    if (items.length || truncated) record({ name: sub.name, mode: 'poll', delivered: items.length, ...(truncated ? { truncated } : {}) });
    return {
      resultType: 'complete',
      events: items.map((i) => i.occurrence),
      cursor: await this.encodeCursor(sub, next),
      truncated,
      hasMore,
      nextPollMs: pollIntervalMs(settings.pollIntervalMs),
    };
  }
}
