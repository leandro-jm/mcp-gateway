import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger';

describe('logger', () => {
  it('does not leak credentials or sensitive headers', () => {
    const lines: string[] = [];
    const dest = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const log = createLogger('info', dest);
    log.info({ req: { headers: { authorization: 'Bearer tok-123', 'x-api-key': 'key-456' } } }, 'req');
    log.info({ credential: { config: { clientSecret: 'sec-789' } }, clientSecret: 'sec-000', password: 'pwd' }, 'cred');
    const out = lines.join('');
    for (const s of ['tok-123', 'key-456', 'sec-789', 'sec-000', '"pwd"']) expect(out).not.toContain(s);
    expect(out).toContain('[REDACTED]');
  });

  it('logs only the type and code of non-Error throwables (JSONata errors carry the value)', () => {
    const lines: string[] = [];
    const log = createLogger('info', new Writable({ write: (c, _e, cb) => (lines.push(String(c)), cb()) }));
    const jsonataError = { code: 'D3030', value: 'Gabriela Santos', token: 'number', message: 'Unable to cast value to a number: "Gabriela Santos"' };
    log.error({ err: jsonataError }, 'unexpected failure');
    log.error({ err: new Error('boom') }, 'real error');
    const out = lines.join('');
    expect(out).not.toContain('Gabriela Santos');
    expect(out).toContain('"code":"D3030"');
    expect(out).toContain('boom');
  });
});
