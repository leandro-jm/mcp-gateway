import { describe, expect, it } from 'vitest';
import { globMatch, globSpecificity } from './glob';

describe('glob', () => {
  it('matches * and ? and escapes the rest', () => {
    expect(globMatch('rh_colaboradores_*', 'rh_colaboradores_list')).toBe(true);
    expect(globMatch('rh_colaboradores_*', 'rh_escalas_list')).toBe(false);
    expect(globMatch('*', 'anything')).toBe(true);
    expect(globMatch('rh_?_get', 'rh_x_get')).toBe(true);
    expect(globMatch('a.b', 'aXb')).toBe(false);
  });
  it('keeps the regex semantics: anchored, case-sensitive, literal metacharacters, no line terminators', () => {
    expect(globMatch('rh_*', 'xrh_a')).toBe(false);
    expect(globMatch('*_get', 'a_get_x')).toBe(false);
    expect(globMatch('RH_*', 'rh_a')).toBe(false);
    expect(globMatch('a.b', 'a.b')).toBe(true);
    expect(globMatch('a+(b)|[c]^$\\{d}', 'a+(b)|[c]^$\\{d}')).toBe(true);
    expect(globMatch('a+', 'aa')).toBe(false);
    expect(globMatch('*', '')).toBe(true);
    expect(globMatch('?', '')).toBe(false);
    expect(globMatch('a*b', 'ab')).toBe(true);
    expect(globMatch('a*b', 'axxbyyb')).toBe(true);
    expect(globMatch('a*b', 'axxbyy')).toBe(false);
    expect(globMatch('a*b*c', 'abcbc')).toBe(true);
    expect(globMatch('a**?', 'ab')).toBe(true);
    expect(globMatch('a*', 'a\nb')).toBe(false);
    expect(globMatch('a?b', 'a\rb')).toBe(false);
    expect(globMatch('a?b', 'a\u2028b')).toBe(false);
    expect(globMatch('a??b', 'a😀b')).toBe(true);
  });
  it('does not backtrack polynomially on patterns with many wildcards', () => {
    // The `.*` regex took several seconds here (polynomial backtracking)
    const pattern = `${'*a'.repeat(4)}*b`;
    const value = 'a'.repeat(120);
    const started = performance.now();
    expect(globMatch(pattern, value)).toBe(false);
    expect(globMatch(pattern, `${value}b`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(200);
  });
  it('specificity: exact name > long glob > short glob', () => {
    expect(globSpecificity('rh_x_get')).toBeGreaterThan(globSpecificity('rh_x_*'));
    expect(globSpecificity('rh_x_*')).toBeGreaterThan(globSpecificity('rh_*'));
    expect(globSpecificity('rh_*')).toBeGreaterThan(globSpecificity('*'));
  });
});
