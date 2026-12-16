/**
 * Tests for: retrieval/tokenise
 * Type: Unit
 * Covers:
 *   - identifiers split at case changes and keep the whole name
 *   - a light suffix strip folds inflections together
 *   - term counts
 * Known gaps:
 *   - no stemming beyond four suffixes; "resolution" and "resolve" stay apart on purpose
 * Added: 2026-09-08
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { termCounts, tokenise } from '../../src/retrieval/tokenise.ts';

test('tokenise: a camel-case identifier matches both its whole name and its words', () => {
  // A user says "resolve the local variable" about code that calls
  // resolveFromOwnLocalVariable. The whole identifier is kept so an exact mention scores
  // higher, and the pieces are kept so the plain-English phrasing still matches.
  const tokens = tokenise('Neo4jService.resolveFromOwnLocalVariable(String)');
  assert.ok(tokens.includes('resolvefromownlocalvariable'), tokens.join(','));
  // The bare verb keeps its "e"; only the four suffixes are stripped, so "resolve" and
  // "resolved" are one term apart. Known gap, kept because the measurements used this rule.
  assert.ok(tokens.includes('resolve'), tokens.join(','));
  assert.ok(tokens.includes('local'), tokens.join(','));
  assert.ok(tokens.includes('variable'), tokens.join(','));
});

test('tokenise: inflections fold together without a stemming library', () => {
  // "the calls were resolved" and "resolving calls" must land on the same terms, or a
  // record written in one tense is invisible to a prompt written in another.
  assert.deepEqual(tokenise('resolved resolving resolves'), ['resolv', 'resolv', 'resolv']);
  // Short words are left alone: "was" must not become "wa".
  assert.deepEqual(tokenise('was bus'), ['was', 'bus']);
});

test('termCounts: counts repeats and reports the length', () => {
  const { tf, length } = termCounts('cache cache miss');
  assert.equal(tf['cache'], 2);
  assert.equal(tf['miss'], 1);
  assert.equal(length, 3);
});
