/**
 * Matching a record's anchor against what is being asked about, and against the code as it
 * is now. Two different questions that are easy to confuse.
 *
 * MATCHING A QUERY compares two strings: the name in the record and the name the caller
 * asked about. That is where the three steps in docs/design.md 7.5 apply, and where a
 * changed signature is distinguishable from a symbol that has gone.
 *
 * CHECKING THE CODE asks whether the record's symbol still exists in the file. A text search
 * can answer that the name is present or absent. It cannot tell whether the parameter list
 * changed, because that would need a parser. That gap is real and is stated in the result
 * type rather than glossed over.
 */
import type { Anchor, MemoryRecord } from '../record/types.ts';
import { normaliseSymbol } from '../record/normalise.ts';
import { verifyAnchor } from './verify.ts';

export type QueryMatch = 'exact' | 'signature-changed' | 'file-only' | 'none';

export interface Query {
  file?: string;
  symbol?: string;
}

/** Step one exact, step two by key, step three fall back to the file. */
export function matchAnchor(anchor: Anchor, query: Query): QueryMatch {
  if (query.file !== undefined && anchor.file !== query.file) return 'none';

  if (query.symbol === undefined) {
    return query.file === undefined ? 'none' : 'file-only';
  }

  const wanted = normaliseSymbol(query.symbol);
  if (anchor.symbol !== undefined && anchor.symbol === wanted.symbol) return 'exact';
  if (anchor.symbol_key !== undefined && anchor.symbol_key === wanted.symbol_key) {
    return 'signature-changed';
  }
  return query.file !== undefined && anchor.file === query.file ? 'file-only' : 'none';
}

export function matchRecord(record: MemoryRecord, query: Query): QueryMatch {
  const order: QueryMatch[] = ['exact', 'signature-changed', 'file-only', 'none'];
  let best: QueryMatch = 'none';
  for (const anchor of record.anchors) {
    const match = matchAnchor(anchor, query);
    if (order.indexOf(match) < order.indexOf(best)) best = match;
  }
  return best;
}

export type AnchorState = 'present' | 'signature-unknown' | 'symbol-gone' | 'file-missing';

export interface AnchorCheck {
  anchor: Anchor;
  state: AnchorState;
}

/**
 * Whether each anchor still finds its target in the working tree.
 *
 * `present` means the name was found. It does NOT mean the signature is unchanged; a text
 * search cannot know that. Nothing in the system claims otherwise.
 */
export function checkRecord(repoRoot: string, record: MemoryRecord): AnchorCheck[] {
  return record.anchors.map((anchor) => {
    const result = verifyAnchor(repoRoot, anchor);
    if (result.verified) {
      return { anchor, state: anchor.symbol === undefined ? 'present' : 'present' };
    }
    return {
      anchor,
      state: result.reason === 'file-missing' ? 'file-missing' : 'symbol-gone',
    };
  });
}

/** A record is drifted when no anchor still resolves. */
export function hasDrifted(checks: AnchorCheck[]): boolean {
  return checks.length > 0 && checks.every((c) => c.state !== 'present');
}
