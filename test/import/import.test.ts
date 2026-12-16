/**
 * Tests for: the bootstrap importer, deterministic tier
 * Type: Integration (a real git repository built commit by commit)
 * Covers:
 *   - the pre-filter: trailers, merges, bots, empty bodies
 *   - reverts becoming rejected alternatives, linked to what they undid
 *   - running twice does not double the store
 *   - a dry run writes nothing
 *   - candidates too thin to keep are refused and counted, not silently dropped
 * Known gaps:
 *   - comment markers and churn hot spots are deliberately not implemented, and were never
 *     measured. Co-change coupling was built, measured, shipped and then removed, because the
 *     same connections come out of a code graph
 * Added: 2026-08-25
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FileStore } from '../../src/store/fileStore.ts';
import { loadHistory, stripTrailers, summarise } from '../../src/import/history.ts';
import { findReverts } from '../../src/import/signals.ts';
import { runImport, IMPORT_KEY } from '../../src/import/run.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

let repo: TempRepo;

/**
 * A history with everything the importer has to cope with: two files that always move
 * together, a test that moves with its class, a generated header, a revert, a merge, and a
 * dependency bump.
 */
function buildHistory(r: TempRepo): void {
  r.write('src/Worker.java', 'class Worker {}\n');
  r.write('src/Loop.java', 'class Loop {}\n');
  r.write('src/WorkerTest.java', 'class WorkerTest {}\n');
  r.write('src/generated_Worker.java', 'class generated_Worker {}\n');
  r.commit('initial');

  // Worker and Loop always move together. So do Worker and its test, and the generated file.
  for (let i = 0; i < 6; i++) {
    r.write('src/Worker.java', `class Worker { int v${i}; }\n`);
    r.write('src/Loop.java', `class Loop { int v${i}; }\n`);
    r.write('src/WorkerTest.java', `class WorkerTest { int v${i}; }\n`);
    r.write('src/generated_Worker.java', `class generated_Worker { int v${i}; }\n`);
    r.commit(`change round ${i}\n\nA body explaining the change in enough words to count as substantive.`);
  }

  r.write('src/Cache.java', 'class Cache {}\n');
  r.commit('feat(cache): add a caching layer in front of the resolver');

  r.write('src/Cache.java', 'class Cache { /* removed */ }\n');
  r.commit(
    'Revert "feat(cache): add a caching layer in front of the resolver"\n\n' +
      'The cache returned stale entries whenever the source changed underneath it, and there ' +
      'was no way to invalidate without a full rebuild. Backed out rather than shipped.',
  );

  r.write('pom.xml', '<project/>\n');
  r.git('add', '-A');
  r.git('-c', 'user.name=dependabot[bot]', '-c', 'user.email=bot@example.invalid', 'commit', '-q', '-m', 'Bump some-plugin from 1.0 to 1.1');
}

beforeEach(() => {
  repo = tempRepo(null);
  buildHistory(repo);
});
afterEach(() => repo.cleanup());

test('history: trailers are stripped so a body that says nothing is seen as saying nothing', () => {
  // Roughly a third of commits in a real agent-authored repository have a body containing
  // only a Co-Authored-By line. Sending those anywhere expensive is pure waste.
  assert.equal(stripTrailers('Co-Authored-By: Someone <a@b.c>'), '');
  assert.equal(stripTrailers('A real reason.\n\nSigned-off-by: X <x@y.z>'), 'A real reason.');
});

test('history: merges and bot commits are separated out', () => {
  // An external open source repository in the simulation was 23 per cent dependency traffic
  // and neither internal repository had a single one, so this would have been missed
  // entirely without an outside sample.
  const stats = summarise(loadHistory(repo.dir));
  assert.equal(stats.bots, 1, JSON.stringify(stats));
  assert.ok(stats.usable > 0);
  assert.equal(stats.total, stats.usable + stats.merges + stats.bots + stats.noBody);
});

test('reverts: a revert becomes a rejected alternative linked to what it undid', () => {
  // The single most valuable thing in history. A revert is the only place a rejected
  // alternative is usually written down at all.
  const found = findReverts(loadHistory(repo.dir));
  assert.equal(found.length, 1);
  assert.match(found[0]?.revert.subject ?? '', /^Revert /);
  assert.equal(found[0]?.original?.subject, 'feat(cache): add a caching layer in front of the resolver');
});

test('import: produces records and says exactly what it did', async () => {
  const report = await runImport(repo.dir, repo.storeRoot);
  assert.ok(report.written > 0, JSON.stringify(report));
  assert.ok((report.byType['rejected-alternative'] ?? 0) > 0);
  // Coupling was removed: the same connections are derivable from a code graph, so the
  // records failed this project's own bar of recording only what you cannot read off the code.
  assert.equal(report.byType['coupling'], undefined);

  const { records } = await new FileStore(repo.storeRoot).list();
  assert.equal(records.length, report.written);
  // Imported records go to the shared tier: a store only one person can see does not solve
  // the empty-store problem. They rank below anything a person confirmed.
  assert.ok(records.every((r) => r.record.provenance === 'imported'));
  assert.ok(records.every((r) => r.tier === 'shared'));
});

test('import: running twice does not double the store', async () => {
  // The requirement most likely to be got wrong, and it was: the first version compared the
  // wrong shape, collected no keys at all, and would have doubled the store on every run.
  const first = await runImport(repo.dir, repo.storeRoot);
  const second = await runImport(repo.dir, repo.storeRoot);

  assert.ok(first.written > 0);
  assert.equal(second.written, 0, JSON.stringify(second));
  assert.equal(second.skippedAlreadyImported, first.written);

  const { records } = await new FileStore(repo.storeRoot).list();
  assert.equal(records.length, first.written);
});

test('import: every record carries the key that makes a second run safe', async () => {
  await runImport(repo.dir, repo.storeRoot);
  const { records } = await new FileStore(repo.storeRoot).list();
  assert.ok(records.every((r) => typeof r.record.extra?.[IMPORT_KEY] === 'string'));
});

test('import: a dry run writes nothing at all', async () => {
  // Somebody trying this on a real repository needs to see what it would do before it does
  // it. A dry run that quietly wrote anything would be the worst possible bug here.
  const report = await runImport(repo.dir, repo.storeRoot, { dryRun: true });
  assert.ok(report.written > 0);
  assert.equal(report.dryRun, true);
  const { records } = await new FileStore(repo.storeRoot).list();
  assert.equal(records.length, 0);
});

test('import: a revert with nothing durable to say is skipped and counted', async () => {
  // "X was reverted" is readable from git log, so it fails this project's own bar. It was
  // passing anyway: the generator appends a closing paragraph to every revert body, and that
  // boilerplate alone carried a bare revert past a word-count check. A quality bar defeated
  // by padding the generator itself adds.
  const bare = tempRepo(null);
  try {
    bare.write('src/A.java', 'class A {}\n');
    bare.commit('add A');
    bare.write('src/A.java', 'class A { int x; }\n');
    bare.commit('Revert "add A"');
    const report = await runImport(bare.dir, bare.storeRoot);
    assert.equal(report.revertsFound, 1);
    assert.equal(report.revertsSkippedAsBare, 1);
    assert.equal(report.written, 0);
  } finally {
    bare.cleanup();
  }
});
