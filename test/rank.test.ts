/**
 * Tests for: rank
 * Type: Unit
 * Covers:
 *   - ordering by type, then provenance, then anchor precision, then survival, then recency
 *   - budgets, and overflow reported rather than dropped
 * Known gaps:
 *   - no test of flow-based ranking; flows are not in this milestone
 * Added: 2026-08-16
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyBudget, compareForDisplay, type Rankable } from '../src/rank.ts';
import { emptySignals, type MemoryRecord, type Provenance } from '../src/record/types.ts';

function item(type: string, provenance: Provenance = 'derived', survival = 0, id = '01AAAAAAAAAAAAAAAAAAAAAAAA'): Rankable {
  const record: MemoryRecord = {
    id, type, scope: 'symbol', status: 'active', tier: 'shared', provenance,
    anchors: [{ repo: 'r', file: 'A.java', kind: 'method' }],
    signals: { ...emptySignals(), survival },
    created: '2026-01-01T00:00:00.000Z',
    body: 'why',
  };
  return { record, precision: 'symbol' };
}

test('rank: a landmine outranks a decision even when the decision is newer', () => {
  // The agent is about to edit this method. The thing that costs money if unknown is the
  // guard that looks removable, not a note explaining a design choice. Ranking by relevance
  // to the words in the query would get this backwards.
  const sorted = [item('decision', 'stated', 9, '01ZZZZZZZZZZZZZZZZZZZZZZZZ'), item('landmine', 'inferred')].sort(
    compareForDisplay,
  );
  assert.equal(sorted[0]?.record.type, 'landmine');
});

test('rank: within a type, something the user said outranks something an agent guessed', () => {
  const sorted = [item('constraint', 'inferred'), item('constraint', 'stated')].sort(compareForDisplay);
  assert.equal(sorted[0]?.record.provenance, 'stated');
});

test('rank: a symbol-level record outranks a file-level one', () => {
  // Both apply, but the one pointing at the exact method is more likely to be what matters.
  const symbolLevel: Rankable = { ...item('decision'), precision: 'symbol' };
  const fileLevel: Rankable = { ...item('decision'), precision: 'file' };
  assert.deepEqual([fileLevel, symbolLevel].sort(compareForDisplay)[0], symbolLevel);
});

test('rank: a record that has survived refactors outranks one that has not', () => {
  // Surviving the code being rewritten around it is evidence nobody could remove it.
  const sorted = [item('decision', 'derived', 0), item('decision', 'derived', 3)].sort(compareForDisplay);
  assert.equal(sorted[0]?.record.signals.survival, 3);
});

test('rank: an unknown custom type sorts as a decision rather than vanishing', () => {
  // A team's own taxonomy must not be silently ranked last or dropped.
  const sorted = [item('compliance-note'), item('assumption')].sort(compareForDisplay);
  assert.equal(sorted[0]?.record.type, 'compliance-note');
});

test('budget: overflow is counted, never silently dropped', () => {
  // Truncating without saying so reads as "there was nothing else", which the reader cannot
  // detect and would act on.
  const { shown, withheld } = applyBudget([1, 2, 3, 4, 5, 6, 7], 'set');
  assert.equal(shown.length, 3);
  assert.equal(withheld, 4);
});

test('budget: a caller can raise the limit deliberately', () => {
  const { shown, withheld } = applyBudget([1, 2, 3, 4, 5, 6, 7], 'set', 10);
  assert.equal(shown.length, 7);
  assert.equal(withheld, 0);
});
