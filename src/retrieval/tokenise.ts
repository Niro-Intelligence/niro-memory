/**
 * Tokens for keyword retrieval.
 *
 * Identifiers are split at case changes so that "resolveFromOwnLocalVariable" also matches
 * "resolve", "local" and "variable", and the whole identifier is kept so that an exact name
 * still counts for more. A light suffix strip folds "resolved", "resolves" and "resolving"
 * together without a stemming library. Measured on 174 real prompts; see
 * docs/usecases/recall-during-discussion.md.
 */
const WORD = /[A-Za-z0-9_]+/g;
const CAMEL = /[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|[0-9]+/g;
const SUFFIXES = ['ing', 'ed', 'es', 's'] as const;

function strip(token: string): string {
  for (const suffix of SUFFIXES) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 4) return token.slice(0, -suffix.length);
  }
  return token;
}

export function tokenise(text: string): string[] {
  const out: string[] = [];
  for (const word of text.match(WORD) ?? []) {
    const parts = word.match(CAMEL) ?? [];
    const pieces = parts.length <= 1 ? [word] : [word, ...parts];
    for (const piece of pieces) out.push(strip(piece.toLowerCase()));
  }
  return out;
}

export function termCounts(text: string): { tf: Record<string, number>; length: number } {
  const tf: Record<string, number> = {};
  const tokens = tokenise(text);
  for (const token of tokens) tf[token] = (tf[token] ?? 0) + 1;
  return { tf, length: tokens.length };
}
