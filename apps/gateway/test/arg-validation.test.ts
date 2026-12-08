import { ValidationError } from '@mcp-gateway/core';
import { describe, expect, it } from 'vitest';
import { ArgValidator } from '../src/proxy/validation';

function errorOf(fn: () => void): ValidationError {
  try {
    fn();
  } catch (err) {
    if (err instanceof ValidationError) return err;
    throw err;
  }
  throw new Error('expected a ValidationError');
}

describe('ArgValidator', () => {
  it('validates `pattern` with safe expressions', () => {
    const v = new ArgValidator();
    const schema = { type: 'object', properties: { id: { type: 'string', pattern: '^[0-9]{3}-[a-z]+$' } } };
    expect(() => v.validate('safe', schema, { id: '123-abc' })).not.toThrow();
    expect(errorOf(() => v.validate('safe', schema, { id: 'x' })).msg.key).toBe('proxy.invalidArgs');
  });

  it('refuses a schema whose `pattern` backtracks catastrophically, without running it', () => {
    const v = new ArgValidator();
    const schema = { type: 'object', properties: { x: { type: 'string', pattern: '^(a+)+$' } } };
    // Matching this input against `^(a+)+$` took over a second of event loop
    const started = performance.now();
    const err = errorOf(() => v.validate('redos', schema, { x: `${'a'.repeat(25)}!` }));
    expect(err.msg).toEqual({ key: 'proxy.unsafeInputSchemaPattern', params: { pattern: '^(a+)+$' } });
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('refuses an unsafe `patternProperties` key too', () => {
    const v = new ArgValidator();
    const schema = { type: 'object', patternProperties: { '^(a|aa)+$': { type: 'string' } } };
    expect(errorOf(() => v.validate('redos-props', schema, { a: 'x' })).msg.key).toBe('proxy.unsafeInputSchemaPattern');
  });
});
