import type { ApprovalOccurrence } from '@mcp-gateway/db';
import type { Locale } from '@mcp-gateway/i18n';
import { msg, translate } from '@mcp-gateway/i18n/server';
import type { DeliveryMode, EventDescriptor, EventOccurrence } from './protocol';

/** The approval event type (ADR-032 §2). Its descriptor only grows additively for the life of this name. */
export const APPROVAL_EVENT = 'gateway_approval_updated';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function approvalDescriptor(locale: Locale, delivery: DeliveryMode[]): EventDescriptor {
  return {
    name: APPROVAL_EVENT,
    title: translate(msg('events.approvalTitle'), locale),
    description: translate(msg('events.approvalDescription'), locale),
    delivery,
    inputSchema: {
      type: 'object',
      properties: { approvalId: { type: 'string', format: 'uuid', description: translate(msg('events.approvalIdArg'), locale) } },
      additionalProperties: false,
    },
    payloadSchema: {
      type: 'object',
      properties: {
        approvalId: { type: 'string', format: 'uuid' },
        status: { type: 'string', enum: ['approved', 'rejected', 'expired'] },
        toolName: { type: 'string' },
        decidedAt: { type: ['string', 'null'], format: 'date-time' },
        expiresAt: { type: 'string', format: 'date-time' },
        url: { type: 'string', format: 'uri' },
      },
      required: ['approvalId', 'status', 'toolName', 'expiresAt', 'url'],
    },
  };
}

/** Validated subscription arguments; `undefined` when they do not fit the `inputSchema`. */
export function approvalArguments(args: Record<string, unknown>): { approvalId?: string } | undefined {
  const keys = Object.keys(args);
  if (keys.some((k) => k !== 'approvalId')) return undefined;
  if (args.approvalId === undefined) return {};
  return typeof args.approvalId === 'string' && UUID.test(args.approvalId) ? { approvalId: args.approvalId.toLowerCase() } : undefined;
}

/**
 * One occurrence as the client sees it. `eventId` is `<approvalId>:<status>`, stable across polls,
 * streams and replicas. The payload never carries arguments, the preview or the decision note.
 */
export function approvalOccurrence(o: ApprovalOccurrence, url: string): EventOccurrence {
  return {
    eventId: `${o.approvalId}:${o.status}`,
    name: APPROVAL_EVENT,
    timestamp: o.at.toISOString(),
    data: {
      approvalId: o.approvalId,
      status: o.status,
      toolName: o.toolName,
      decidedAt: o.decidedAt?.toISOString() ?? null,
      expiresAt: o.expiresAt.toISOString(),
      url,
    },
  };
}
