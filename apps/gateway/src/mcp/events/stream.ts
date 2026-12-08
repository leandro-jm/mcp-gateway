import { readEventSettings } from '@mcp-gateway/core';
import { afterInstant, grantHeartbeatMs, readUpTo, scopeHash, SETTLE_MS, type Position } from '@mcp-gateway/events';
import { msg } from '@mcp-gateway/i18n/server';
import type { ServerContext } from '@modelcontextprotocol/server';
import type { Redis } from 'ioredis';
import { bearerToken, type TokenVerifier } from '../../auth/tokens';
import type { Logger } from '../../logger';
import type { CallContext, ToolExecutor } from '../../proxy/executor';
import type { RegistrySnapshot } from '../../registry/snapshot';
import type { Metrics } from '../../telemetry/metrics';
import { EVENTS_METHOD, EVENTS_NOTIFICATION, EventsError, SUBSCRIPTION_ID_META, type SubscriptionParams } from './protocol';
import type { EventsService } from './service';
import { EVENTS_WAKE_CHANNEL, parseWakeMessage } from './wake';

export interface EventStreamsDeps {
  events: EventsService;
  /** Duplicated once per replica for the wake-up subscription (never one connection per stream). */
  redis: Pick<Redis, 'duplicate'>;
  verifier: Pick<TokenVerifier, 'verify'>;
  registry: { get(tenantId: string): Promise<RegistrySnapshot> };
  executor: Pick<ToolExecutor, 'eventRecord'>;
  metrics: Metrics;
  logger: Logger;
  /** Open streams this replica accepts (T24). */
  maxPerReplica: number;
  /** Batch size of one read; a backlog is drained in several. */
  batch?: number;
}

/** Why a stream ended, as recorded in its call event. */
type EndReason = 'client' | 'shutdown' | 'revoked' | 'disabled';

type Signal = 'wake' | 'shutdown';

/** One open stream as the hub sees it: the scope hash of its subject and its signal. */
interface Listener {
  subject: string;
  signal(s: Signal): void;
}

/**
 * `events/stream` on this replica (ADR-032 §5). A stream lives inside its request: it needs no
 * affinity, and closing the request releases it. One pub/sub subscription per replica wakes the
 * streams of the requester after a decision; a timer per stream covers expiries, lost wake-ups and the
 * heartbeat. Postgres stays the source of truth: every delivery is a read like a poll.
 */
export class EventStreams {
  private readonly byTenant = new Map<string, Set<Listener>>();
  private readonly bySubject = new Map<string, number>();
  private total = 0;
  private closing = false;
  private subscriber: Redis | undefined;
  private subscribed: Promise<void> | undefined;
  private readonly drained = new Set<() => void>();

  constructor(private readonly deps: EventStreamsDeps) {}

  get open(): number {
    return this.total;
  }

  /**
   * Wakes the streams of one subject of a tenant on this replica (the pub/sub listener calls it);
   * without a subject hash, every stream of the tenant.
   */
  wake(tenantId: string, subject?: string): void {
    for (const l of this.byTenant.get(tenantId) ?? []) if (subject === undefined || l.subject === subject) l.signal('wake');
  }

  private ensureSubscribed(): Promise<void> {
    if (!this.subscribed) {
      const sub = this.deps.redis.duplicate();
      this.subscriber = sub;
      sub.on('message', (_channel: string, message: string) => {
        const { tenantId, subject } = parseWakeMessage(message);
        this.wake(tenantId, subject);
      });
      sub.on('error', (err: unknown) => this.deps.logger.warn({ err }, 'events wake-up subscription error'));
      this.subscribed = sub.subscribe(EVENTS_WAKE_CHANNEL).then(
        () => undefined,
        (err: unknown) => {
          // streams still work on their timers; the next stream retries the subscription
          this.deps.logger.warn({ err }, 'failed to subscribe to the events wake-up channel');
          this.subscribed = undefined;
          sub.disconnect();
        },
      );
    }
    return this.subscribed;
  }

