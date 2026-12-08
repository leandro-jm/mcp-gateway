import { ValidationError } from '@mcp-gateway/core';
import { msg } from '@mcp-gateway/i18n/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const FORM_BODY_LIMIT = 64 * 1024;
/** No OAuth request or page form comes close; bounds the work an unauthenticated body can cause. */
const MAX_FORM_PARAMS = 64;

/**
 * `application/x-www-form-urlencoded` bodies (OAuth endpoints and the login/consent forms), only
 * in the OAuth scope. A repeated key becomes an array, which the `oauth` package rejects
 * (RFC 6749 §3.1: parameters must not be included more than once). More than `MAX_FORM_PARAMS`
 * parameters is `VALIDATION_ERROR` (400), so the parse stays linear and small before any rate limit.
 */
export function registerFormParser(app: FastifyInstance): void {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: FORM_BODY_LIMIT }, (_req, body, done) => {
    try {
      done(null, parseForm(body as string));
    } catch (err) {
      done(err as Error, undefined);
    }
  });
}

export function parseForm(body: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = Object.create(null);
  let count = 0;
  for (const [key, value] of new URLSearchParams(body)) {
    if (++count > MAX_FORM_PARAMS) throw new ValidationError(msg('common.invalidRequest'));
    const prev = out[key];
    if (prev === undefined) out[key] = value;
    else if (Array.isArray(prev)) prev.push(value);
    else out[key] = [prev, value];
  }
  return out;
}

/** A form field as a bounded string (`''` when absent, repeated or too long). */
export function field(body: unknown, name: string, max = 4096): string {
  const value = (body as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' && value.length <= max ? value : '';
}

export const BROWSER_COOKIE = 'mgw_oauth';

export function readCookie(req: FastifyRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** Binds the authorization in progress to this browser; only sent back to the authorize routes. */
export function setBrowserCookie(reply: FastifyReply, value: string, opts: { path: string; secure: boolean; maxAgeSeconds: number }): void {
  const attrs = [`${BROWSER_COOKIE}=${value}`, `Path=${opts.path}`, `Max-Age=${opts.maxAgeSeconds}`, 'HttpOnly', 'SameSite=Lax'];
  if (opts.secure) attrs.push('Secure');
  reply.header('set-cookie', attrs.join('; '));
}
