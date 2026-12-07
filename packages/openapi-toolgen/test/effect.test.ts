import { describe, expect, it } from 'vitest';
import { buildManualTool, diffTools, effectFor, effectFromWords, type DiffableTool } from '../src';

describe('tool effect (ADR-031)', () => {
  it.each([
    ['GET', '/pagamentos', undefined, 'read', 'method'],
    ['POST', '/pagamentos', undefined, 'financial', 'heuristic'],
    ['POST', '/payments/{id}/refund', 'refundPayment', 'financial', 'heuristic'],
    ['POST', '/folha/{competencia}/fechar', 'closePayroll', 'financial', 'heuristic'],
    ['POST', '/transferencias', undefined, 'financial', 'heuristic'],
    ['POST', '/notificacoes', undefined, 'external', 'heuristic'],
    ['POST', '/colaboradores/{id}/mensagens', 'sendMessage', 'external', 'heuristic'],
    ['POST', '/colaboradores/{id}/desligamento', undefined, 'destructive', 'heuristic'],
    ['POST', '/ferias/{id}/cancelar', undefined, 'destructive', 'heuristic'],
    ['DELETE', '/marcacoes/{id}', 'deleteMarcacao', 'destructive', 'method'],
    ['DELETE', '/pagamentos/{id}', undefined, 'financial', 'heuristic'],
    ['POST', '/colaboradores', 'createColaborador', 'write', 'method'],
    ['PUT', '/users/{id}/email', 'updateEmail', 'write', 'method'],
    ['PATCH', '/configuracoes/sms', undefined, 'write', 'method'],
    ['POST', '/payloads', 'updatePayload', 'write', 'method'],
  ] as const)('%s %s (%s) → %s', (method, path, operationId, effect, source) => {
    expect(effectFor({ method, path, operationId })).toEqual({ effect, source });
  });

  it('ignores path parameter names', () => {
    expect(effectFor({ method: 'POST', path: '/contas/{payment_id}/saldo' })).toEqual({ effect: 'write', source: 'method' });
  });

  it('x-mcp-effect wins over method and words', () => {
    expect(effectFor({ method: 'POST', path: '/pagamentos/simular', extensions: { 'x-mcp-effect': 'read' } })).toEqual({ effect: 'read', source: 'spec' });
    expect(effectFor({ method: 'GET', path: '/x', extensions: { 'x-mcp-effect': 'external' } })).toEqual({ effect: 'external', source: 'spec' });
    expect(effectFor({ method: 'POST', path: '/x', extensions: { 'x-mcp-effect': 'bogus' } })).toEqual({ effect: 'write', source: 'method' });
  });

  it('the most severe category wins and accents are ignored', () => {
    expect(effectFromWords('enviarPagamento')).toBe('financial');
    expect(effectFromWords('cancelar notificação')).toBe('destructive');
    expect(effectFromWords('exclusão')).toBe('destructive');
    expect(effectFromWords('listar colaboradores')).toBeUndefined();
  });

  it('manual tools: heuristic by default, explicit effect wins, legacy annotations convert', () => {
    expect(buildManualTool({ method: 'POST', path: '/pagamentos' })).toMatchObject({
      effect: 'financial',
      effectSource: 'heuristic',
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    });
    expect(buildManualTool({ method: 'POST', path: '/x', effect: 'external' })).toMatchObject({ effect: 'external', effectSource: 'manual' });
    expect(buildManualTool({ method: 'POST', path: '/x', annotations: { destructiveHint: true } })).toMatchObject({
      effect: 'destructive',
      annotations: { readOnlyHint: false, destructiveHint: true },
    });
    expect(buildManualTool({ method: 'PUT', path: '/x' }).annotations).toEqual({ readOnlyHint: false, idempotentHint: true });
  });

  describe('drift', () => {
    const tool = (effect: DiffableTool['effect']): DiffableTool => ({
      name: 't',
      description: 'd',
      annotations: {},
      effect,
      inputSchema: { type: 'object', properties: {} },
      outputSchema: null,
    });

    it('a riskier effect is breaking; a safer one is not', () => {
      expect(diffTools(tool('write'), tool('financial'))).toEqual({
        breaking: true,
        changes: [{ kind: 'effect_changed', path: 'effect', breaking: true, from: 'write', to: 'financial' }],
      });
      expect(diffTools(tool('destructive'), tool('write')).breaking).toBe(false);
    });

    it('rows without an effect are not compared', () => {
      expect(diffTools(tool(undefined), tool('financial')).changes).toEqual([]);
    });
  });
});
