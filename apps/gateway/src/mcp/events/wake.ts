import type { Redis } from 'ioredis';
import type { Logger } from '../../logger';

/**
 * Pub/sub channel that wakes the push streams of a tenant (ADR-032 §5). It carries no payload:
 * Postgres stays the source of truth, so a lost message only delays delivery to the next tick.
 */
export const EVENTS_WAKE_CHANNEL = 'events:wake';

/** Tells every replica that something changed for the tenant's event streams. Best effort. */
export async function wakeEvents(redis: Pick<Redis, 'publish'>, tenantId: string, logger?: Logger): Promise<void> {
  try {
    await redis.publish(EVENTS_WAKE_CHANNEL, tenantId);
  } catch (err) {
    logger?.warn({ err, tenantId }, 'failed to publish the events wake-up');
  }
}
