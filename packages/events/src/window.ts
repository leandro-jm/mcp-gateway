import { afterInstant, beforeInstant, comparePositions, type Position } from './position';

/**
 * Occurrences newer than this are not read yet (ADR-032 §3): a transaction that took its
 * timestamp before committing becomes visible within the window instead of being skipped.
 */
export const SETTLE_MS = 2_000;

/** Server replay ceiling: older cursors are moved here and reported as `truncated`. */
export const REPLAY_CEILING_MS = 7 * 24 * 3_600_000;

export interface StartInput {
  /** The decoded client cursor; `null` means "start from now". */
  cursor: Position | null;
  now: number;
  /** Client replay floor (`now − maxAgeMs`); ignored when the cursor is `null`. */
  maxAgeMs?: number | undefined;
  settleMs?: number;
  replayCeilingMs?: number;
}

export interface Start {
  /** Read occurrences strictly after this position. */
  from: Position;
  /** The read starts later than the client cursor: occurrences may have been skipped. */
  truncated: boolean;
}

/** Newest instant that may be read now (inclusive). */
export const readUpTo = (now: number, settleMs = SETTLE_MS): number => now - settleMs;

/**
 * Where a read starts (spec: Cursor Lifecycle): `null` starts at the current read horizon (no
 * history); otherwise the later of the cursor and the floor given by `maxAgeMs` or the server
 * replay ceiling, with `truncated` when the floor won.
 */
export function startPosition(input: StartInput): Start {
  const settle = input.settleMs ?? SETTLE_MS;
  if (input.cursor === null) return { from: afterInstant(readUpTo(input.now, settle)), truncated: false };
  let floor = input.now - (input.replayCeilingMs ?? REPLAY_CEILING_MS);
  if (input.maxAgeMs !== undefined) floor = Math.max(floor, input.now - input.maxAgeMs);
  const floorPos = beforeInstant(floor);
  if (comparePositions(input.cursor, floorPos) < 0) return { from: floorPos, truncated: true };
  return { from: input.cursor, truncated: false };
}

/**
 * Position to hand back after a read: the last occurrence returned when the batch was cut short,
 * otherwise everything up to the read horizon (the cursor advances through quiet periods), never
 * moving backwards.
 */
export function nextPosition(from: Position, last: Position | undefined, hasMore: boolean, upTo: number): Position {
  if (hasMore && last) return last;
  const horizon = afterInstant(upTo);
  const done = last && comparePositions(last, horizon) > 0 ? last : horizon;
  return comparePositions(done, from) >= 0 ? done : from;
}
