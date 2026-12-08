import { scopeHash } from '@mcp-gateway/events';
import type { Redis } from 'ioredis';
import type { Logger } from '../../logger';

/**
 * Pub/sub channel that wakes push streams (ADR-032 §5). The message is the tenant id, optionally
 * followed by a space and the scope hash of the subject whose events changed (never the subject
 * itself): Postgres stays the source of truth, so a lost message only delays delivery to the next
 * heartbeat.
 */
export const EVENTS_WAKE_CHANNEL = 'events:wake';

/** A wake-up message: the tenant and, when known, the hashed subject. */
export function wakeMessage(tenantId: string, sub?: string): string {
  return sub === undefined ? tenantId : `${tenantId} ${scopeHash({ tenantId, sub })}`;
}

/** Reads a wake-up message; a bare tenant id wakes every stream of the tenant. */
export function parseWakeMessage(message: string): { tenantId: string; subject?: string } {
  const [tenantId = '', subject] = message.split(' ', 2);
  return subject ? { tenantId, subject } : { tenantId };
}

/**
 * Tells every replica that events of `sub` in the tenant changed, so only that subject's streams
 * read (a decision would otherwise make every stream of the tenant query Postgres). Best effort.
 */
export async function wakeEvents(redis: Pick<Redis, 'publish'>, tenantId: string, sub?: string, logger?: Logger): Promise<void> {
  try {
    await redis.publish(EVENTS_WAKE_CHANNEL, wakeMessage(tenantId, sub));
  } catch (err) {
    logger?.warn({ err, tenantId }, 'failed to publish the events wake-up');
  }
}
