import { describe, expect, it } from 'vitest';
import { applicableRules, findValueMatches, matchesSelector, redact, redactText, relaxOutputSchema, TOKEN_RE, type PiiRule } from '../src';

const key = Buffer.alloc(32, 9);
const colab = {
  id: 'col-1',
  nome: 'Ana Souza',
  cpf: '529.982.247-25',
  email: 'ana@empresa.com',
  telefone: '(11) 98765-4321',
  salario: 5380.38,
  data_nascimento: '1990-01-01',
  endereco: { logradouro: 'Rua X, 1', cidade: 'SP', cep: '01310-100' },
  observacao: 'documento 529.982.247-25, contato ana@empresa.com',
  saude: { cid: 'F32', atestado: 'texto' },
};

describe('redaction with the default policy', () => {
  it('mask for documents and contact, drop for health and salary, in nested objects and arrays', () => {
    const r = redact({ items: [colab, { ...colab, id: 'col-2' }], total: 2 }, { direction: 'response', rules: [], key });
    const [a] = r.value.items;
    expect(a).toEqual({
      id: 'col-1',
      nome: 'Ana Souza',
      cpf: '***.982.247-**',
      email: 'a***@e***.com',
      telefone: '(**) *****-4321',
      data_nascimento: '***',
      endereco: '***',
      observacao: 'documento ***.982.247-**, contato a***@e***.com',
      saude: {},
    });
    expect(r.value.total).toBe(2);
    expect(r.count).toBe(2 * 10);
    expect(r.byDetector).toMatchObject({ cpf: 4, email: 4, salario: 2, cid: 2, atestado: 2 });
    expect(JSON.stringify(r.value)).not.toMatch(/529\.982\.247-25|ana@empresa|5380/);
    // original untouched
    expect(colab.cpf).toBe('529.982.247-25');
  });

  it('LGPD sensitive data and health conditions are dropped; glued and numbered names are covered', () => {
    const r = redact(
      { id: 1, raca: 'parda', religiao: { nome: 'x' }, doenca: 'diabetes', SALARIOBASE: 15000, CPFTitular: '529.982.247-25', email1: 'nao-parece-email', passaporte: 'FX123456' },
      { direction: 'response', rules: [], key },
    );
    expect(r.value).toEqual({ id: 1, CPFTitular: '***.982.247-**', email1: 'n***@***', passaporte: '***' });
  });

  it('a card number stored as a JSON number is detected; timestamps and plain ids are not', () => {
    const r = redact({ card: 4111111111111111, amex: 378282246310005, ts: 1733097600000, tsMicro: 1733097600000000, pedido: 4111111111111112 }, { direction: 'response', rules: [], key });
    expect(r.value).toEqual({ card: '**** **** **** 1111', amex: '**** **** **** 0005', ts: 1733097600000, tsMicro: 1733097600000000, pedido: 4111111111111112 });
  });

  it('a CPF stored as a number is also detected', () => {
    const r = redact({ documento: 52998224725, outro: 12345678901 }, { direction: 'response', rules: [], key });
    expect(r.value).toEqual({ documento: '***.982.247-**', outro: 12345678901 });
  });
});

describe('PII in object keys', () => {
  const indexed = {
    porDocumento: { '52998224725': { nome: 'Ana', salario: 5000 }, '111.444.777-35': { nome: 'Bia' } },
    porContato: { 'ana.silva@empresa.com.br': 1, 'bia@empresa.com.br': 2, '(11) 98765-4321': 3 },
    // a PII name covers the values inside it; the keys are redacted as well
    byCpf: { '52998224725': 'x' },
  };

  it('keys that are PII values are redacted like values', () => {
    const r = redact(indexed, { direction: 'response', rules: [], key });
    expect(findValueMatches(JSON.stringify(r.value))).toEqual([]);
    expect(JSON.stringify(r.value)).not.toMatch(/52998224725|111\.444\.777-35|ana\.silva|bia@|98765/);
    expect(r.value.porDocumento).toEqual({ '***.982.247-**': { nome: 'Ana' }, '***.444.777-**': { nome: 'Bia' } });
    expect(Object.keys(r.value.porContato)).toEqual(['a***@e***.br', 'b***@e***.br', '(**) *****-4321']);
    expect(Object.keys(r.value.byCpf)).toEqual(['***.982.247-**']);
    expect(r.byDetector).toMatchObject({ cpf: 4, email: 2, telefone: 1 });
  });

  it('masked keys that collide keep every entry, deterministically', () => {
    const v = { '52998224725': 'a', '529.982.247-25': 'b' };
    const a = redact(v, { direction: 'response', rules: [], key }).value as Record<string, string>;
    expect(Object.values(a)).toEqual(['a', 'b']);
    expect(Object.keys(a)).toEqual(['***.982.247-**', '***.982.247-**#2']);
    expect(redact(v, { direction: 'response', rules: [], key }).value).toEqual(a);
  });

  it('a dropped key keeps its entry under a placeholder; tokenized keys go to the vault', () => {
    const drop: PiiRule = { scope: 'global', detector: 'email', strategy: 'drop', direction: 'both' };
    expect(redact({ 'a@b.com': 1, 'c@d.com': 2 }, { direction: 'response', rules: [drop], key }).value).toEqual({ '[removed]': 1, '[removed]#2': 2 });
    const tok: PiiRule = { scope: 'global', detector: 'cpf', strategy: 'tokenize', direction: 'both' };
    const r = redact({ indice: { '52998224725': 1 } }, { direction: 'response', rules: [tok], key });
    expect(Object.keys(r.value.indice)[0]).toMatch(TOKEN_RE);
    expect(r.tokens).toEqual([{ token: Object.keys(r.value.indice)[0], detector: 'cpf', value: '52998224725' }]);
  });
});

