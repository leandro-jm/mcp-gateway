/**
 * Position in an event sequence ordered by `(at, id, kind)` (ADR-032 §3): the instant of the
 * occurrence (epoch ms), the id of the row it comes from and its kind within that row. Two
 * occurrences never share all three, so the order is total and a cursor can point between any two.
 */
export interface Position {
  at: number;
  id: string;
  kind: number;
}

const MIN_ID = '00000000-0000-0000-0000-000000000000';
const MAX_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
/** Below and above every real kind, so a sentinel position sorts before/after a whole instant. */
const MIN_KIND = -1;
const MAX_KIND = 99;

/** Just before everything that happened at `at` (inclusive start of an instant). */
export const beforeInstant = (at: number): Position => ({ at, id: MIN_ID, kind: MIN_KIND });

/** Just after everything that happened at `at` or earlier. */
export const afterInstant = (at: number): Position => ({ at, id: MAX_ID, kind: MAX_KIND });

export function comparePositions(a: Position, b: Position): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return a.kind === b.kind ? 0 : a.kind < b.kind ? -1 : 1;
}

export const maxPosition = (a: Position, b: Position): Position => (comparePositions(a, b) >= 0 ? a : b);
