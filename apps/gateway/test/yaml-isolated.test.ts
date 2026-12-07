import { describe, expect, it } from 'vitest';
import { isYamlText, parseYamlIsolated, YamlParseError } from '../src/admin/yaml-isolated';

describe('YAML parsed off the event loop (security review 2026-12)', () => {
  it('parses YAML, keeps the alias limit and reports syntax errors', async () => {
    expect(await parseYamlIsolated('openapi: 3.1.0\npaths: { /a: { get: {} } }\n', { timeoutMs: 10_000 })).toEqual({ openapi: '3.1.0', paths: { '/a': { get: {} } } });
    const bomb = `a: &a [x]\n${Array.from({ length: 200 }, (_, i) => `k${i}: *a`).join('\n')}\n`;
    await expect(parseYamlIsolated(bomb, { timeoutMs: 10_000 })).rejects.toBeInstanceOf(YamlParseError);
    await expect(parseYamlIsolated('a: [unclosed', { timeoutMs: 10_000 })).rejects.toMatchObject({ timedOut: false });
  });

  it('stops a slow document at the timeout', async () => {
    const big = Array.from({ length: 60_000 }, (_, i) => `  /p${i}:\n    get: {operationId: o${i}, summary: x}`).join('\n');
    await expect(parseYamlIsolated(`paths:\n${big}\n`, { timeoutMs: 50 })).rejects.toMatchObject({ timedOut: true });
  });

  it('tells YAML from JSON and cURL', () => {
    expect(isYamlText('openapi: 3.1.0')).toBe(true);
    expect(isYamlText('  {"openapi": "3.1.0"}')).toBe(false);
    expect(isYamlText('curl https://api.example.com')).toBe(false);
  });
});