describe('JSON carried as a string', () => {
  const opts = { direction: 'response' as const, rules: [], key };

  it('a JSON body served as text gets the field-name rules', () => {
    const body = JSON.stringify({ nome: 'Ana', salario: 15000, diagnostico: 'F32', cpf: '529.982.247-25' });
    const out = redactText(body, opts).value;
    expect(JSON.parse(out)).toEqual({ nome: 'Ana', cpf: '***.982.247-**' });
    expect(redact([body], opts).value).toEqual([out]);
  });

  it('a JSON document nested in a string field is redacted and re-serialized', () => {
    const r = redact({ extra: JSON.stringify({ salario: 15000, lista: [{ email1: 'x' }] }), ok: '{"a": 1}' }, opts);
    expect(r.value).toEqual({ extra: JSON.stringify({ lista: [{ email1: 'x***@***' }] }), ok: '{"a": 1}' });
    // a string-encoded document inside another one
    const twice = redact({ extra: JSON.stringify({ inner: JSON.stringify({ salario: 1 }) }) }, opts).value;
    expect(twice).toEqual({ extra: JSON.stringify({ inner: '{}' }) });
  });

  it('what is not JSON or is too deep falls back to value detectors without throwing', () => {
    expect(redactText('{nao e json 529.982.247-25}', opts).value).toBe('{nao e json ***.982.247-**}');
    const deep = `${'['.repeat(200_000)}${']'.repeat(200_000)}`;
    expect(redactText(deep, opts).value).toBe(deep);
    let nested = JSON.stringify({ salario: 1, cpf: '529.982.247-25' });
    for (let i = 0; i < 10; i++) nested = JSON.stringify({ n: nested });
    expect(redactText(nested, opts).value).not.toMatch(/529\.982\.247-25/);
  });
});

