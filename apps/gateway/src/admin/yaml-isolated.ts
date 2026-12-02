// aliased: the tsup banner of the production bundle already declares `createRequire`
import { createRequire as nodeCreateRequire } from 'node:module';
import { Worker } from 'node:worker_threads';

/**
 * Worker body (plain CommonJS evaluated by `worker_threads`, so the build needs no extra
 * entrypoint). Returns JSON text: parsing it back on the main thread is linear.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
try {
  const { parse } = require(workerData.yamlPath);
  const json = JSON.stringify(parse(workerData.text, { maxAliasCount: 100 }) ?? null);
  parentPort.postMessage({ ok: true, json });
} catch (err) {
  parentPort.postMessage({ ok: false, message: String((err && err.message) || err).slice(0, 500) });
}
`;

const yamlPath = nodeCreateRequire(import.meta.url).resolve('yaml');

export class YamlParseError extends Error {
  constructor(
    message: string,
    readonly timedOut = false,
  ) {
    super(message);
    this.name = 'YamlParseError';
  }
}

export interface IsolatedYamlOptions {
  timeoutMs: number;
  /** Heap of the worker: a large document parses into several times its size. */
  maxHeapMb?: number;
}

/**
 * Parses YAML in a disposable worker thread (security review 2026-12): the `yaml` parser is
 * superlinear (seconds for a 1 MB spec, minutes near the 10 MB import limit) and, on the main
 * thread, an import by one tenant admin froze the gateway for every tenant. The worker is
 * terminated at the timeout. Alias expansion stays limited (ADR-003 T11).
 */
export function parseYamlIsolated(text: string, opts: IsolatedYamlOptions): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { text, yamlPath },
      resourceLimits: { maxOldGenerationSizeMb: opts.maxHeapMb ?? 512 },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new YamlParseError(`YAML parsing exceeded ${opts.timeoutMs} ms`, true))), opts.timeoutMs);
    worker.once('message', (m: { ok: true; json: string } | { ok: false; message: string }) =>
      finish(() => {
        if (!m.ok) return reject(new YamlParseError(m.message));
        try {
          resolve(JSON.parse(m.json));
        } catch (err) {
          reject(new YamlParseError((err as Error).message));
        }
      }),
    );
    worker.once('error', (err: Error) => finish(() => reject(new YamlParseError(err.message))));
    worker.once('exit', (code) => finish(() => reject(new YamlParseError(`YAML worker exited with code ${code}`))));
  });
}

const CURL = /^\s*(\$\s+)?curl(\.exe)?\s/i;

/** Text that `parseStructured` would hand to the YAML parser (not JSON, not cURL). */
export function isYamlText(text: string): boolean {
  return !CURL.test(text) && !/^[[{]/.test(text.trim());
}
