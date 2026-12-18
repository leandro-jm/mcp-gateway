import { fakeCpf, fakePis, prng } from '@mcp-gateway/testkit';
import { describe, expect, it } from 'vitest';
import {
  detectFieldName,
  findValueMatches,
  isValidCnpj,
  isValidCpf,
  isValidCuit,
  isValidDniNie,
  isValidIban,
  isValidPhoneBr,
  isValidPis,
  luhn,
  withSynonyms,
} from '../src';

const ids = (text: string) => findValueMatches(text).map((m) => [m.detector.id, m.text]);

describe('value detectors', () => {
  it('a valid CPF (formatted or not) is detected; an invalid one is not', () => {
    const rand = prng(1);
    for (let i = 0; i < 50; i++) expect(isValidCpf(fakeCpf(rand))).toBe(true);
    expect(ids('CPF 529.982.247-25 do titular')).toEqual([['cpf', '529.982.247-25']]);
    expect(ids('cpf=52998224725;')).toEqual([['cpf', '52998224725']]);
    // 11 digits without a valid check digit: not a CPF by value (nor PIS)
    expect(isValidCpf('12345678901')).toBe(false);
    expect(ids('pedido 12345678901 aprovado')).toEqual([]);
    expect(isValidCpf('111.111.111-11')).toBe(false);
  });

  it('CNPJ, PIS, card (Luhn) and IBAN with validation', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11.222.333/0001-82')).toBe(false);
    expect(ids('Empresa 11.222.333/0001-81')).toEqual([['cnpj', '11.222.333/0001-81']]);
    const rand = prng(2);
    for (let i = 0; i < 20; i++) expect(isValidPis(fakePis(rand))).toBe(true);
    expect(ids('PIS 120.54321.12-0')).toEqual(isValidPis('120.54321.12-0') ? [['pis', '120.54321.12-0']] : []);
    expect(luhn('4111 1111 1111 1111')).toBe(true);
    expect(luhn('4111 1111 1111 1112')).toBe(false);
    expect(ids('cartão 4111-1111-1111-1111 ok')).toEqual([['cartao', '4111-1111-1111-1111']]);
    expect(isValidIban('DE89 3704 0044 0532 0130 00')).toBe(true);
    expect(isValidIban('DE89 3704 0044 0532 0130 01')).toBe(false);
  });

  it('CUIT/CUIL: formatted only, valid prefix and check digit', () => {
    for (const ok of ['20-12345678-6', '27-23456789-1', '30-50001091-2', '33-69345023-9']) {
      expect(isValidCuit(ok)).toBe(true);
      expect(ids(`CUIT ${ok} del titular`)).toEqual([['cuit', ok]]);
    }
    // a computed check digit of 11 maps to 0
    expect(ids('CUIL 20-10000013-0')).toEqual([['cuit', '20-10000013-0']]);
    // wrong check digit, a computed 10 (never valid) and a prefix that is not accepted
    expect(isValidCuit('20-12345678-5')).toBe(false);
    expect(isValidCuit('20-10000005-9')).toBe(false);
    expect(isValidCuit('21-12345678-6')).toBe(false);
    expect(ids('CUIT 20-12345678-5')).toEqual([]);
    // unformatted 11 digits are not taken as CUIT, and CPF and PIS keep their own detectors
    expect(ids('cuit=20123456786;')).toEqual([]);
    expect(ids('CPF 529.982.247-25 ok')).toEqual([['cpf', '529.982.247-25']]);
    expect(ids('a 20-12345678-60 b')).toEqual([]);
  });

  it('e-mail, BR phone and CEP', () => {
    expect(ids('fale com ana.silva@empresa.com.br hoje')).toEqual([['email', 'ana.silva@empresa.com.br']]);
    expect(isValidPhoneBr('(11) 98765-4321')).toBe(true);
    expect(isValidPhoneBr('+55 11 3456-7890')).toBe(true);
    expect(isValidPhoneBr('(00) 98765-4321')).toBe(false); // nonexistent area code
    expect(ids('ligar (21) 99876-5432')).toEqual([['telefone', '(21) 99876-5432']]);
    expect(ids('CEP 01310-100')).toEqual([['cep', '01310-100']]);
  });

  it('phones with a split mobile 9 and CPFs with spaces, dashes or dots', () => {
    expect(ids('ligar (11) 9 8765-4321')).toEqual([['telefone', '(11) 9 8765-4321']]);
    expect(ids('ligar 11 9 8765 4321')).toEqual([['telefone', '11 9 8765 4321']]);
    expect(ids('CPF 529 982 247 25 ok')).toEqual([['cpf', '529 982 247 25']]);
    expect(ids('CPF 529-982-247-25 ok')).toEqual([['cpf', '529-982-247-25']]);
    expect(ids('CPF 529.982.247.25 ok')).toEqual([['cpf', '529.982.247.25']]);
    // still validated: wrong check digits, mixed separators, IPv4 addresses, longer digit runs
    expect(ids('lista 123 456 789 01')).toEqual([]);
    expect(ids('x 529.982 247-25')).toEqual([]);
    expect(ids('host 192.168.100.41 up')).toEqual([]);
    expect(ids('seq 100 529 982 247 25')).toEqual([]);
    expect(ids('seq 529 982 247 25 100')).toEqual([]);
  });

  it('separated-digit detectors stay linear on long runs (ReDoS)', () => {
    for (const evil of ['123 '.repeat(250_000), '123.'.repeat(250_000), '1-'.repeat(500_000), '(11) 9 '.repeat(150_000)]) {
      const t0 = performance.now();
      findValueMatches(evil);
      expect(performance.now() - t0).toBeLessThan(1500);
    }
  });

  it('e-mail detection stays linear on long runs (ReDoS)', () => {
    expect(ids('a: x@y.com, b: z@w.org.')).toEqual([
      ['email', 'x@y.com'],
      ['email', 'z@w.org'],
    ]);
    for (const evil of ['a'.repeat(1_000_000), 'a.'.repeat(500_000), 'a@'.repeat(500_000), `x@${'a'.repeat(1_000_000)}`]) {
      const t0 = performance.now();
      findValueMatches(evil);
      expect(performance.now() - t0).toBeLessThan(500);
    }
  });

  it('does not mistake hex ids, UUIDs and trace ids for PII (digits glued to letters)', async () => {
    const { randomBytes, randomUUID } = await import('node:crypto');
    let hits = 0;
    for (let i = 0; i < 20000; i++) hits += findValueMatches(i % 2 ? randomUUID() : randomBytes(16).toString('hex')).length;
    expect(hits).toBe(0);
    expect(ids('id 0b36943d-8ddb-476f-9f8e-b02120969137 ok')).toEqual([]);
    expect(ids('trace dd3e250477c7b10f5426b58877420545')).toEqual([]);
    // real PII is still detected next to letters separated by space/punctuation
    expect(ids('cpf:529.982.247-25;')).toEqual([['cpf', '529.982.247-25']]);
  });

  it('does not mistake dates, ids and common values for PII', () => {
    expect(ids('2026-10-01T08:00:00-03:00')).toEqual([]);
    expect(ids('col-00001 matrícula 10000 R$ 5380,38')).toEqual([]);
    expect(ids('versão 1.2.3 build 20261001')).toEqual([]);
  });
});

