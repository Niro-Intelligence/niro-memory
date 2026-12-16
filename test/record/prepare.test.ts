/**
 * Tests for: record/prepare (the whole write pipeline)
 * Type: Integration (real files, real git)
 * Covers:
 *   - normalising, verification, evidence checking, promotion and validation together
 *   - a downgraded anchor widening the scope
 *   - every change to the input being reported, never silent
 *   - working with no git repository at all
 * Known gaps:
 *   - configurable redaction patterns are not exercised here; see redact.test.ts
 * Added: 2026-08-15
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { prepareRecord } from '../../src/record/prepare.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

const FILE = 'src/main/java/com/example/ParseCoordinator.java';
const BODY =
  'The second pass over unchanged files is not redundant. A checkout of an older commit ' +
  'restores the original timestamp, so the gate never sees the file as changed.';

let repo: TempRepo;
let head: string;

before(() => {
  repo = tempRepo('tiny-java');
  head = repo.commit('add parse coordinator');
});
after(() => repo.cleanup());

test('prepare: a good record is normalised, verified, promoted and passes', () => {
  // The ordinary path. An agent finishes a non-obvious fix and records why, citing the
  // commit it just made. Everything downstream depends on this producing a shared record.
  const { record, validation, notes } = prepareRecord(
    {
      type: 'landmine',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: 'com.example.ParseCoordinator#parseChangedFiles( BuildContext )' }],
      evidence: [{ kind: 'commit', ref: head }],
      body: BODY,
    },
    { repoRoot: repo.dir },
  );
  assert.equal(validation.ok, true);
  assert.equal(record.tier, 'shared');
  assert.equal(record.anchors[0]?.symbol, 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)');
  assert.equal(record.anchors[0]?.symbol_key, 'com.example.ParseCoordinator.parseChangedFiles');
  assert.equal(record.anchors[0]?.commit, head);
  assert.ok(notes.some((n) => n.includes('normalised')), notes.join(' | '));
});

test('prepare: a symbol that does not exist downgrades the anchor and widens the scope', () => {
  // The agent misremembers the method name. The record is still worth keeping, so it is
  // kept at file level rather than refused. The scope must widen with it, otherwise the
  // record claims to be about a symbol it no longer points at.
  const { record, validation, notes } = prepareRecord(
    {
      type: 'landmine',
      scope: 'symbol',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFile(BuildContext)' }],
      evidence: [{ kind: 'commit', ref: head }],
      body: BODY,
    },
    { repoRoot: repo.dir },
  );
  assert.equal(validation.ok, true);
  assert.equal(record.anchors[0]?.unverified, true);
  assert.equal(record.anchors[0]?.kind, 'file');
  assert.equal(record.scope, 'file');
  assert.ok(notes.some((n) => n.includes('downgraded')));
  assert.ok(notes.some((n) => n.includes('scope widened')));
});

test('prepare: an invented commit demotes the record to the local tier', () => {
  // Without this an agent could promote its own reading of the code to the whole team by
  // typing any plausible hash. It is demoted rather than refused, and the demotion is
  // reported so nobody is surprised by where the record ended up.
  const { record, notes } = prepareRecord(
    {
      type: 'decision',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE }],
      evidence: [{ kind: 'commit', ref: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' }],
      body: `${BODY} Rejected: widening the window.`,
    },
    { repoRoot: repo.dir },
  );
  assert.equal(record.tier, 'local');
  assert.equal(record.provenance, 'inferred');
  assert.ok(notes.some((n) => n.includes('demoted')));
});

test('prepare: a secret in the prose never reaches the record', () => {
  // The record is about to be written into a git repository. Redaction runs before the file
  // exists, not as a later sweep, because a sweep runs after the commit that leaked it.
  const { record, notes } = prepareRecord(
    {
      type: 'decision',
      provenance: 'inferred',
      anchors: [{ repo: 'fx', file: FILE }],
      body: `${BODY} The old value was ghp_AAAABBBBCCCCDDDDEEEEFFFF and must not recur.`,
    },
    { repoRoot: repo.dir },
  );
  assert.ok(!record.body.includes('ghp_AAAABBBB'));
  assert.ok(notes.some((n) => n.includes('redacted')));
});

test('prepare: a created revision is stamped so history starts at the beginning', () => {
  const { record } = prepareRecord(
    {
      type: 'coupling',
      provenance: 'inferred',
      anchors: [{ repo: 'fx', file: FILE }],
      body: BODY,
    },
    { repoRoot: repo.dir, now: () => '2026-08-15T12:00:00.000Z' },
  );
  assert.equal(record.created, '2026-08-15T12:00:00.000Z');
  assert.deepEqual(record.revisions, [{ at: '2026-08-15T12:00:00.000Z', kind: 'created', by: 'agent' }]);
});

test('prepare: everything still works in a folder with no git at all', () => {
  // Somebody tries the tool in a scratch directory, or on a codebase not under version
  // control. Recording must work; only the features that genuinely need git switch off.
  const plain = tempRepo('tiny-java', { git: false });
  try {
    const { record, validation } = prepareRecord(
      {
        type: 'landmine',
        provenance: 'inferred',
        anchors: [{ repo: 'fx', file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)' }],
        body: BODY,
      },
      { repoRoot: plain.dir },
    );
    assert.equal(validation.ok, true);
    assert.equal(record.anchors[0]?.commit, undefined);
    assert.equal(record.anchors[0]?.unverified, undefined);
  } finally {
    plain.cleanup();
  }
});
