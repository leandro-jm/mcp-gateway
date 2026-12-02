import { LOG_REDACT_PATHS } from '@mcp-gateway/core';
import pino, { type DestinationStream, type Logger } from 'pino';

export type { Logger };

/**
 * Errors keep message and stack; anything else thrown (JSONata throws plain objects carrying the
 * offending value) keeps only its type and code, so upstream data cannot ride into the logs.
 */
export function serializeError(err: unknown): unknown {
  if (err instanceof Error) return pino.stdSerializers.err(err);
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    return { type: err.constructor?.name ?? 'Object', ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}) };
  }
  return { type: typeof err };
}

/** Logger that redacts sensitive keys (auth headers, secrets, credential configs). */
export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: { service: 'mcp-gateway' },
      redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' },
      serializers: { err: serializeError },
    },
    destination,
  );
}
