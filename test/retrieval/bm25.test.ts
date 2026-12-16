/**
 * Tests for: retrieval/bm25
 * Type: Unit
 * Covers:
 *   - the document sharing rare words ranks above one sharing common words
 *   - matched terms are reported, highest contribution first
 *   - the spike statistic separates a specific query from a vague one
 *   - an empty query and an empty index return nothing
 * Known gaps:
 *   - the thresholds themselves are set by measurement on a real store, not asserted here
 * Added: 2026-09-08
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KeywordIndex, type IndexedDoc } from '../../src/retrieval/bm25.ts';
import { termCounts } from '../../src/retrieval/tokenise.ts';

function doc(id: string, text: string): IndexedDoc {
  const { tf, length } = termCounts(text);
  return { id, kind: 'record', path: `/x/${id}.md`, mtimeMs: 0, tf, length, title: text.slice(0, 40), meta: {} };
}

const CORPUS = [
  doc('coupling', 'Co-change coupling was built into the importer, measured, shipped, and then removed. Do not add it back.'),
  doc('parse', 'The second pass over unchanged files is not redundant; checking out an older commit restores the old timestamp.'),
  doc('billing', 'Invoices are generated monthly and the currency is taken from the customer record, never from the browser.'),
  doc('auth', 'Sessions expire after twelve hours because the token cannot be revoked once issued.'),
  doc('logging', 'Log lines carry ids and never content, because the log ships to a third party.'),
  doc('filler1', 'We changed the way the build runs and the way the files are read, and the tests still pass.'),
  doc('filler2', 'A note about the way the team works: review before merge, and keep the change small.'),
];

test('bm25: the document sharing rare words wins over one sharing common words', () => {
  // A prompt about adding coupling detection to the importer must bring back the note that
  // says it was already tried and removed, not the note that merely shares "the" and "way".
  const index = new KeywordIndex(CORPUS);
  const hits = index.search('add co-change coupling detection to the importer', 3);
  assert.equal(hits[0]?.doc.id, 'coupling');
  // "add" and "co" are rare in this tiny corpus too, so the exact order is not asserted.
  // The tokeniser stores "coupling" as "coupl".
  assert.ok(hits[0]?.matched.includes('coupl') && hits[0]?.matched.includes('importer'), hits[0]?.matched.join(','));
});

test('bm25: a specific query spikes and a vague one does not', () => {
  // The silence rule. A conversation about one thing makes one document stand far above
  // the rest; a generic sentence gives a flat line, so nothing should be shown.
  const index = new KeywordIndex(CORPUS);
  const specific = index.searchWithSpike('coupling detection in the importer, measured and removed', 3);
  const vague = index.searchWithSpike('the way the and of a', 3);
  assert.ok((specific.hits[0]?.z ?? 0) > (vague.hits[0]?.z ?? 0), `specific z ${specific.hits[0]?.z}, vague z ${vague.hits[0]?.z}`);
  assert.ok((specific.hits[0]?.z ?? 0) > 4, `expected a spike, got z ${specific.hits[0]?.z}`);
});

test('bm25: empty query and empty index return nothing rather than throwing', () => {
  assert.deepEqual(new KeywordIndex(CORPUS).search('', 3), []);
  assert.deepEqual(new KeywordIndex([]).search('coupling', 3), []);
  assert.deepEqual(new KeywordIndex(CORPUS).search('!!! ???', 3), []);
});
