/**
 * Wire format of the MCP Events extension (Beta, SEP-3415), transcribed from
 * `modelcontextprotocol/ext-events` `specification/beta/events/events.mdx` at commit
 * {@link EVENTS_SPEC_COMMIT}. Every method name, field, error code and envelope the gateway speaks
 * lives here, so a spec change touches only this module (ADR-032 §7).
 */
import { msg, translate, type ServerMessage } from '@mcp-gateway/i18n/server';
import type { Locale } from '@mcp-gateway/i18n';
import { ProtocolError as McpProtocolError } from '@modelcontextprotocol/server';

export const EVENTS_SPEC_COMMIT = 'a96103eecda04eea2656efb4f765a8fba709f163';
export const EVENTS_EXTENSION = 'io.modelcontextprotocol/events';

export const EVENTS_METHOD = {
  list: 'events/list',
  poll: 'events/poll',
  stream: 'events/stream',
  subscribe: 'events/subscribe',
  unsubscribe: 'events/unsubscribe',
} as const;

export const EVENTS_NOTIFICATION = {
  active: 'notifications/events/active',
  event: 'notifications/events/event',
  heartbeat: 'notifications/events/heartbeat',
  error: 'notifications/events/error',
  terminated: 'notifications/events/terminated',
} as const;

/** Correlation key of every `notifications/events/*` message: the JSON-RPC id of the `events/stream`. */
export const SUBSCRIPTION_ID_META = 'io.modelcontextprotocol/subscriptionId';

/** Spec error codes (Error Handling). */
export const EVENTS_ERROR = {
  InvalidParams: -32602,
  HeaderMismatch: -32020,
  NotFound: -32023,
  Forbidden: -32024,
  ResourceExhausted: -32025,
  Unsupported: -32026,
  CallbackEndpointError: -32027,
} as const;

export type EventsErrorName = keyof typeof EVENTS_ERROR;

/** Methods that carry `params.name` and so the `Mcp-Name` header (Streamable HTTP: Routing Headers). */
const NAMED_METHODS: ReadonlySet<string> = new Set([EVENTS_METHOD.poll, EVENTS_METHOD.stream, EVENTS_METHOD.subscribe, EVENTS_METHOD.unsubscribe]);

export type DeliveryMode = 'poll' | 'push' | 'webhook';

export interface EventDescriptor {
  name: string;
  title?: string;
  description: string;
  delivery: DeliveryMode[];
  inputSchema: Record<string, unknown>;
  payloadSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export interface EventOccurrence {
  eventId: string;
  name: string;
  /** ISO 8601. */
  timestamp: string;
  data: Record<string, unknown>;
  /** Push and webhook only: the position after this occurrence. */
  cursor?: string | null;
  _meta?: Record<string, unknown>;
}

export interface PollResult {
  resultType: 'complete';
  events: EventOccurrence[];
  cursor: string | null;
  truncated: boolean;
  hasMore: boolean;
  nextPollMs: number;
}

/** Parsed params shared by `events/poll` and `events/stream`. */
export interface SubscriptionParams {
  name: string;
  arguments: Record<string, unknown>;
  cursor: string | null;
  maxAgeMs?: number;
  maxEvents?: number;
  heartbeatMs?: number;
}

/** A spec error with a gateway message; rendered in the principal's locale at the edge. */
export class EventsError extends Error {
  constructor(
    readonly kind: EventsErrorName,
    readonly msg: ServerMessage,
    readonly data?: Record<string, unknown>,
  ) {
    super(msg.key);
  }

  get code(): number {
    return EVENTS_ERROR[this.kind];
  }

  toProtocolError(locale: Locale): McpProtocolError {
    return new McpProtocolError(this.code, translate(this.msg, locale), this.data);
  }

  /** The `error` object of `notifications/events/error|terminated`. */
  toErrorObject(locale: Locale): { code: number; message: string; data?: Record<string, unknown> } {
    return { code: this.code, message: translate(this.msg, locale), ...(this.data ? { data: this.data } : {}) };
  }
}

const invalid = (method: string, field: string) => new EventsError('InvalidParams', msg('events.invalidParams', { method, field }));

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function optionalInt(method: string, params: Record<string, unknown>, field: string, min: number): number | undefined {
  const v = params[field];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) throw invalid(method, field);
  return v;
}

/**
 * `events/poll` and `events/stream` params. An absent `cursor` is the same as `null` (Cursor
 * Lifecycle: "Absent means null"); unknown top-level fields are ignored, as in any MCP request.
 */
export function parseSubscriptionParams(method: string, raw: unknown): SubscriptionParams {
  if (!isObject(raw)) throw invalid(method, 'params');
  const { name, cursor } = raw;
  const args = raw.arguments ?? {};
  if (typeof name !== 'string' || !name || name.length > 256) throw invalid(method, 'name');
  if (!isObject(args)) throw invalid(method, 'arguments');
  if (cursor !== undefined && cursor !== null && (typeof cursor !== 'string' || cursor.length > 512)) throw invalid(method, 'cursor');
  const maxAgeMs = optionalInt(method, raw, 'maxAgeMs', 0);
  const maxEvents = optionalInt(method, raw, 'maxEvents', 1);
  const heartbeatMs = optionalInt(method, raw, 'heartbeatMs', 1);
  return {
    name,
    arguments: args,
    cursor: typeof cursor === 'string' ? cursor : null,
    ...(maxAgeMs !== undefined ? { maxAgeMs } : {}),
    ...(maxEvents !== undefined ? { maxEvents } : {}),
    ...(heartbeatMs !== undefined ? { heartbeatMs } : {}),
  };
}

const BASE64_SENTINEL = /^=\?base64\?((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)\?=$/;

/** A header value, with the SEP-2243 Base64 sentinel decoded; `undefined` when the sentinel is invalid. */
export function decodeHeaderValue(value: string): string | undefined {
  if (!value.startsWith('=?base64?')) return value;
  const m = BASE64_SENTINEL.exec(value);
  if (!m) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(m[1]!, 'base64'));
  } catch {
    return undefined;
  }
}

/**
 * Checks the `Mcp-Name` header of a named `events/*` request against `params.name`: missing or
 * different is a `HeaderMismatch` (HTTP 400). The SDK only validates the methods it knows, so the
 * gateway does it before dispatch. Returns the JSON-RPC id to answer with on mismatch.
 */
export function eventsHeaderMismatch(body: unknown, header: string | string[] | undefined): { id: string | number | null } | undefined {
  if (!isObject(body) || typeof body.method !== 'string' || !NAMED_METHODS.has(body.method)) return undefined;
  const id = typeof body.id === 'string' || typeof body.id === 'number' ? body.id : null;
  const raw = Array.isArray(header) ? header[0] : header;
  const name = isObject(body.params) ? body.params.name : undefined;
  if (raw === undefined || typeof name !== 'string') return { id };
  return decodeHeaderValue(raw) === name ? undefined : { id };
}

/** Is this JSON-RPC body an `events/stream` request (served as SSE)? */
export function isStreamRequest(body: unknown): boolean {
  return isObject(body) && body.method === EVENTS_METHOD.stream;
}
