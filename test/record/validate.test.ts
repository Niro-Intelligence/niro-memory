/**
 * Tests for: record/validate
 * Type: Unit
 * Covers:
 *   - required fields, closed sets, ULID shape
 *   - the stated-needs-a-quote rule
 *   - thin-record rejection
 *   - the evidence bar applying to the shared tier only
 *   - every anchor carrying a file, including symbol anchors
 * Known gaps:
 *   - cannot judge whether prose is meaningful, so filler still passes; known limit, UC-03
 * Added: 2026-08-15
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateRecord } from '../../src/record/validate.ts';
import { emptySignals, type MemoryRecord } from '../../src/record/types.ts';
import { ulid } from '../../src/store/ulid.ts';

const GOOD_BODY =
  'The second pass over unchanged files is not redundant. Checking out an older commit ' +
  'restores the original timestamp, so the gate never sees the file as changed.';

function record(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: ulid(),
    type: 'landmine',
    scope: 'symbol',
    status: 'active',
    tier: 'shared',
    provenance: 'derived',
    anchors: [{ repo: 'r', file: 'src/A.java', kind: 'method', symbol: 'A.b(C)', symbol_key: 'A.b' }],
    evidence: [{ kind: 'commit', ref: 'abc1234', verified: true }],
    signals: emptySignals(),
    created: '2026-08-15T00:00:00.000Z',
    body: GOOD_BODY,
    ...overrides,
  };
}

const fields = (result: ReturnType<typeof validateRecord>) => result.errors.map((e) => e.field);

test('validate: a well-formed record passes', () => {
  // The baseline. If this ever goes red, every other assertion here is meaningless.
  assert.equal(validateRecord(record()).ok, true);
});

test('validate: claiming "stated" without a quote is refused', () => {
  // An agent decides the user "basically said" something and marks it as the highest trust
  // level. Without the verbatim quote the claim cannot be checked by anyone later, so the
  // whole trust model collapses. This rule is what makes `stated` self-evidencing.
  const result = validateRecord(record({ provenance: 'stated' }));
  assert.equal(result.ok, false);
  assert.ok(fields(result).includes('quote'));
  assert.match(result.errors[0]?.message ?? '', /verbatim/);
});

test('validate: "stated" with a real quote passes', () => {
  const result = validateRecord(
    record({ provenance: 'stated', quote: 'Do not widen the timestamp window.' }),
  );
  assert.equal(result.ok, true);
});

test('validate: a quote of one or two words is not a quote', () => {
  // Guards the obvious way round the rule: quoting the word "no" and calling it stated.
  assert.equal(validateRecord(record({ provenance: 'stated', quote: 'yes' })).ok, false);
});

test('validate: "refactored for clarity" is refused', () => {
  // The exact failure that makes a memory store worse than no store. This body is readable
  // straight off the diff, and a store full of them degrades every future search.
  const result = validateRecord(record({ type: 'decision', body: 'Refactored ParseCoordinator for clarity' }));
  assert.equal(result.ok, false);
  assert.ok(fields(result).includes('body'));
});

test('validate: a shared decision with nothing backing it is refused', () => {
  // Somebody asserts a reason to the whole team with no commit, no test, no rejected
  // alternative, and without the user having said it. Shared claims have to show their work.
  const result = validateRecord(record({ type: 'decision', evidence: [], provenance: 'inferred' }));
  assert.equal(result.ok, false);
  assert.ok(fields(result).includes('evidence'));
});

test('validate: the same record is allowed in the local tier', () => {
  // The local tier is where an agent puts a speculative note without pushing it at the team.
  // Applying the shared bar here made every inferred decision unrecordable, which removed
  // the reason the tier exists. Found by end-to-end testing, and locked here.
  const result = validateRecord(record({ type: 'decision', evidence: [], provenance: 'inferred', tier: 'local' }));
  assert.equal(result.ok, true);
});

test('validate: a rejected alternative written in the body counts as backing', () => {
  // "We tried X, it failed" is itself the evidence. Requiring a commit as well would push
  // agents to invent one.
  const result = validateRecord(
    record({
      type: 'decision',
      evidence: [],
      provenance: 'inferred',
      body: `${GOOD_BODY}\n\nRejected: widening the window, which re-parses the whole repository.`,
    }),
  );
  assert.equal(result.ok, true);
});

test('validate: a symbol anchor without a file is refused', () => {
  // The file is what lets a record fall back instead of vanishing when a symbol is deleted.
  // A symbol-only anchor is a record that will one day disappear silently.
  const result = validateRecord(
    record({ anchors: [{ repo: 'r', file: '', kind: 'method', symbol: 'A.b()', symbol_key: 'A.b' }] }),
  );
  assert.equal(result.ok, false);
  assert.ok(fields(result).some((f) => f.endsWith('.file')));
});

test('validate: a symbol without its derived key is refused', () => {
  // Without symbol_key the step-two fallback cannot run, so adding a parameter would report
  // the symbol as gone rather than as a changed signature.
  const result = validateRecord(record({ anchors: [{ repo: 'r', file: 'src/A.java', kind: 'method', symbol: 'A.b(C)' }] }));
  assert.equal(result.ok, false);
  assert.ok(fields(result).some((f) => f.endsWith('.symbol_key')));
});

test('validate: no anchors at all is refused', () => {
  // A record anchored to nothing can never be retrieved, so writing it is pure noise.
  assert.equal(validateRecord(record({ anchors: [] })).ok, false);
});

test('validate: closed sets are enforced', () => {
  const result = validateRecord(record({ scope: 'galaxy' as never, tier: 'cloud' as never }));
  assert.equal(result.ok, false);
  assert.ok(fields(result).includes('scope'));
  assert.ok(fields(result).includes('tier'));
});

test('validate: an unknown type warns but does not block', () => {
  // Custom types are allowed by configuration. An unknown one ranks as `decision` rather
  // than being thrown away, because a team's own taxonomy is not an error.
  const result = validateRecord(record({ type: 'compliance-note', evidence: [{ kind: 'commit', ref: 'a1', verified: true }] }));
  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0]?.field, 'type');
});

test('validate: a malformed id is refused', () => {
  assert.equal(validateRecord(record({ id: 'record-1' })).ok, false);
});
