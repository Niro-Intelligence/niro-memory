/**
 * Keyword retrieval, BM25.
 *
 * This is retrieval, not judgement. It finds candidates by the words they share with the
 * conversation, and the agent decides what they mean. Design 13.1 forbids keyword LISTS
 * standing in for a semantic decision; section 17 names keyword retrieval as a retrieval
 * option, and on the first real store it beat two local embedding models (12.9).
 *
 * Scores are also reported normalised against the query's own weight, so that a floor can
 * be set once and mean the same thing on a store of 60 records and one of 6,000.
 */
import { tokenise } from './tokenise.ts';

const K1 = 1.5;
const B = 0.75;
/**
 * The spike statistic is computed as if the store held at least this many documents. In a
 * store of five, the spread of scores is so small that nothing can ever stand out by four
 * standard deviations, and the store's first month is exactly when it must not be silent.
 * Padding with zero-scoring documents makes a lone match in a small store a clear spike and
 * leaves the raw-score floor to do the filtering there. At two hundred and above nothing
 * changes, which is where the thresholds were measured.
 */
const Z_PAD_DOCS = 200;

export interface IndexedDoc {
  id: string;
  kind: 'record' | 'misstep';
  path: string;
  mtimeMs: number;
  tf: Record<string, number>;
  length: number;
  /** For rendering without re-reading the file. */
  title: string;
  meta: Record<string, string>;
}

export interface Hit {
  doc: IndexedDoc;
  score: number;
  /** Score divided by the query's own weight. Comparable across stores. */
  normalised: number;
  /**
   * How far this document stands out: standard deviations above the mean score of every
   * document for this query. A specific conversation makes a spike; a generic one makes a
   * flat line. Measured to separate the two far better than any absolute or normalised
   * floor: see docs/usecases/recall-during-discussion.md.
   */
  z: number;
  /** Query terms found in the document, highest contribution first. */
  matched: string[];
}

export class KeywordIndex {
  readonly docs: IndexedDoc[];
  private readonly df = new Map<string, number>();
  private readonly avgdl: number;

  constructor(docs: IndexedDoc[]) {
    this.docs = docs;
    let total = 0;
    for (const doc of docs) {
      total += doc.length;
      for (const term of Object.keys(doc.tf)) this.df.set(term, (this.df.get(term) ?? 0) + 1);
    }
    this.avgdl = docs.length === 0 ? 1 : total / docs.length;
  }

  get size(): number {
    return this.docs.length;
  }

  private idf(term: string): number {
    const n = this.docs.length;
    const df = this.df.get(term) ?? 0;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  }

  search(query: string, limit: number): Hit[] {
    return this.searchWithSpike(query, limit).hits;
  }

  searchWithSpike(query: string, limit: number): { hits: Hit[]; candidates: number } {
    const terms = [...new Set(tokenise(query))];
    if (terms.length === 0 || this.docs.length === 0) return { hits: [], candidates: 0 };
    // Every query term counts in the denominator, unknown ones at the weight of the rarest
    // possible term. A query that is mostly noise is then not rescued by one lucky word.
    let selfWeight = 0;
    for (const term of terms) selfWeight += this.idf(term);
    if (selfWeight <= 0) return { hits: [], candidates: 0 };

    const hits: Hit[] = [];
    let sum = 0;
    let sumSquares = 0;
    for (const doc of this.docs) {
      let score = 0;
      const contributions: Array<[number, string]> = [];
      const norm = K1 * (1 - B + (B * doc.length) / this.avgdl);
      for (const term of terms) {
        const tf = doc.tf[term];
        if (tf === undefined) continue;
        const c = this.idf(term) * ((tf * (K1 + 1)) / (tf + norm));
        score += c;
        contributions.push([c, term]);
      }
      sum += score;
      sumSquares += score * score;
      if (score <= 0) continue;
      contributions.sort((a, b) => b[0] - a[0]);
      hits.push({ doc, score, normalised: score / selfWeight, z: 0, matched: contributions.map((c) => c[1]) });
    }
    const n = Math.max(this.docs.length, Z_PAD_DOCS);
    const mean = sum / n;
    const variance = Math.max(0, sumSquares / n - mean * mean);
    const std = Math.sqrt(variance) || 1e-9;
    for (const hit of hits) hit.z = (hit.score - mean) / std;
    hits.sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id));
    return { hits: hits.slice(0, limit), candidates: hits.length };
  }
}
