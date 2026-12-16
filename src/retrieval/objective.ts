/**
 * Retrieval by objective: what is known that bears on what is being talked about.
 *
 * By place (a file, a symbol) is exact and cannot find a record anchored elsewhere, a
 * discussion that touches no file, or a misstep, which has no anchor at all. This half
 * matches the conversation against the text of every record and misstep. See
 * docs/design.md 12.9 and the measurements in docs/usecases/recall-during-discussion.md.
 *
 * Silence is the normal outcome. A keyword matcher always finds SOMETHING, so the question
 * is not "is there a hit" but "does this hit stand out". Two tests, both set by measurement
 * on 174 real prompts and 30 unrelated ones (use case document, "Evaluation on real
 * prompts"), and a hit must pass both:
 *
 *  - It is SPIKE_Z standard deviations above the mean score of every document for that
 *    query. A specific conversation makes a spike; a vague one makes a flat line. This is
 *    what raised precision from 43% to 91% of shown items being related.
 *  - Its raw score is at least ABS_MIN_RARE_MATCHES times the weight of the rarest possible
 *    word in this store. A short prompt about nothing in the store shares a few common words
 *    with a few documents, which is a spike but a tiny one. This is what took unrelated
 *    prompts from 22 of 30 showing something to 2 of 30 in the sweep (3 of 30 on the shipped
 *    code against the live store, which had grown by four documents). It is expressed relative to the
 *    store because a raw score means nothing on its own: the rarest word in a store of nine
 *    is worth a third of the rarest word in a store of two hundred, and a fixed number
 *    calibrated on the large store silenced the small one completely.
 *
 * At those settings the hook shows something on 57% of prompts, 0.7 items per prompt.
 */
import { buildCorpus, type CorpusOptions } from './corpus.ts';
import type { Hit } from './bm25.ts';

/**
 * Standard deviations above the corpus mean that a hit must reach to be shown. The spread
 * is computed as if the store held at least two hundred documents (see bm25.ts), so a small
 * store is not silenced by its own size.
 */
export const SPIKE_Z = 4;
/**
 * The raw score floor, in units of the rarest possible word's weight. Two of them is about
 * 12 on the 197-document store the value was measured on, where the sweep gave 91% of shown
 * items related and 2 of 30 unrelated prompts showing something. Two and a half (about 15,
 * 0 of 30) was tried first and silenced a five-record store: a note matching four rare
 * words scored 5.6 against a floor of 6.2, because a longer-than-average record is
 * length-penalised. The first month of a store is when it must not be silent.
 */
export const ABS_MIN_RARE_MATCHES = 2;

export function absThreshold(corpusSize: number, rareMatches: number = ABS_MIN_RARE_MATCHES): number {
  const rarest = Math.log(1 + (corpusSize + 0.5) / 0.5);
  return rareMatches * rarest;
}
/** At most this many per call. Design 12.9. */
export const OBJECTIVE_LIMIT = 3;

export interface ObjectiveOptions extends CorpusOptions {
  query: string;
  limit?: number;
  /** Ids already shown this session, which are skipped rather than repeated. */
  exclude?: (id: string) => boolean;
  /** Override the thresholds. Tests and the measurement command only. */
  spikeZ?: number;
  absMin?: number;
}

export interface ObjectiveResult {
  hits: Hit[];
  corpusSize: number;
  storesSearched: number;
  /** How many documents scored above zero before the spike test and the limit. */
  candidates: number;
}

export function searchByObjective(options: ObjectiveOptions): ObjectiveResult {
  const { index, storesSearched } = buildCorpus(options);
  const limit = options.limit ?? OBJECTIVE_LIMIT;
  const spike = options.spikeZ ?? SPIKE_Z;
  const absMin = options.absMin ?? absThreshold(index.size);
  const { hits, candidates } = index.searchWithSpike(options.query, limit + 10);
  const kept: Hit[] = [];
  for (const hit of hits) {
    if (hit.z < spike || hit.score < absMin) continue;
    if (options.exclude?.(hit.doc.id) === true) continue;
    kept.push(hit);
    if (kept.length >= limit) break;
  }
  return { hits: kept, corpusSize: index.size, storesSearched, candidates };
}

const HINT_TITLE = 110;

/**
 * One line per hit: what kind of note, its first sentence, where, and its id. Never a body.
 * Measured on the real store, a line is about 44 tokens against roughly 350 for a full note,
 * so a miss costs little and a hit is pulled in full with `recall(id)` only when the line
 * looked relevant. The two-line form this replaced was 91 tokens.
 */
export function renderObjectiveHits(hits: Hit[]): string {
  const lines: string[] = [];
  for (const hit of hits) {
    const d = hit.doc;
    const title = d.title.length > HINT_TITLE ? `${d.title.slice(0, HINT_TITLE - 3)}...` : d.title;
    if (d.kind === 'record') {
      const symbol = d.meta['symbol'] !== undefined && d.meta['symbol'] !== '' ? `::${d.meta['symbol']}` : '';
      const status = d.meta['status'] !== undefined && d.meta['status'] !== 'active' ? ` · ${d.meta['status']}` : '';
      lines.push(`[${d.meta['type'] ?? 'record'}] ${title} · ${d.meta['file'] ?? ''}${symbol} · ${d.id}${status}`);
    } else {
      lines.push(`[misstep] ${title} · ${d.meta['category'] ?? ''} · ${d.id}`);
    }
  }
  return lines.join('\n');
}