describe('field-name detectors', () => {
  it.each([
    ['salario', 'salario'],
    ['salarioBase', 'salario'],
    ['remuneracao_total', 'salario'],
    ['data_nascimento', 'data_nascimento'],
    ['dataNascimento', 'data_nascimento'],
    ['RG', 'rg'],
    ['cnh_numero', 'cnh'],
    ['CID', 'cid'],
    ['atestado_medico', 'atestado'],
    ['endereço', 'endereco'],
    ['conta_bancaria', 'conta'],
    ['agencia', 'agencia'],
    ['cpf_titular', 'cpf'],
  ])('%s → %s', (field, det) => expect(detectFieldName(field)?.id).toBe(det));

  it.each([
    // acronym runs glued to a capitalized word
    ['CPFNumber', 'cpf'],
    ['CPFTitular', 'cpf'],
    ['RGNumero', 'rg'],
    // letter/digit boundaries
    ['cpf1', 'cpf'],
    ['email1', 'email'],
    ['telefone2', 'telefone'],
    ['salario13', 'salario'],
    ['endereco2', 'endereco'],
    ['cid10', 'cid'],
    // all-caps words glued together: known long tokens as a prefix
    ['SALARIOBASE', 'salario'],
    ['ENDERECOCOMPLETO', 'endereco'],
    ['telefonecelular', 'telefone'],
    // birth date
    ['dataNasc', 'data_nascimento'],
    ['dateOfBirth', 'data_nascimento'],
    ['birthday', 'data_nascimento'],
    // LGPD sensitive personal data
    ['raca', 'dado_sensivel'],
    ['etnia', 'dado_sensivel'],
    ['religiao', 'dado_sensivel'],
    ['orientacaoSexual', 'dado_sensivel'],
    ['deficiencia', 'condicao_saude'],
    ['doenca', 'condicao_saude'],
    ['medicalCondition', 'condicao_saude'],
    ['diagnosis', 'cid'],
    // documents
    ['passport', 'passaporte'],
    ['passaporte', 'passaporte'],
    ['tituloEleitor', 'titulo_eleitor'],
    ['ctps', 'ctps'],
    ['ssn', 'ssn'],
    // Pix
    ['pix', 'pix'],
    ['chavePix', 'pix'],
  ])('%s → %s (normalization gaps and synonyms)', (field, det) => expect(detectFieldName(field)?.id).toBe(det));

  it.each(['contato', 'nome', 'cargo', 'matricula', 'escala_id', 'cidade', 'cidadania', 'decidir', 'contagem', 'contabil', 'phonetic', 'mailing', 'pixel', 'racao', 'v2', 'id1'])(
    '%s is not PII by name',
    (f) => expect(detectFieldName(f)).toBeUndefined(),
  );

  it('configurable synonyms', () => {
    const dets = withSynonyms({ salario: ['valorBruto'], matricula: ['matricula'] });
    expect(detectFieldName('valor_bruto', dets)?.id).toBe('salario');
    expect(detectFieldName('matricula', dets)?.id).toBe('matricula');
  });
});

