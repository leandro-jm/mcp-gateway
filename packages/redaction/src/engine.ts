import {
  detectFieldName,
  FIELD_DETECTORS,
  findValueMatches,
  isValidCnpj,
  isValidCpf,
  isValidPis,
  luhn,
  VALUE_DETECTORS,
  type DetectorCategory,
  type FieldDetector,
  type ValueDetector,
} from './detectors';
import type { Locale } from '@mcp-gateway/i18n';
import { msg, translate } from '@mcp-gateway/i18n/server';
import { matchesSelector, type PathSeg } from './paths';
import { hashValue, maskValue, tokenFor, type Strategy } from './strategies';
import { FingerprintCollector, type FingerprintOptions, type SubjectFingerprint } from './subject';

export type Direction = 'request' | 'response';
export type RuleScope = 'global' | 'source' | 'tool';

export interface PiiRule {
  id?: string;
  scope: RuleScope;
  scopeRef?: string | null;
  /** Detector id (cpf, salario…) or `field` for a custom selector. */
  detector: string;
  /** Restricts the rule to paths (field name or reduced JSONPath). Required for `field`. */
  fieldSelector?: string | null;
  strategy: Strategy;
  direction: 'request' | 'response' | 'both';
}

export interface RedactOptions {
  direction: Direction;
  rules: PiiRule[];
  toolId?: string;
  sourceId?: string;
  /** Tenant HMAC key (hash and tokenization). */
  key: Buffer;
  /** Language of the placeholder that replaces dropped PII inside text (default `en`). */
  locale?: Locale;
  fieldDetectors?: FieldDetector[];
  valueDetectors?: ValueDetector[];
  /** LGPD subject index (ADR-017): fingerprint detected identifiers before the strategy applies. */
  fingerprints?: FingerprintOptions;
}

export interface TokenRecord {
  token: string;
  detector: string;
  value: string;
}

export interface RedactResult<T = unknown> {
  value: T;
  count: number;
  byDetector: Record<string, number>;
  tokens: TokenRecord[];
  /** Present when `fingerprints` was requested. */
  fingerprints?: SubjectFingerprint[];
  fingerprintsTruncated?: boolean;
}

const CATEGORY_DEFAULT: Record<DetectorCategory, Strategy> = {
  documento: 'mask',
  contato: 'mask',
  pessoal: 'mask',
  financeiro: 'mask',
  saude: 'drop',
  sensivel: 'drop',
};

/** Tenant default policy (PLAN F5.3): mask for documents, drop for health, other LGPD sensitive data and salary. */
export function defaultStrategy(detector: string, category: DetectorCategory | undefined): Strategy {
  if (detector === 'salario') return 'drop';
  return category ? CATEGORY_DEFAULT[category] : 'mask';
}

const SCOPE_RANK: Record<RuleScope, number> = { tool: 3, source: 2, global: 1 };

/** Rules applicable to the context, from most to least specific (tool > source > global). */
export function applicableRules(rules: PiiRule[], opts: Pick<RedactOptions, 'direction' | 'toolId' | 'sourceId'>): PiiRule[] {
  return rules
    .filter((r) => r.direction === 'both' || r.direction === opts.direction)
    .filter(
      (r) =>
        r.scope === 'global' ||
        (r.scope === 'source' && r.scopeRef && r.scopeRef === opts.sourceId) ||
        (r.scope === 'tool' && r.scopeRef && r.scopeRef === opts.toolId),
    )
    .sort((a, b) => SCOPE_RANK[b.scope] - SCOPE_RANK[a.scope] || Number(Boolean(b.fieldSelector)) - Number(Boolean(a.fieldSelector)));
}

const DROP = Symbol('drop');

/**
 * JSON carried as a string (a body served as text/plain, a document in a string field) is parsed
 * and redacted with the field-name rules too. Bounds: the string size (the tenant response limit
 * tops out at 64 MiB), how many string-encoded levels are followed, and the structural nesting
 * (checked before parsing, so the recursive walk cannot overflow the stack).
 */
const MAX_JSON_STRING_LENGTH = 64 * 1024 * 1024;
const MAX_JSON_STRING_LEVELS = 4;
const MAX_JSON_STRING_NESTING = 128;

const isWs = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;

/** `{…}` or `[…]` (ignoring surrounding whitespace) nested at most `max` levels; linear scan. */
function looksLikeJsonContainer(s: string, max: number): boolean {
  let a = 0;
  let b = s.length - 1;
  while (a <= b && isWs(s.charCodeAt(a))) a += 1;
  while (b >= a && isWs(s.charCodeAt(b))) b -= 1;
  const first = s[a];
  const last = s[b];
  if (!((first === '{' && last === '}') || (first === '[' && last === ']'))) return false;
  let depth = 0;
  let inString = false;
  for (let i = a; i <= b; i++) {
    const c = s.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i += 1;
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (c === 0x7b || c === 0x5b) {
      depth += 1;
      if (depth > max) return false;
    } else if (c === 0x7d || c === 0x5d) depth -= 1;
  }
  return true;
}

