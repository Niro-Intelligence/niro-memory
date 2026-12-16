/**
 * Tests for: anchor/verify
 * Type: Integration (real files, real git)
 * Covers:
 *   - symbol found and not found in the claimed file
 *   - missing file
 *   - commit evidence against a real repository
 *   - test evidence found only under test paths
 *   - downgrade keeps the symbol string
 * Known gaps:
 *   - the search is word-boundary only, so a common leaf such as `run` can match anywhere.
 *     It is a guard against invention, not a proof of correctness. Design 7.4 says so.
 * Added: 2026-08-15
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { downgradeAnchor, verifyAnchor, verifyEvidence } from '../../src/anchor/verify.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

const FILE = 'src/main/java/com/example/ParseCoordinator.java';
let repo: TempRepo;
let head: string;

before(() => {
  repo = tempRepo('tiny-java');
  head = repo.commit('add parse coordinator');
});
after(() => repo.cleanup());

test('verify: a symbol that is really in the file passes', () => {
  const result = verifyAnchor(repo.dir, {
    repo: 'fx', file: FILE, kind: 'method',
    symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)',
    symbol_key: 'com.example.ParseCoordinator.parseChangedFiles',
  });
  assert.deepEqual(result, { verified: true });
});

test('verify: a misremembered method name is caught on write', () => {
  // The agent writes `parseChangedFile`, singular, because it half-remembered the name.
  // Catching that now costs one file read. Catching it in six months costs a record that
  // points at nothing and quietly stops being retrieved.
  const result = verifyAnchor(repo.dir, {
    repo: 'fx', file: FILE, kind: 'method',
    symbol: 'com.example.ParseCoordinator.parseChangedFile(BuildContext)',
    symbol_key: 'com.example.ParseCoordinator.parseChangedFile',
  });
  assert.deepEqual(result, { verified: false, reason: 'symbol-not-found' });
});

test('verify: a file that does not exist is reported as such', () => {
  const result = verifyAnchor(repo.dir, { repo: 'fx', file: 'src/Nope.java', kind: 'file' });
  assert.deepEqual(result, { verified: false, reason: 'file-missing' });
});

test('verify: an anchor with no symbol only needs its file to exist', () => {
  // Config keys, YAML blocks and whole-file records are anchored without a symbol. Requiring
  // one would make them impossible to record.
  assert.deepEqual(verifyAnchor(repo.dir, { repo: 'fx', file: 'application.yml', kind: 'config-key' }), {
    verified: true,
  });
});

test('verify: downgrading keeps the symbol so a human and a later repair can use it', () => {
  // The record is kept at file level rather than thrown away. Throwing it away loses the
  // reasoning; keeping the symbol string gives the next agent something to repair from.
  const downgraded = downgradeAnchor({
    repo: 'fx', file: FILE, kind: 'method', symbol: 'com.example.A.b(C)', symbol_key: 'com.example.A.b',
  });
  assert.equal(downgraded.kind, 'file');
  assert.equal(downgraded.unverified, true);
  assert.equal(downgraded.symbol, 'com.example.A.b(C)');
});

test('verify: a real commit verifies and an invented one does not', () => {
  // This is what stops an agent promoting its own guess to the shared tier by typing a
  // plausible-looking hash.
  assert.equal(verifyEvidence(repo.dir, { kind: 'commit', ref: head }), true);
  assert.equal(verifyEvidence(repo.dir, { kind: 'commit', ref: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' }), false);
});

test('verify: a test reference is found under a test path', () => {
  const found = verifyEvidence(repo.dir, {
    kind: 'test', ref: 'ParseCoordinatorTest#revertedFileWithOlderMtime_isStillReparsed',
  });
  assert.equal(found, true);
});

test('verify: a method that exists only in production code is not accepted as a test', () => {
  // `parseChangedFiles` is in the main source tree. Accepting it as test evidence would let
  // any method name masquerade as a passing test.
  assert.equal(verifyEvidence(repo.dir, { kind: 'test', ref: 'parseChangedFiles' }), false);
});

test('verify: evidence that cannot be checked locally does not count as verified', () => {
  // An incident id or a pull request number may be perfectly real. Unverifiable is not the
  // same as false, but it cannot promote a record on its own.
  assert.equal(verifyEvidence(repo.dir, { kind: 'incident', ref: 'INC-342' }), false);
  assert.equal(verifyEvidence(repo.dir, { kind: 'pr', ref: '#128' }), false);
});
