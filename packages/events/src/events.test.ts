import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  afterInstant,
  beforeInstant,
  comparePositions,
  cursorKey,
  decodeCursor,
  encodeCursor,
  grantHeartbeatMs,
  grantMaxEvents,
  nextPosition,
  pollIntervalMs,
  REPLAY_CEILING_MS,
  SETTLE_MS,
  startPosition,
  type Position,
} from './index';

const ID_A = '0b6c7a52-6a51-4c55-9f0e-6f1d7f3b2a01';
const ID_B = '9d6a7a52-6a51-4c55-9f0e-6f1d7f3b2a02';
const scope = { tenantId: 't-1', sub: 'alice' };

describe('positions', () => {
  it('orders by instant, then id, then kind', () => {
    const p = (at: number, id: string, kind: number): Position => ({ at, id, kind });
    expect(comparePositions(p(1, ID_B, 1), p(2, ID_A, 0))).toBe(-1);
    expect(comparePositions(p(2, ID_A, 1), p(2, ID_B, 0))).toBe(-1);
    expect(comparePositions(p(2, ID_A, 0), p(2, ID_A, 1))).toBe(-1);
    expect(comparePositions(p(2, ID_A, 1), p(2, ID_A, 1))).toBe(0);
  });

  it('instant sentinels bracket every occurrence of that instant', () => {
    const occ = { at: 10, id: ID_A, kind: 1 };
    expect(comparePositions(beforeInstant(10), occ)).toBe(-1);
    expect(comparePositions(afterInstant(10), occ)).toBe(1);
    expect(comparePositions(afterInstant(9), beforeInstant(10))).toBe(-1);
  });
});

describe('cursor', () => {
  const key = cursorKey(randomBytes(32));
  const pos = { at: 1_700_000_000_000, id: ID_A, kind: 1 };

  it('round-trips for the same tenant key and subject', () => {
    expect(decodeCursor(key, scope, encodeCursor(key, scope, pos))).toEqual(pos);
  });

  it('is opaque: neither the subject nor the id appear in clear', () => {
    const c = encodeCursor(key, scope, pos);
    expect(c).not.toContain('alice');
    expect(c).not.toContain(ID_A);
  });

  it('rejects a cursor of another subject of the same tenant', () => {
    expect(decodeCursor(key, { ...scope, sub: 'bob' }, encodeCursor(key, scope, pos))).toBeUndefined();
  });

  it('rejects a cursor minted under another tenant key', () => {
    const other = cursorKey(randomBytes(32));
    expect(decodeCursor(other, scope, encodeCursor(key, scope, pos))).toBeUndefined();
  });

  it('rejects altered, truncated and malformed cursors', () => {
    const c = encodeCursor(key, scope, pos);
    const [v, body, sig] = c.split('.') as [string, string, string];
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), a: 0 })).toString('base64url');
    expect(decodeCursor(key, scope, `${v}.${forged}.${sig}`)).toBeUndefined();
    expect(decodeCursor(key, scope, c.slice(0, -2))).toBeUndefined();
    expect(decodeCursor(key, scope, `v2.${body}.${sig}`)).toBeUndefined();
    expect(decodeCursor(key, scope, 'historyId_99842')).toBeUndefined();
    expect(decodeCursor(key, scope, 'x'.repeat(10_000))).toBeUndefined();
  });
});

describe('read window', () => {
  const now = 1_700_000_000_000;

  it('a null cursor starts at the read horizon, without history', () => {
    expect(startPosition({ cursor: null, now, maxAgeMs: 1 })).toEqual({ from: afterInstant(now - SETTLE_MS), truncated: false });
  });

  it('a recent cursor is kept as is', () => {
    const cursor = { at: now - 60_000, id: ID_A, kind: 0 };
    expect(startPosition({ cursor, now })).toEqual({ from: cursor, truncated: false });
  });

  it('maxAgeMs later than the cursor moves the start and marks truncated', () => {
    const cursor = { at: now - 600_000, id: ID_A, kind: 0 };
    expect(startPosition({ cursor, now, maxAgeMs: 300_000 })).toEqual({ from: beforeInstant(now - 300_000), truncated: true });
  });

  it('maxAgeMs earlier than the cursor changes nothing', () => {
    const cursor = { at: now - 60_000, id: ID_A, kind: 0 };
    expect(startPosition({ cursor, now, maxAgeMs: 300_000 }).truncated).toBe(false);
  });

  it('a cursor older than the replay ceiling is moved to it and marked truncated', () => {
    const cursor = { at: now - REPLAY_CEILING_MS - 1, id: ID_A, kind: 0 };
    expect(startPosition({ cursor, now })).toEqual({ from: beforeInstant(now - REPLAY_CEILING_MS), truncated: true });
  });

  it('advances to the horizon through quiet periods and never moves backwards', () => {
    const from = { at: now - 60_000, id: ID_A, kind: 0 };
    expect(nextPosition(from, undefined, false, now - SETTLE_MS)).toEqual(afterInstant(now - SETTLE_MS));
    const ahead = { at: now + 5_000, id: ID_A, kind: 0 };
    expect(nextPosition(ahead, undefined, false, now - SETTLE_MS)).toEqual(ahead);
  });

  it('stops at the last occurrence returned when the batch was cut short', () => {
    const from = beforeInstant(now - 60_000);
    const last = { at: now - 30_000, id: ID_B, kind: 1 };
    expect(nextPosition(from, last, true, now - SETTLE_MS)).toEqual(last);
  });
});

describe('limits', () => {
  it('clamps maxEvents within 1..500 with a default of 100', () => {
    expect(grantMaxEvents(undefined)).toBe(100);
    expect(grantMaxEvents(0)).toBe(1);
    expect(grantMaxEvents(10_000)).toBe(500);
    expect(grantMaxEvents('50')).toBe(100);
  });

  it('clamps the heartbeat within 10..60 s with a default of 30 s', () => {
    expect(grantHeartbeatMs(undefined)).toBe(30_000);
    expect(grantHeartbeatMs(1)).toBe(10_000);
    expect(grantHeartbeatMs(15_000)).toBe(15_000);
    expect(grantHeartbeatMs(600_000)).toBe(60_000);
  });

  it('never recommends polling faster than once a second', () => {
    expect(pollIntervalMs(undefined)).toBe(5_000);
    expect(pollIntervalMs(10)).toBe(1_000);
  });
});
