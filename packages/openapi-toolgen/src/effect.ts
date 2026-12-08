import { effectSeverity, isToolEffect, type EffectSource, type ToolEffect } from '@mcp-gateway/core';

/**
 * Verb stems that reveal a high-risk operation (ADR-031), in English, Portuguese and Spanish,
 * without accents. A stem matches a word that equals it, its plural (`+s`), or, for stems of 6+
 * letters, any word that starts with it (`pagamento` → `pagamentos`, `cancel` → `cancelamento`).
 * Nouns that also name ordinary resources (`email`, `sms`, `folha`) are left out on purpose:
 * `PUT /users/{id}/email` updates an address, it does not send anything.
 */
const STEMS: Record<Exclude<ToolEffect, 'read' | 'write'>, string[]> = {
  financial: [
    'pay', 'payment', 'payout', 'payroll', 'transfer', 'refund', 'charge', 'withdraw', 'withdrawal',
    'pagar', 'pago', 'pagamento', 'transferir', 'estorn', 'reembols', 'cobrar', 'cobranca', 'nomina',
  ],
  external: [
    'send', 'notify', 'publish', 'dispatch', 'broadcast',
    'enviar', 'envio', 'notifica', 'publica', 'dispar',
  ],
  destructive: [
    'delete', 'remove', 'purge', 'destroy', 'wipe', 'revoke', 'terminat', 'cancel',
    'excluir', 'exclusao', 'apagar', 'eliminar', 'borrar', 'desligar', 'desligament', 'demitir', 'demissa',
    'despedir', 'revogar', 'revogaca', 'cancelar',
  ],
};

const ORDER = ['financial', 'destructive', 'external'] as const;

function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function stemMatches(word: string, stem: string): boolean {
  return word === stem || word === `${stem}s` || (stem.length >= 6 && word.startsWith(stem));
}

/** High-risk effect suggested by the words of the operation, or `undefined`. The most severe wins. */
export function effectFromWords(text: string): ToolEffect | undefined {
  const ws = words(text);
  const found = ORDER.filter((effect) => ws.some((w) => STEMS[effect].some((s) => stemMatches(w, s))));
  if (!found.length) return undefined;
  return found.reduce((a, b) => (effectSeverity(b) > effectSeverity(a) ? b : a));
}

export interface EffectInput {
  method: string;
  path: string;
  operationId?: string | undefined;
  /** Operation extensions; `x-mcp-effect` declares the effect explicitly. */
  extensions?: Record<string, unknown>;
}

export interface EffectResult {
  effect: ToolEffect;
  source: EffectSource;
}

/**
 * Effect of an HTTP operation (ADR-031): `x-mcp-effect`, then read-only methods, then verbs in
 * the operationId and in the literal path segments, then `DELETE`, then `write`.
 */
export function effectFor(op: EffectInput): EffectResult {
  const declared = op.extensions?.['x-mcp-effect'];
  if (isToolEffect(declared)) return { effect: declared, source: 'spec' };
  const method = op.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return { effect: 'read', source: 'method' };
  const literalPath = op.path.replace(/\{[^}]*\}/g, ' ');
  const byWords = effectFromWords(`${op.operationId ?? ''} ${literalPath}`);
  if (method === 'DELETE') {
    return byWords === 'financial' ? { effect: 'financial', source: 'heuristic' } : { effect: 'destructive', source: 'method' };
  }
  if (byWords) return { effect: byWords, source: 'heuristic' };
  return { effect: 'write', source: 'method' };
}
