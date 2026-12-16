/**
 * Canonical symbol names.
 *
 * The agent writes the name; no parser is involved. Writing it was never the hard part.
 * Matching it back months later is, and that only works if two sessions writing about the
 * same method produce byte-identical strings. This module is what makes that true.
 *
 * Rules are in docs/design.md section 7.1. In short: parameter list kept so overloads stay
 * distinguishable, generic arguments dropped, parameter types reduced to their simple
 * names, no whitespace.
 */

/** Removes balanced generic argument lists: `List<Map<String,Integer>>` becomes `List`. */
function stripGenerics(input: string): string {
  let out = '';
  let depth = 0;
  for (const ch of input) {
    if (ch === '<') depth++;
    else if (ch === '>') {
      if (depth > 0) depth--;
    } else if (depth === 0) out += ch;
  }
  return out;
}

/** `java.lang.String[]` becomes `String[]`. `crate::module::Type` becomes `Type`. */
function simpleTypeName(param: string): string {
  const match = /^([\w$.:/]*?)([[\]().]*|\.\.\.)$/.exec(param);
  const head = match?.[1] ?? param;
  const suffix = match?.[2] ?? '';
  const segments = head.split(/::|[./]/).filter((s) => s.length > 0);
  const leaf = segments.length > 0 ? segments[segments.length - 1] : head;
  return (leaf ?? head) + suffix;
}

/** Splits a parameter list on top-level commas. Generics are already gone by this point. */
function splitParams(params: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of params) {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) {
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) out.push(current);
  return out.map((p) => p.trim()).filter((p) => p.length > 0);
}

export interface NormalisedSymbol {
  /** Canonical form, including the parameter list when the symbol is callable. */
  symbol: string;
  /** The same name without its parameter list. Used for step-two fallback matching. */
  symbol_key: string;
  /** The final identifier, used for the write-time existence search. */
  leaf: string;
}

/**
 * Normalises a symbol written by an agent into the canonical form.
 *
 * Case folding for case-insensitive languages is deliberately NOT done here. Doing it
 * would need the language, this function only has the string, and a half-applied rule is
 * worse than none. See docs/design.md open question 6.
 */
export function normaliseSymbol(raw: string): NormalisedSymbol {
  // `#` is a common alternative member separator (`OrderService#retryPayment`). No language
  // in the canonical table uses it, so folding it to `.` is unambiguous. `::` is NOT folded:
  // Rust keeps it and Ruby is expected to be written with dots already, and without knowing
  // the language the two cannot be told apart.
  const collapsed = stripGenerics(raw).replace(/\s+/g, '').replace(/#/g, '.');
  const open = collapsed.indexOf('(');

  if (open === -1) {
    // Not callable: a class, a constant, a config key.
    return { symbol: collapsed, symbol_key: collapsed, leaf: leafOf(collapsed) };
  }

  const head = collapsed.slice(0, open);
  const close = collapsed.lastIndexOf(')');
  const rawParams = close > open ? collapsed.slice(open + 1, close) : collapsed.slice(open + 1);
  const params = splitParams(rawParams).map(simpleTypeName);

  return {
    symbol: `${head}(${params.join(',')})`,
    symbol_key: head,
    leaf: leafOf(head),
  };
}

/** The final identifier in a dotted or scoped name. */
export function leafOf(symbolKey: string): string {
  const afterModule = symbolKey.includes('::')
    ? (symbolKey.split('::').pop() ?? symbolKey)
    : symbolKey;
  const segments = afterModule.split('.').filter((s) => s.length > 0);
  return segments.length > 0 ? (segments[segments.length - 1] ?? afterModule) : afterModule;
}

/**
 * A cheap shape check. It cannot tell whether the symbol exists, only whether the string
 * could be a symbol at all. Existence is checked separately, against the file.
 */
export function isPlausibleSymbol(symbol: string): boolean {
  if (symbol.length === 0 || symbol.length > 512) return false;
  if (/\s/.test(symbol)) return false;
  return /^[\w$.:/]+(\([\w$.,[\]]*\))?$/.test(symbol);
}
