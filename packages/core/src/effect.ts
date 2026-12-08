/**
 * Server-side effect of a tool (ADR-031). Unlike MCP annotations, which are hints for the
 * model, the effect drives policy: the annotations a client sees are derived from it.
 */
import type { ToolAnnotations } from './tools';

export const TOOL_EFFECTS = ['read', 'write', 'external', 'destructive', 'financial'] as const;
export type ToolEffect = (typeof TOOL_EFFECTS)[number];

/** Where a generated effect came from. `override` is never stored: it is `overrides.effect`. */
export const EFFECT_SOURCES = ['method', 'heuristic', 'spec', 'manual', 'composite'] as const;
export type EffectSource = (typeof EFFECT_SOURCES)[number];

const SEVERITY: Record<ToolEffect, number> = { read: 0, write: 1, external: 2, destructive: 3, financial: 4 };

export function effectSeverity(effect: ToolEffect): number {
  return SEVERITY[effect];
}

export function isToolEffect(value: unknown): value is ToolEffect {
  return typeof value === 'string' && (TOOL_EFFECTS as readonly string[]).includes(value);
}

/** Effects that need an explicit allow and may need human approval. */
export function isHighRisk(effect: ToolEffect): boolean {
  return SEVERITY[effect] >= SEVERITY.external;
}

/** The most severe effect; `read` for an empty list. */
export function maxEffect(effects: Iterable<ToolEffect>): ToolEffect {
  let out: ToolEffect = 'read';
  for (const e of effects) if (SEVERITY[e] > SEVERITY[out]) out = e;
  return out;
}

/** Effect implied by legacy annotations (backfill, manual tools that still send annotations). */
export function effectFromAnnotations(a: ToolAnnotations): ToolEffect {
  if (a.readOnlyHint === true) return 'read';
  if (a.destructiveHint === true) return 'destructive';
  return 'write';
}

/**
 * Annotations published for an effect. `idempotentHint` and an explicit `openWorldHint` come
 * from `base` (they depend on the HTTP method or on the author, not on the effect).
 */
export function annotationsFromEffect(effect: ToolEffect, base: ToolAnnotations = {}): ToolAnnotations {
  if (effect === 'read') return { readOnlyHint: true, ...(base.idempotentHint === true ? { idempotentHint: true } : {}) };
  const out: ToolAnnotations = { readOnlyHint: false };
  if (effect === 'destructive' || effect === 'financial') out.destructiveHint = true;
  if (base.idempotentHint === true) out.idempotentHint = true;
  if (effect === 'external' || effect === 'financial' || base.openWorldHint === true) out.openWorldHint = true;
  return out;
}

/** The effect in force: the owner's override, when valid, wins over the generated one. */
export function effectiveEffect(effect: ToolEffect, overrides: unknown): ToolEffect {
  const o = overrides && typeof overrides === 'object' ? (overrides as { effect?: unknown }).effect : undefined;
  return isToolEffect(o) ? o : effect;
}
