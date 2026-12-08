import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseComposite, validateComposite, type CatalogTool } from '../src';

const entry = pathToFileURL(fileURLToPath(new URL('../src/index.ts', import.meta.url))).href;

/**
 * Runs a composite in a child process: a catastrophic regex blocks the event loop, so a hang must
 * not freeze the test runner. The child prints the error code (or `ok`) and is killed on timeout.
 */
function runInChild(arg: string, input: Record<string, unknown>): { code?: string; key?: string; timedOut: boolean } {
  const script = `
    const { executeComposite, parseComposite } = await import(${JSON.stringify(entry)});
    const def = parseComposite({ name: 'redos', description: 'x', steps: [{ id: 'a', tool: 't', args: { v: ${JSON.stringify(arg)} } }] });
    try {
      await executeComposite(def, ${JSON.stringify(input)}, { callStep: async () => 'called' });
      console.log(JSON.stringify({ code: 'ok' }));
    } catch (err) {
      console.log(JSON.stringify({ code: err.code, key: err.msg && err.msg.params && err.msg.params.error && err.msg.params.error.key }));
    }
  `;
  const res = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 8000, killSignal: 'SIGKILL' });
  if (res.signal) return { timedOut: true };
  const line = res.stdout.trim().split('\n').pop() ?? '{}';
  return { ...(JSON.parse(line) as { code?: string; key?: string }), timedOut: false };
}

const evil = { code: `${'a'.repeat(34)}!`, pattern: '^(a+)+$' };

describe('catastrophic regular expressions in composite expressions', () => {
  it('a regex literal with nested quantifiers is refused instead of hanging the process', { timeout: 20_000 }, () => {
    const r = runInChild('$match($input.code, /^(a+)+$/)', evil);
    expect(r.timedOut).toBe(false);
    expect(r.code).toBe('UNSAFE_REGEX');
    expect(r.key).toBe('composition.unsafeRegex');
  });

  it('a regex built at runtime through $eval is refused too', { timeout: 20_000 }, () => {
    const r = runInChild('$eval("$match($input.code, /" & $input.pattern & "/)")', evil);
    expect(r.timedOut).toBe(false);
    expect(r.code).toBe('UNSAFE_REGEX');
  });

  it('safe regex literals still evaluate', { timeout: 20_000 }, () => {
    expect(runInChild('$match($input.code, /^a+!$/).match', evil)).toEqual({ code: 'ok', timedOut: false });
  });

  it('validateComposite rejects unsafe regex literals at write time', () => {
    const catalog = new Map<string, CatalogTool>([
      ['t', { id: 't', name: 't', kind: 'openapi', state: 'enabled', inputSchema: { type: 'object', properties: { v: {} } }, annotations: {}, effect: 'read' }],
    ]);
    const def = parseComposite({
      name: 'redos',
      description: 'x',
      steps: [{ id: 'a', tool: 't', args: { v: '$match($input.code, /^(a+)+$/)' }, when: '$contains($input.code, /^a+$/)' }],
      output: '$replace($steps.a, /(x|xx)+/, "")',
    });
    const r = validateComposite(def, catalog);
    expect(r.valid).toBe(false);
    expect(r.errors.map((e) => [e.path, e.message.key])).toEqual([
      ['steps[0](a)', 'composition.unsafeRegex'],
      ['output', 'composition.unsafeRegex'],
    ]);
  });
});