describe('Spanish DNI and NIE', () => {
  it('detects a valid DNI and NIE, with or without a hyphen, in either case', () => {
    expect(ids('DNI 12345678Z del titular')).toEqual([['dni', '12345678Z']]);
    expect(ids('dni=12345678-Z;')).toEqual([['dni', '12345678-Z']]);
    expect(ids('NIE x1234567l')).toEqual([['dni', 'x1234567l']]);
    expect(ids('NIE X-1234567-L')).toEqual([['dni', 'X-1234567-L']]);
    expect(isValidDniNie('12345678Z')).toBe(true);
    expect(isValidDniNie('x1234567l')).toBe(true);
    expect(isValidDniNie('X-1234567-L')).toBe(true);
  });

  it('refuses a wrong control letter and a wrong length', () => {
    expect(isValidDniNie('12345678A')).toBe(false);
    expect(isValidDniNie('X1234567A')).toBe(false);
    expect(isValidDniNie('1234567Z')).toBe(false);
    expect(isValidDniNie('X12345678L')).toBe(false);
    expect(ids('DNI 12345678A')).toEqual([]);
  });

  it('does not glue itself to a longer token, nor take a hex id or a UUID for a document', () => {
    expect(ids('ref AB12345678Z')).toEqual([]);
    expect(ids('pedido 123456789Z')).toEqual([]);
    expect(ids('id 0x12345678Z')).toEqual([]);
    expect(ids('trace 550e8400-e29b-41d4-a716-446655440000')).toEqual([]);
    expect(ids('data 2026-03-01')).toEqual([]);
  });
});