describe('strategies', () => {
  const rule = (detector: string, strategy: PiiRule['strategy'], extra: Partial<PiiRule> = {}): PiiRule => ({
    scope: 'global',
    detector,
    strategy,
    direction: 'both',
    ...extra,
  });

  it('mask keeps the shape of a CUIT, like the other documents', () => {
    const r = redact({ cuit: '20-12345678-6' }, { direction: 'response', rules: [rule('cuit', 'mask')], key }).value;
    expect(r.cuit).toBe('**-****5678-*');
  });

  it('an unformatted CUIT under a cuit or cuil field is redacted', () => {
    const r = redact({ cuit: 20123456786, cuil: '20123456786' }, { direction: 'response', rules: [], key }).value;
    expect(r).toEqual({ cuit: '**-****5678-*', cuil: '**-****5678-*' });
  });

  it('hash is deterministic (allows correlation) and does not reveal the value', () => {
    const opts = { direction: 'response' as const, rules: [rule('cpf', 'hash')], key };
    const a = redact([{ cpf: '529.982.247-25' }, { cpf: '529.982.247-25' }], opts).value;
    expect(a[0]!.cpf).toMatch(/^pii_h_[a-f0-9]{16}$/);
    expect(a[0]!.cpf).toBe(a[1]!.cpf);
    const other = redact({ cpf: '529.982.247-25' }, { ...opts, key: Buffer.alloc(32, 1) }).value;
    expect(other.cpf).not.toBe(a[0]!.cpf);
  });

  it('a sensitive name covers values nested under it; CPF numbers that lost leading zeros', () => {
    const r = redact(
      { rg: ['12.345.678-9'], cnh: { numero: '01234567890', valida: true }, nascimentos: { data_nascimento: ['1990-01-01'] }, n: 52998224725, curto: 100000037 },
      { direction: 'response', rules: [], key },
    );
    expect(r.value).toEqual({ rg: ['***'], cnh: { numero: '***', valida: true }, nascimentos: { data_nascimento: ['***'] }, n: expect.stringMatching(/^\*\*\*/), curto: expect.stringMatching(/^\*\*\*/) });
  });

  it('drop removes the field; in an array it becomes null; in text it becomes [removed]', () => {
    const r = redact(
      { email: 'a@b.com', lista: ['a@b.com', 'x'], texto: 'send to a@b.com' },
      { direction: 'response', rules: [rule('email', 'drop')], key },
    );
    expect(r.value).toEqual({ lista: [null, 'x'], texto: 'send to [removed]' });
    const pt = redact({ texto: 'mande para a@b.com' }, { direction: 'response', rules: [rule('email', 'drop')], key, locale: 'pt-BR' });
    expect(pt.value).toEqual({ texto: 'mande para [removido]' });
    expect(redactText('a@b.com', { direction: 'response', rules: [rule('email', 'drop')], key, locale: 'es' }).value).toBe('[eliminado]');
  });

  it('tokenize produces stable tokens and returns the values for the vault', () => {
    const r = redact({ items: [{ cpf: '529.982.247-25' }, { cpf: '529.982.247-25' }] }, { direction: 'response', rules: [rule('cpf', 'tokenize')], key });
    const t = r.value.items[0]!.cpf;
    expect(t).toMatch(TOKEN_RE);
    expect(r.value.items[1]!.cpf).toBe(t);
    expect(r.tokens).toEqual([{ token: t, detector: 'cpf', value: '529.982.247-25' }]);
  });

  it('precedence: tool > source > global; a field selector restricts the rule', () => {
    const rules: PiiRule[] = [
      rule('cpf', 'drop'),
      rule('cpf', 'hash', { scope: 'source', scopeRef: 's1' }),
      rule('cpf', 'tokenize', { scope: 'tool', scopeRef: 't1', fieldSelector: '$.titular.cpf' }),
      rule('cpf', 'mask', { scope: 'tool', scopeRef: 'outra' }),
    ];
    const v = { titular: { cpf: '529.982.247-25' }, dependente: { cpf: '529.982.247-25' } };
    const r = redact(v, { direction: 'response', rules, key, toolId: 't1', sourceId: 's1' }).value;
    expect(r.titular.cpf).toMatch(TOKEN_RE);
    expect(r.dependente.cpf).toMatch(/^pii_h_/);
    const g = redact(v, { direction: 'response', rules, key, toolId: 'x', sourceId: 'y' }).value;
    expect(g).toEqual({ titular: {}, dependente: {} });
    expect(applicableRules(rules, { direction: 'response', toolId: 't1', sourceId: 's1' }).map((x) => x.strategy)).toEqual(['tokenize', 'hash', 'drop']);
  });

  it('custom field rule by selector and direction', () => {
    const rules: PiiRule[] = [
      { scope: 'global', detector: 'field', fieldSelector: '$.items[*].matricula', strategy: 'hash', direction: 'response' },
    ];
    const v = { items: [{ matricula: '10000' }], matricula: '1' };
    expect(redact(v, { direction: 'response', rules, key }).value).toEqual({ items: [{ matricula: expect.stringMatching(/^pii_h_/) }], matricula: '1' });
    expect(redact(v, { direction: 'request', rules, key }).value).toEqual(v);
  });

  it('free text', () => {
    expect(redactText('CPF 529.982.247-25 invalid', { direction: 'response', rules: [], key }).value).toBe('CPF ***.982.247-** invalid');
  });
});

describe('selectors', () => {
  it.each([
    ['cpf', ['items', 0, 'cpf'], true],
    ['$.items[*].cpf', ['items', 3, 'cpf'], true],
    ['$.items[*].cpf', ['cpf'], false],
    ['$..cpf', ['a', 'b', 0, 'cpf'], true],
    ['$.a.*', ['a', 'x'], true],
    ['$.a', ['a', 'x'], false],
  ] as const)('%s on %j → %s', (sel, path, ok) => expect(matchesSelector(sel, [...path])).toBe(ok));
});

describe('relaxOutputSchema', () => {
  it('removes required and widens PII fields to string|null', () => {
    const s = relaxOutputSchema({
      type: 'object',
      required: ['items'],
      properties: {
        items: { type: 'array', items: { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string' }, salario: { type: 'number' }, endereco: { type: 'object', properties: { cep: { type: 'string' } } } } } },
      },
    });
    expect(s.required).toBeUndefined();
    const item = (s.properties as any).items.items;
    expect(item.required).toBeUndefined();
    expect(item.additionalProperties).toBeUndefined();
    expect(item.properties.salario.type).toEqual(['number', 'string', 'null']);
    expect(item.properties.endereco).toMatchObject({ type: ['object', 'string', 'null'], additionalProperties: true });
  });
});
