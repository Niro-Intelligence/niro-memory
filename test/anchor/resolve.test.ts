/**
 * Tests for: anchor/resolve
 * Type: Integration (real files)
 * Covers:
 *   - matching a query against a record: exact, changed signature, file only, no match
 *   - checking a record against the working tree
 * Known gaps:
 *   - a text search cannot detect that a signature changed in the FILE, only that the name
 *     is still there. Stated in the result type rather than glossed over.
 * Added: 2026-08-16
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRecord, hasDrifted, matchRecord } from '../../src/anchor/resolve.ts';
import { emptySignals, type MemoryRecord } from '../../src/record/types.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

const FILE = 'src/main/java/com/example/ParseCoordinator.java';

function record(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: '01AAAAAAAAAAAAAAAAAAAAAAAA', type: 'landmine', scope: 'symbol', status: 'active',
    tier: 'shared', provenance: 'derived',
    anchors: [{
      repo: 'fx', file: FILE, kind: 'method',
      symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)',
      symbol_key: 'com.example.ParseCoordinator.parseChangedFiles',
    }],
    signals: emptySignals(), created: '2026-01-01T00:00:00.000Z', body: 'why',
    ...overrides,
  };
}

let repo: TempRepo;
before(() => { repo = tempRepo('tiny-java'); });
after(() => repo.cleanup());

test('match: asking about the exact method finds it', () => {
  assert.equal(
    matchRecord(record(), { file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)' }),
    'exact',
  );
});

test('match: a parameter added since the record was written still matches', () => {
  // Somebody adds `Set<String> only`. It is the same method doing the same job, so the
  // record must come back. Without the key fallback the agent would be told nothing is
  // known and would walk into whatever the record was warning about.
  assert.equal(
    matchRecord(record(), { file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext,Set)' }),
    'signature-changed',
  );
});

test('match: a different method in the same file still returns the file-level connection', () => {
  // Asking about a neighbour is weak evidence, but a landmine one method away is often
  // exactly what you need. It ranks below an exact hit rather than being discarded.
  assert.equal(
    matchRecord(record(), { file: FILE, symbol: 'com.example.ParseCoordinator.somethingElse()' }),
    'file-only',
  );
});

test('match: a record about another file is not returned', () => {
  assert.equal(matchRecord(record(), { file: 'src/Other.java', symbol: 'a.B.c()' }), 'none');
});

test('match: asking about a file alone returns everything anchored to it', () => {
  assert.equal(matchRecord(record(), { file: FILE }), 'file-only');
});

test('check: a record whose symbol is still there is not drifted', () => {
  const checks = checkRecord(repo.dir, record());
  assert.equal(checks[0]?.state, 'present');
  assert.equal(hasDrifted(checks), false);
});

test('check: a record whose symbol has gone is drifted, and says which one', () => {
  // The rename lands. The record is not lost, it is flagged, and the flag names the symbol
  // so the next agent in that file knows what to look for.
  const gone = record({
    anchors: [{ repo: 'fx', file: FILE, kind: 'method', symbol: 'com.example.ParseCoordinator.vanished()', symbol_key: 'com.example.ParseCoordinator.vanished' }],
  });
  const checks = checkRecord(repo.dir, gone);
  assert.equal(checks[0]?.state, 'symbol-gone');
  assert.equal(hasDrifted(checks), true);
});

test('check: a record survives if any one of its anchors still resolves', () => {
  // One decision often points at several places. Losing one of them does not make the
  // reasoning wrong, so the record stays active.
  const mixed = record({
    anchors: [
      { repo: 'fx', file: FILE, kind: 'method', symbol: 'com.example.ParseCoordinator.vanished()', symbol_key: 'com.example.ParseCoordinator.vanished' },
      { repo: 'fx', file: FILE, kind: 'method', symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)', symbol_key: 'com.example.ParseCoordinator.parseChangedFiles' },
    ],
  });
  assert.equal(hasDrifted(checkRecord(repo.dir, mixed)), false);
});

test('check: a deleted file is reported as such, not as a missing symbol', () => {
  const missing = record({ anchors: [{ repo: 'fx', file: 'src/Gone.java', kind: 'file' }] });
  assert.equal(checkRecord(repo.dir, missing)[0]?.state, 'file-missing');
});