const removedText = (locale?: Locale) => translate(msg('redaction.removed'), locale);

class Redactor {
  count = 0;
  /** How many string-encoded JSON levels the current walk is inside. */
  private jsonLevels = 0;
  byDetector: Record<string, number> = {};
  tokens = new Map<string, TokenRecord>();
  readonly collector: FingerprintCollector | undefined;
  private readonly fieldDetectors: FieldDetector[];
  private readonly valueDetectors: ValueDetector[];
  private readonly selectorRules: PiiRule[];
  private readonly categories = new Map<string, DetectorCategory>();

  constructor(
    private readonly rules: PiiRule[],
    private readonly opts: RedactOptions,
  ) {
    this.fieldDetectors = opts.fieldDetectors ?? FIELD_DETECTORS;
    this.valueDetectors = opts.valueDetectors ?? VALUE_DETECTORS;
    this.selectorRules = rules.filter((r) => r.detector === 'field' && r.fieldSelector);
    this.collector = opts.fingerprints ? new FingerprintCollector(opts.fingerprints) : undefined;
    for (const d of [...this.fieldDetectors, ...this.valueDetectors]) this.categories.set(d.id, d.category);
  }

  private strategyFor(detector: string, path: PathSeg[]): Strategy {
    const rule = this.rules.find((r) => r.detector === detector && (!r.fieldSelector || matchesSelector(r.fieldSelector, path)));
    return rule?.strategy ?? defaultStrategy(detector, this.categories.get(detector));
  }

  private bump(detector: string): void {
    this.count += 1;
    this.byDetector[detector] = (this.byDetector[detector] ?? 0) + 1;
  }

  private transform(detector: string, strategy: Strategy, raw: unknown): unknown | typeof DROP {
    this.bump(detector);
    // indexed before the strategy: masked or dropped values still say whose data went by
    this.collector?.add(detector, raw);
    const value = typeof raw === 'string' ? raw : JSON.stringify(raw);
    switch (strategy) {
      case 'drop':
        return DROP;
      case 'mask':
        return typeof raw === 'string' || typeof raw === 'number' ? maskValue(detector, String(raw)) : '***';
      case 'hash':
        return hashValue(this.opts.key, detector, value);
      case 'tokenize': {
        const token = tokenFor(this.opts.key, detector, value);
        this.tokens.set(token, { token, detector, value });
        return token;
      }
    }
  }

  /** PII by value inside free text. */
  private scanString(s: string, path: PathSeg[]): string | typeof DROP {
    const matches = findValueMatches(s, this.valueDetectors);
    if (!matches.length) return s;
    let out = '';
    let last = 0;
    for (const m of matches) {
      const strategy = this.strategyFor(m.detector.id, path);
      const replaced = this.transform(m.detector.id, strategy, m.text);
      if (replaced === DROP && m.start === 0 && m.end === s.length) return DROP;
      out += s.slice(last, m.start) + (replaced === DROP ? removedText(this.opts.locale) : String(replaced));
      last = m.end;
    }
    return out + s.slice(last);
  }

  /**
   * Plain numbers with 11/14 valid digits (CPF/CNPJ/PIS stored as numbers, leading zeros lost) and
   * card numbers (15–19 digits, Luhn). Cards must start with a network digit (2–6), which leaves out
   * epoch timestamps in ms/µs/ns (they start with 1 and pass Luhn one time in ten).
   */
  private scanNumber(n: number, path: PathSeg[]): unknown | typeof DROP {
    if (!Number.isInteger(n)) return n;
    const s = String(n);
    const padded11 = s.padStart(11, '0');
    const detector =
      s.length === 14 && isValidCnpj(s)
        ? 'cnpj'
        : s.length >= 9 && s.length <= 11 && isValidCpf(padded11)
          ? 'cpf'
          : s.length >= 9 && s.length <= 11 && isValidPis(padded11)
            ? 'pis'
            : Number.isSafeInteger(n) && s.length >= 15 && /^[2-6]/.test(s) && luhn(s)
              ? 'cartao'
              : undefined;
    if (!detector) return n;
    return this.transform(detector, this.strategyFor(detector, path), detector === 'cnpj' || detector === 'cartao' ? s : padded11);
  }

