import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Position } from './position';

/** Who a cursor belongs to: it is only accepted back from the same tenant and subject. */
export interface CursorScope {
  tenantId: string;
  sub: string;
}

const VERSION = 'v1';
const MAC_BYTES = 16;
const MAX_CURSOR_CHARS = 512;

const b64 = (buf: Buffer | string) => Buffer.from(buf).toString('base64url');

/** Short hash of the scope: the cursor proves who it was minted for without naming them. */
export function scopeHash(scope: CursorScope): string {
  return createHash('sha256').update(`${scope.tenantId}\u0000${scope.sub}`).digest('base64url').slice(0, 22);
}

/** Cursor key for one tenant, derived from its data key: a cursor never verifies under another tenant. */
export function cursorKey(dataKey: Buffer): Buffer {
  return createHmac('sha256', dataKey).update('mcp-gateway/events/cursor/v1').digest();
}

const mac = (key: Buffer, body: string) => createHmac('sha256', key).update(`${VERSION}.${body}`).digest().subarray(0, MAC_BYTES);

/** Opaque, signed cursor (ADR-032 §3): `v1.<payload>.<mac>`, all base64url. */
export function encodeCursor(key: Buffer, scope: CursorScope, pos: Position): string {
  const body = b64(JSON.stringify({ s: scopeHash(scope), a: pos.at, i: pos.id, k: pos.kind }));
  return `${VERSION}.${body}.${b64(mac(key, body))}`;
}

/**
 * The position of a cursor minted by `encodeCursor` with the same key and scope; `undefined` when
 * it was minted elsewhere (another tenant or subject), altered or malformed.
 */
export function decodeCursor(key: Buffer, scope: CursorScope, cursor: string): Position | undefined {
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_CHARS) return undefined;
  const parts = cursor.split('.');
  if (parts.length !== 3 || parts[0] !== VERSION) return undefined;
  const [, body, sig] = parts as [string, string, string];
  const given = Buffer.from(sig, 'base64url');
  const expected = mac(key, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  const p = payload as { s?: unknown; a?: unknown; i?: unknown; k?: unknown };
  if (p.s !== scopeHash(scope)) return undefined;
  if (typeof p.a !== 'number' || !Number.isSafeInteger(p.a) || typeof p.i !== 'string' || typeof p.k !== 'number' || !Number.isInteger(p.k)) {
    return undefined;
  }
  return { at: p.a, id: p.i, kind: p.k };
}
