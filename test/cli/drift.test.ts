/**
 * Tests for: cli/drift
 * Type: Integration (real git repository)
 * Covers:
 *   - marking a record whose anchors stopped resolving
 *   - clearing the flag when they resolve again
 *   - never repairing and never prompting
 *   - only looking at records touched by the last commit, unless --all
 *   - superseded records left alone
 * Known gaps:
 *   - a signature change inside the file is not detectable without a parser, so it is not
 *     marked. Stated in the design rather than pretended otherwise
 * Added: 2026-08-16
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FileStore } from '../../src/store/fileStore.ts';
import { recordDecision } from '../../src/tools/recordDecision.ts';
import { runDrift } from '../../src/cli/drift.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

const FILE = 'src/main/java/com/example/ParseCoordinator.java';
const SYMBOL = 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)';
const ORIGINAL =
  'package com.example;\n\npublic class ParseCoordinator {\n    public void parseChangedFiles(BuildContext ctx) {}\n}\n';
const BODY =
  'The second pass is not redundant. Checking out an older commit restores the original ' +
  'timestamp, so the gate never sees the file as changed.';

let repo: TempRepo;
let store: FileStore;

beforeEach(async () => {
  repo = tempRepo('tiny-java');
  repo.write(FILE, ORIGINAL);
  const head = repo.commit('add parse coordinator');
  store = new FileStore(repo.storeRoot);
  const result = await recordDecision(
    store,
    {
      type: 'landmine',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: SYMBOL, kind: 'method' }],
      evidence: [{ kind: 'commit', ref: head }],
      body: BODY,
    },
    { repoRoot: repo.dir },
  );
  assert.equal(result.ok, true, result.text);
});
afterEach(() => repo.cleanup());

async function onlyRecord() {
  const { records } = await store.list();
  assert.equal(records.length, 1);
  return records[0]!.record;
}

test('drift: renaming the method marks the record, and nobody is asked anything', async () => {
  // The rename lands in a commit. The person who did it never hears about this record; they
  // did not sign up to maintain somebody else's note. The flag is set and that is all.
  repo.write(FILE, ORIGINAL.replace('parseChangedFiles', 'parseImpactedFiles'));
  repo.commit('rename the method');

  const report = await runDrift(repo.dir, repo.storeRoot);
  assert.equal(report.markedDrifted, 1);
  const record = await onlyRecord();
  assert.equal(record.status, 'drifted');
  assert.ok((record.revisions ?? []).some((r) => r.to === 'drifted' && r.by === 'automatic'));
});

test('drift: the symbol is never repaired, only flagged', async () => {
  // Repair belongs to whichever agent is next in that file with the context loaded. A
  // batch job guessing at a new name would write a wrong anchor nobody reviewed.
  repo.write(FILE, ORIGINAL.replace('parseChangedFiles', 'parseImpactedFiles'));
  repo.commit('rename the method');
  await runDrift(repo.dir, repo.storeRoot);
  assert.equal((await onlyRecord()).anchors[0]?.symbol, SYMBOL);
});

test('drift: reverting the rename clears the flag again', async () => {
  // Somebody backs the change out. Continuing to claim a problem that is gone would train
  // people to ignore the flag.
  repo.write(FILE, ORIGINAL.replace('parseChangedFiles', 'parseImpactedFiles'));
  repo.commit('rename the method');
  await runDrift(repo.dir, repo.storeRoot);
  assert.equal((await onlyRecord()).status, 'drifted');

  repo.write(FILE, ORIGINAL);
  repo.commit('put it back');
  const report = await runDrift(repo.dir, repo.storeRoot);
  assert.equal(report.clearedDrifted, 1);
  assert.equal((await onlyRecord()).status, 'active');
});

test('drift: a commit touching unrelated files does not re-check every record', async () => {
  // On a large store this runs after every commit. Checking everything each time would make
  // committing slow enough that somebody removes the hook.
  repo.write('README.md', 'unrelated\n');
  repo.commit('docs only');
  const report = await runDrift(repo.dir, repo.storeRoot);
  assert.equal(report.checked, 0);
});

test('drift: --all checks everything regardless of what the commit touched', async () => {
  repo.write('README.md', 'unrelated\n');
  repo.commit('docs only');
  const report = await runDrift(repo.dir, repo.storeRoot, { all: true });
  assert.equal(report.checked, 1);
});

test('drift: a superseded record is left alone', async () => {
  // It is kept for history. Marking it drifted would be noise about a record nobody is
  // expected to act on.
  const record = await onlyRecord();
  await store.write({ ...record, status: 'superseded' });
  repo.write(FILE, ORIGINAL.replace('parseChangedFiles', 'parseImpactedFiles'));
  repo.commit('rename the method');
  const report = await runDrift(repo.dir, repo.storeRoot, { all: true });
  assert.equal(report.checked, 0);
  assert.equal((await onlyRecord()).status, 'superseded');
});
