import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { NodeStreamableHTTPServerTransport, toWebRequest } from '@modelcontextprotocol/node';
import { createMcpHandler, isLegacyRequest, type AuthInfo, type McpHttpHandler, type Server } from '@modelcontextprotocol/server';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { CallContext } from '../proxy/executor';
import { msg, translate } from '@mcp-gateway/i18n/server';
import { legacyClient } from './call-context';
import { EVENTS_ERROR, eventsHeaderMismatch } from './events/protocol';

/** Key of the resolved `CallContext` inside the pass-through `authInfo.extra` (never sent anywhere). */
const CTX_KEY = 'io.github.leandro-jm.mcp-gateway/ctx';

/** Era of one request, decided by the SDK's own classifier (ADR-021). */
export interface Classified {
  legacy: boolean;
  request: Request;
}

/**
 * Classifies one request. The web `Request` carries a signal aborted when the client goes away
 * before the response ends, so the SDK cancels the handler (`ctx.mcpReq.signal`): long-lived
 * requests such as `events/stream` release what they hold (ADR-032 §5).
 */
export async function classify(req: FastifyRequest, reply: FastifyReply): Promise<Classified> {
  const aborter = new AbortController();
  reply.raw.once('close', () => {
    if (!reply.raw.writableFinished) aborter.abort();
  });
  const request = await toWebRequest(req.raw, req.body, { signal: aborter.signal });
  return { request, legacy: await isLegacyRequest(request, req.body) };
}

/** The route already authenticated the caller: the SDK only carries the context to the factory. */
function authInfoOf(ctx: CallContext): AuthInfo {
  return { token: '', clientId: ctx.principal.clientId ?? ctx.principal.sub, scopes: ctx.principal.scopes ?? [], extra: { [CTX_KEY]: ctx } };
}

function contextOf(authInfo: AuthInfo | undefined): CallContext {
  const ctx = authInfo?.extra?.[CTX_KEY] as CallContext | undefined;
  if (!ctx) throw new Error('MCP request without a resolved call context');
  return ctx;
}

/**
 * One MCP surface (`/mcp`, `/mcp/omni`, `/mcp/observability`…) served on both protocol eras
 * (ADR-021). 2026-07-28 requests go through the SDK's `createMcpHandler` (strict, JSON
 * responses); 2025-era requests keep the stateless JSON transport of ADR-001. Either way, a
 * fresh low-level `Server` is built per request from the caller's context, because the catalog
 * is dynamic per tenant, subject and virtual server.
 */
export interface McpSurfaceOptions {
  /**
   * Requests answered as a stream (`responseMode: 'auto'`): validation errors still come back as
   * plain JSON, and the first notification turns the response into SSE. Everything else stays
   * JSON only, as before.
   */
  streams?: (body: unknown) => boolean;
}

export class McpSurface {
  private readonly modern: McpHttpHandler;
  private readonly streaming: McpHttpHandler | undefined;

  constructor(
    private readonly build: (ctx: CallContext) => Server,
    private readonly opts: McpSurfaceOptions = {},
  ) {
    const factory = (rc: { authInfo?: AuthInfo }) => build(contextOf(rc.authInfo));
    this.modern = createMcpHandler(factory, { legacy: 'reject', responseMode: 'json' });
    this.streaming = opts.streams ? createMcpHandler(factory, { legacy: 'reject', responseMode: 'auto' }) : undefined;
  }

  /**
   * Serves one request. `beforeLegacy` runs before the 2025-era transport writes its response
   * (e.g. to add the stateless session id header on `initialize`).
   */
  async serve(req: FastifyRequest, reply: FastifyReply, ctx: CallContext, cls: Classified, beforeLegacy?: () => void): Promise<void> {
    reply.hijack();
    if (cls.legacy) {
      beforeLegacy?.();
      const server = this.build({ ...ctx, client: legacyClient(ctx.identity?.protocolVersion) });
      const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      reply.raw.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
      return;
    }
    // `Mcp-Name` of the events methods, which the SDK does not know (ADR-032 §4)
    const mismatch = eventsHeaderMismatch(req.body, req.headers['mcp-name']);
    if (mismatch) {
      const message = translate(msg('events.headerMismatch'), ctx.principal.locale);
      reply.raw.writeHead(400, { 'content-type': 'application/json' });
      reply.raw.end(JSON.stringify({ jsonrpc: '2.0', id: mismatch.id, error: { code: EVENTS_ERROR.HeaderMismatch, message } }));
      return;
    }
    const handler = this.streaming && this.opts.streams?.(req.body) ? this.streaming : this.modern;
    const res = await handler.fetch(cls.request, { authInfo: authInfoOf(ctx), parsedBody: req.body });
    reply.raw.writeHead(res.status, Object.fromEntries(res.headers.entries()));
    if (!res.body) {
      reply.raw.end();
      return;
    }
    // piped, never buffered: an SSE response reaches the client frame by frame
    try {
      await pipeline(Readable.fromWeb(res.body as never), reply.raw);
    } catch (err) {
      // the client went away mid-response: the request signal already cancelled the handler
      if ((err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') throw err;
    }
  }

  close(): Promise<void> {
    return Promise.all([this.modern.close(), this.streaming?.close()]).then(() => undefined);
  }
}