  /**
   * A string holding a JSON object/array is redacted as structure and re-serialized. When nothing
   * in the structure is PII the original text is value-scanned as before (keeps its formatting
   * and catches what parsing loses, e.g. card numbers beyond 2^53).
   */
  private scanJsonString(s: string, path: PathSeg[]): string | typeof DROP | undefined {
    if (this.jsonLevels >= MAX_JSON_STRING_LEVELS || s.length > MAX_JSON_STRING_LENGTH) return undefined;
    if (!looksLikeJsonContainer(s, MAX_JSON_STRING_NESTING)) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(s);
    } catch {
      return undefined;
    }
    const before = this.count;
    this.jsonLevels += 1;
    try {
      const out = this.walk(parsed, path);
      return this.count === before ? this.scanString(s, path) : JSON.stringify(out === DROP ? null : out);
    } finally {
      this.jsonLevels -= 1;
    }
  }

  walk(value: unknown, path: PathSeg[]): unknown | typeof DROP {
    if (typeof value === 'string') return this.scanJsonString(value, path) ?? this.scanString(value, path);
    if (typeof value === 'number') return this.scanNumber(value, path);
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      value.forEach((item, i) => {
        const r = this.walk(item, [...path, i]);
        out.push(r === DROP ? null : r);
      });
      return out;
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [rawKey, v] of Object.entries(value)) {
        const k = this.redactKey(rawKey, path, out);
        const p = [...path, k];
        const r = this.field(k, v, p);
        if (r !== DROP) out[k] = r;
      }
      return out;
    }
    return value;
  }

  /**
   * Object keys can carry PII too (`{"byCpf": {"52998224725": …}}`): they go through the value
   * detectors and the strategy of the enclosing path. A key that is entirely dropped becomes the
   * placeholder text, so the entry (and what it holds) survives. Redacted keys can collide
   * (two CPFs with the same middle digits): later ones get `#2`, `#3`… in input order.
   */
  private redactKey(key: string, path: PathSeg[], out: Record<string, unknown>): string {
    const scanned = this.scanString(key, path);
    const k = scanned === DROP ? removedText(this.opts.locale) : scanned;
    if (!Object.hasOwn(out, k)) return k;
    let n = 2;
    while (Object.hasOwn(out, `${k}#${n}`)) n += 1;
    return `${k}#${n}`;
  }

  private field(key: string, value: unknown, path: PathSeg[]): unknown | typeof DROP {
    if (value === null || value === undefined) return value;
    const custom = this.selectorRules.find((r) => matchesSelector(r.fieldSelector!, path));
    if (custom) return this.transform(custom.detector, custom.strategy, value);
    const det = detectFieldName(key, this.fieldDetectors);
    if (det) {
      const isContainer = typeof value === 'object';
      // An `email` field whose value does not look like an e-mail etc. is still handled by name.
      if (!isContainer || det.category === 'saude' || det.category === 'sensivel' || det.id === 'endereco' || det.id === 'salario') {
        return this.transform(det.id, this.strategyFor(det.id, path), value);
      }
      // `{"rg": ["…"]}`, `{"cnh": {"numero": "…"}}`: the name covers everything inside it
      return this.byName(det.id, value, path);
    }
    return this.walk(value, path);
  }

  /** Applies a name-based detector to every scalar inside a container (inner PII names win). */
  private byName(detector: string, value: unknown, path: PathSeg[]): unknown | typeof DROP {
    if (Array.isArray(value)) {
      return value.map((item, i) => {
        const r = this.byName(detector, item, [...path, i]);
        return r === DROP ? null : r;
      });
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [rawKey, v] of Object.entries(value)) {
        const k = this.redactKey(rawKey, path, out);
        const p = [...path, k];
        const r = detectFieldName(k, this.fieldDetectors) ? this.field(k, v, p) : this.byName(detector, v, p);
        if (r !== DROP) out[k] = r;
      }
      return out;
    }
    if (typeof value === 'string' || typeof value === 'number') return this.transform(detector, this.strategyFor(detector, path), value);
    return value;
  }
}

/** Applies redaction to a JSON value (without mutating the original). */
export function redact<T>(value: T, opts: RedactOptions): RedactResult<T> {
  const rules = applicableRules(opts.rules, opts);
  const r = new Redactor(rules, opts);
  const out = r.walk(value, []);
  return {
    value: (out === DROP ? null : out) as T,
    count: r.count,
    byDetector: r.byDetector,
    tokens: [...r.tokens.values()],
    ...(r.collector ? { fingerprints: r.collector.fingerprints, fingerprintsTruncated: r.collector.truncated } : {}),
  };
}

/**
 * Identifiers in a value (e.g. the call arguments) without changing it: same detection as
 * redaction, only the fingerprints are kept.
 */
export function scanIdentifiers(value: unknown, fingerprints: FingerprintOptions, opts: Pick<RedactOptions, 'fieldDetectors' | 'valueDetectors'> = {}): { fingerprints: SubjectFingerprint[]; truncated: boolean } {
  const r = redact(value, { direction: 'request', rules: [], key: Buffer.alloc(32), fingerprints, ...opts });
  return { fingerprints: r.fingerprints ?? [], truncated: r.fingerprintsTruncated ?? false };
}

/** Free-text redaction (non-JSON responses, error messages). */
export function redactText(text: string, opts: RedactOptions): RedactResult<string> {
  const res = redact(text, opts);
  return { ...res, value: res.value === null ? removedText(opts.locale) : (res.value as string) };
}
