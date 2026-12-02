const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;
const LINE_TERMINATOR_SPLIT = /([\n\r\u2028\u2029])/;

/**
 * Simple glob over tool names and hosts: `*` (any sequence) and `?` (one character); everything
 * else is literal and case-sensitive, and the whole value must match. Like the regex it replaces
 * (`.*` / `.`), wildcards match UTF-16 code units and never a line terminator.
 *
 * Patterns are tenant-configured and run on every call, so matching is a greedy two-pointer scan
 * (O(pattern × value) worst case) instead of a backtracking regex, which went polynomial on
 * patterns like `*a*a*a*a*b`.
 */
export function globMatch(pattern: string, value: string): boolean {
  if (!LINE_TERMINATOR.test(pattern) && !LINE_TERMINATOR.test(value)) return matchLine(pattern, value);
  // Wildcards cannot cross a line terminator, so terminators must pair up literally
  const p = pattern.split(LINE_TERMINATOR_SPLIT);
  const v = value.split(LINE_TERMINATOR_SPLIT);
  if (p.length !== v.length) return false;
  return p.every((part, i) => (i % 2 === 1 ? part === v[i] : matchLine(part, v[i]!)));
}

/** Glob match over strings without line terminators. */
function matchLine(pattern: string, value: string): boolean {
  let p = 0;
  let v = 0;
  let star = -1;
  let mark = 0;
  while (v < value.length) {
    const c = pattern[p];
    if (c === '*') {
      star = p++;
      mark = v;
    } else if (c !== undefined && (c === '?' || c === value[v])) {
      p++;
      v++;
    } else if (star >= 0) {
      // Let the last `*` absorb one more character and retry from there
      p = star + 1;
      v = ++mark;
    } else {
      return false;
    }
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

/** Specificity of a pattern: the more literal characters, the more specific. */
export function globSpecificity(pattern: string): number {
  return pattern.replace(/[*?]/g, '').length + (/[*?]/.test(pattern) ? 0 : 1000);
}
