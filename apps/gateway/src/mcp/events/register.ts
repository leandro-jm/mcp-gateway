import type { Server } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { CallContext } from '../../proxy/executor';
import { forRequest, requestInfo } from '../call-context';
import { EVENTS_METHOD, EventsError, parseSubscriptionParams } from './protocol';
import type { EventsService } from './service';

const anyParams = { params: z.unknown() };

/** Spec errors become JSON-RPC errors in the principal's locale; anything else is the SDK's. */
async function guarded<T>(ctx: CallContext, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof EventsError) throw err.toProtocolError(ctx.principal.locale);
    throw err;
  }
}

/**
 * Capabilities for `server/discover`, merged into the server's own: the events extension is
 * advertised only where it is served (ADR-032 §1).
 */
export function eventsExtensions(events: EventsService | undefined, ctx: CallContext): { extensions?: Record<string, Record<string, never>> } {
  return events?.enabledFor(ctx) ? { extensions: events.capability() } : {};
}

/**
 * `events/list`, `events/poll` and `events/stream` on a per-request server. Not registered for 2025-era clients or
 * tenants without events, so those get the SDK's `-32601` (spec: Fallback).
 */
export function registerEvents(server: Server, events: EventsService | undefined, ctx: CallContext): void {
  if (!events?.enabledFor(ctx)) return;
  server.setRequestHandler(EVENTS_METHOD.list, anyParams, async (_params, h) => {
    const reqCtx = forRequest(ctx, requestInfo(h, false));
    const list = events.list(reqCtx);
    events.recordList(reqCtx);
    return { resultType: 'complete', events: list } as never;
  });
  server.setRequestHandler(EVENTS_METHOD.poll, anyParams, async (params, h) => {
    const reqCtx = forRequest(ctx, requestInfo(h));
    return guarded(reqCtx, () => events.poll(reqCtx, parseSubscriptionParams(EVENTS_METHOD.poll, params))) as never;
  });
  const streams = events.streams;
  if (!streams) return;
  // answered through the surface's streaming handler (`responseMode: 'auto'`, see `isStreamRequest`)
  server.setRequestHandler(EVENTS_METHOD.stream, anyParams, async (params, h) => {
    const reqCtx = forRequest(ctx, requestInfo(h));
    return guarded(reqCtx, () => streams.serve(reqCtx, parseSubscriptionParams(EVENTS_METHOD.stream, params), h)) as never;
  });
}