  /** Reserves a slot or answers `ResourceExhausted` (T24) before any byte of the stream. */
  private acquire(ctx: CallContext): () => void {
    const max = readEventSettings(ctx.snapshot.tenant.settings).maxStreamsPerSubject;
    if (this.closing || this.total >= this.deps.maxPerReplica) {
      throw new EventsError('ResourceExhausted', msg('events.serverBusy'), { limit: 'streams' });
    }
    const key = `${ctx.tenantId}\u0000${ctx.principal.sub}`;
    const mine = this.bySubject.get(key) ?? 0;
    if (mine >= max) throw new EventsError('ResourceExhausted', msg('events.tooManyStreams', { max }), { limit: 'streams', max });
    this.bySubject.set(key, mine + 1);
    this.total += 1;
    this.deps.metrics.eventStreamsActive.inc();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.bySubject.get(key) ?? 1) - 1;
      if (left > 0) this.bySubject.set(key, left);
      else this.bySubject.delete(key);
      this.total -= 1;
      this.deps.metrics.eventStreamsActive.dec();
      if (this.total === 0) for (const done of this.drained) done();
    };
  }

  /** Still allowed to receive? Revoked token, disabled user, suspended tenant or events off end the stream (T25). */
  private async revalidate(ctx: CallContext, authorization: string | null | undefined): Promise<EndReason | undefined> {
    try {
      const token = bearerToken(authorization ?? undefined);
      if (!token) return 'revoked';
      const p = await this.deps.verifier.verify(token);
      if (p.sub !== ctx.principal.sub || p.tenant !== ctx.principal.tenant) return 'revoked';
    } catch {
      return 'revoked';
    }
    const snapshot = await this.deps.registry.get(ctx.tenantId);
    if (snapshot.tenant.status !== 'active') return 'revoked';
    return readEventSettings(snapshot.tenant.settings).enabled ? undefined : 'disabled';
  }

  async serve(ctx: CallContext, params: SubscriptionParams, h: ServerContext): Promise<Record<string, unknown>> {
    const { events } = this.deps;
    // everything that can fail is checked before the first notification: a JSON-RPC error, no stream
    const sub = await events.resolve(ctx, params);
    const cursor = await events.decodeCursor(sub, params.cursor);
    const release = this.acquire(ctx);
    const record = this.deps.executor.eventRecord(ctx, EVENTS_METHOD.stream);
    const meta = { [SUBSCRIPTION_ID_META]: h.mcpReq.id };
    const heartbeatMs = grantHeartbeatMs(params.heartbeatMs);
    const signal = h.mcpReq.signal;
    const authorization = h.http?.req?.headers.get('authorization');
    const batch = this.deps.batch ?? 100;
    const tenantStreams = this.byTenant.get(ctx.tenantId) ?? new Set();
    this.byTenant.set(ctx.tenantId, tenantStreams);

    let delivered = 0;
    let end: EndReason = 'client';
    let stopped = false;
    let wakeDue = false;
    let wakeTimer: NodeJS.Timeout | undefined;
    let interrupt: (() => void) | undefined;
    const signalStream = (s: Signal) => {
      if (s === 'shutdown') {
        end = 'shutdown';
        stopped = true;
        interrupt?.();
        return;
      }
      // a decision is readable once it leaves the settle window
      clearTimeout(wakeTimer);
      wakeTimer = setTimeout(() => {
        wakeDue = true;
        interrupt?.();
      }, SETTLE_MS + 100);
    };
    const listener: Listener = { subject: scopeHash(sub.scope), signal: signalStream };
    tenantStreams.add(listener);

    const notify = async (method: string, payload: Record<string, unknown>): Promise<boolean> => {
      if (signal.aborted) return false;
      try {
        await h.mcpReq.notify({ method, params: { ...payload, _meta: { ...(payload._meta as object | undefined), ...meta } } } as never);
        return true;
      } catch {
        return false;
      }
    };
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          interrupt = undefined;
          resolve();
        };
        const timer = setTimeout(done, Math.max(0, ms));
        signal.addEventListener('abort', done, { once: true });
        interrupt = done;
      });

    try {
      await this.ensureSubscribed();
      const now = Date.now();
      const started = cursor === null ? { from: afterInstant(readUpTo(now)), truncated: false } : events.start(cursor, params.maxAgeMs, now);
      let from: Position = started.from;
      if (!(await notify(EVENTS_NOTIFICATION.active, { cursor: await events.encodeCursor(sub, from), truncated: started.truncated, heartbeatMs }))) return {};
      let lastSent = Date.now();
      let lastCheck = lastSent;
      let first = true;

      while (!signal.aborted && !stopped) {
        if (!first && !wakeDue) await sleep(heartbeatMs - (Date.now() - lastSent));
        first = false;
        wakeDue = false;
        if (signal.aborted || stopped) break;

        if (Date.now() - lastCheck >= heartbeatMs) {
          lastCheck = Date.now();
          const reason = await this.revalidate(ctx, authorization);
          if (reason) {
            end = reason;
            const error =
              reason === 'disabled'
                ? new EventsError('NotFound', msg('events.disabled'), { kind: 'event' })
                : new EventsError('Forbidden', msg('events.accessRevoked'));
            await notify(EVENTS_NOTIFICATION.terminated, { error: error.toErrorObject(ctx.principal.locale) });
            break;
          }
        }

        try {
          for (;;) {
            const read = await events.read(sub, from, batch);
            events.observeLag('push', read.items);
            for (const item of read.items) {
              if (!(await notify(EVENTS_NOTIFICATION.event, { ...item.occurrence, cursor: await events.encodeCursor(sub, item.position) }))) break;
              delivered += 1;
              lastSent = Date.now();
            }
            from = read.next;
            if (!read.hasMore || signal.aborted) break;
          }
        } catch (err) {
          // recoverable: the stream stays open and the next tick reads again from the same position
          this.deps.logger.warn({ err, tenantId: ctx.tenantId }, 'events stream read failed');
          await notify(EVENTS_NOTIFICATION.error, { error: { code: -32603, message: 'Internal error', data: { reason: 'read_failed' } } });
          lastSent = Date.now();
          continue;
        }
        if (Date.now() - lastSent >= heartbeatMs - 50) {
          if (!(await notify(EVENTS_NOTIFICATION.heartbeat, { cursor: await events.encodeCursor(sub, from) }))) break;
          lastSent = Date.now();
        }
      }
      // closed by the server (shutdown, termination): the final frame; on a client abort nobody reads it
      return { resultType: 'complete', _meta: meta };
    } finally {
      clearTimeout(wakeTimer);
      tenantStreams.delete(listener);
      if (!tenantStreams.size) this.byTenant.delete(ctx.tenantId);
      release();
      record({ name: sub.name, mode: 'push', delivered, end });
    }
  }

  /**
   * Graceful shutdown (before the HTTP server closes): every stream ends with its final frame so
   * clients reconnect elsewhere with their cursor, never with `terminated`.
   */
  async close(timeoutMs = 5_000): Promise<void> {
    this.closing = true;
    if (this.total > 0) {
      const drained = new Promise<void>((resolve) => this.drained.add(resolve));
      for (const listeners of this.byTenant.values()) for (const l of listeners) l.signal('shutdown');
      await Promise.race([drained, new Promise((r) => setTimeout(r, timeoutMs).unref())]);
    }
    this.subscriber?.disconnect();
    this.subscriber = undefined;
    this.subscribed = undefined;
  }
}
