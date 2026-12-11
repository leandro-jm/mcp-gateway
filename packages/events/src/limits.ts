/** Server bounds for the client-tunable knobs of the events extension (ADR-032 §4–§5). */
export const EVENT_LIMITS = {
  maxEvents: { default: 100, max: 500 },
  /** `nextPollMs` floor: the spec asks clients for 1000 ms, the gateway never recommends less. */
  pollIntervalMs: { default: 5_000, min: 1_000, max: 300_000 },
  heartbeatMs: { default: 30_000, min: 10_000, max: 60_000 },
} as const;

const intOr = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : fallback);

/** Events per poll: the client cap within the server ceiling, at least one. */
export function grantMaxEvents(requested: unknown): number {
  const { default: def, max } = EVENT_LIMITS.maxEvents;
  return Math.min(max, Math.max(1, intOr(requested, def)));
}

/** Heartbeat interval granted on `notifications/events/active`: the suggestion, clamped (the grant is authoritative). */
export function grantHeartbeatMs(requested: unknown): number {
  const { default: def, min, max } = EVENT_LIMITS.heartbeatMs;
  return Math.min(max, Math.max(min, intOr(requested, def)));
}

/** Recommended `nextPollMs` from the tenant setting, kept within the server bounds. */
export function pollIntervalMs(setting: unknown): number {
  const { default: def, min, max } = EVENT_LIMITS.pollIntervalMs;
  return Math.min(max, Math.max(min, intOr(setting, def)));
}
