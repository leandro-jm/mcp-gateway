import { compileExpr, stepExpressions, type CompositeDefinition, type Issue } from '@mcp-gateway/composition';
import { msg } from '@mcp-gateway/i18n/server';

/**
 * Native JSONata functions a generated composite may not call (ADR-015): `$eval` evaluates
 * dynamic code and `$pad` allocates unbounded memory in a single call (ADR-013).
 */
export const FORBIDDEN_FUNCTIONS = ['$eval', '$pad'] as const;

const FORBIDDEN_NAMES = new Set<string>(FORBIDDEN_FUNCTIONS.map((f) => f.slice(1)));

/** Fallback for an expression that does not parse (`validateComposite` already reports the syntax error). */
const FORBIDDEN_TEXT = /\$(eval|pad)\b/g;

/**
 * Forbidden functions referenced anywhere in the expression. A function is a value in JSONata,
 * so any variable reference counts, not only a direct call: `$map([$eval], …)`, `$e := $eval`.
 */
function forbiddenIn(expr: string): string[] {
  let ast: unknown;
  try {
    ast = compileExpr(expr).ast();
  } catch {
    return [...expr.matchAll(FORBIDDEN_TEXT)].map((m) => `$${m[1]}`);
  }
  const found: string[] = [];
  const seen = new WeakSet<object>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    const n = node as { type?: unknown; value?: unknown };
    if (n.type === 'variable' && typeof n.value === 'string' && FORBIDDEN_NAMES.has(n.value)) found.push(`$${n.value}`);
    for (const child of Object.values(node)) walk(child);
  };
  walk(ast);
  return found;
}

export interface LintContext {
  /** Names of the tools that already exist in the tenant. */
  existingNames: ReadonlySet<string>;
  /** Tools sent to the model; a generated step may only use these. */
  candidates: ReadonlySet<string>;
}

/** Extra checks for model-written composites, on top of `validateComposite`. */
export function lintGenerated(def: CompositeDefinition, ctx: LintContext): Issue[] {
  const issues: Issue[] = [];
  if (ctx.existingNames.has(def.name)) issues.push({ path: 'name', message: msg('composer.nameTaken', { name: def.name }) });

  const forbidden = (path: string, exprs: string[]) => {
    const found = new Set(exprs.flatMap(forbiddenIn));
    for (const fn of found) issues.push({ path, message: msg('composer.forbiddenFunction', { fn }) });
  };

  def.steps.forEach((step, i) => {
    const p = `steps[${i}](${step.id})`;
    if (!ctx.candidates.has(step.tool)) issues.push({ path: p, message: msg('composer.toolNotCandidate', { tool: step.tool }) });
    forbidden(p, stepExpressions(step));
  });
  if (def.output) forbidden('output', [def.output]);
  return issues;
}
