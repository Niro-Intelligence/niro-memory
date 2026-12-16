/**
 * Tests for: retrieval/objective, retrieval/corpus, retrieval/shown
 * Type: Integration (real files, real store, isolated home directory)
 * Covers:
 *   - UC-27 a record anchored elsewhere comes back for a discussion about its topic
 *   - UC-29 a misstep comes back, labelled as one
 *   - UC-30 silence when nothing is relevant
 *   - UC-31 an excluded id is not shown; the shown set round-trips and is pruned by age
 *   - the token cache is reused when nothing changed and refreshed when a file changes
 *   - UC-34 a large store still answers, and the warm path is far faster than the cold one
 * Known gaps:
 *   - the thresholds are asserted by behaviour on planted data; their values come from the
 *     measurement in docs/usecases/recall-during-discussion.md, not from this suite
 * Added: 2026-09-08
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore } from '../../src/store/fileStore.ts';
import { MisstepStore } from '../../src/misstep/store.ts';
import { emptySignals, type MemoryRecord } from '../../src/record/types.ts';
import { ulid } from '../../src/store/ulid.ts';
import { keywordCachePath } from '../../src/retrieval/corpus.ts';
import { SPIKE_Z, absThreshold, renderObjectiveHits, searchByObjective } from '../../src/retrieval/objective.ts';
import { loadShown, pruneSessions, saveShown } from '../../src/retrieval/shown.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

let repo: TempRepo;
let store: FileStore;
let home: string;
let missteps: MisstepStore;
let env: NodeJS.ProcessEnv;

function record(type: string, file: string, body: string): MemoryRecord {
  return {
    id: ulid(),
    type,
    scope: 'file',
    status: 'active',
    tier: 'shared',
    provenance: 'derived',
    anchors: [{ repo: 'fx', file, kind: 'file' }],
    signals: emptySignals(),
    created: new Date().toISOString(),
    body,
  };
}

/** FX-8: the planted entries and five fillers on unrelated topics. */
async function plantDiscussionStore(): Promise<{ coupling: string; landmine: string; stale: string }> {
  const coupling = record(
    'rejected-alternative',
    'src/import/signals.ts',
    'Co-change coupling was built into the importer, measured, shipped, and then removed. Do not add it back without a new argument: the same connections are derivable from a code graph.',
  );
  coupling.anchors.push({ repo: 'fx', file: 'src/import/run.ts', kind: 'file' });
  const landmine = record(
    'landmine',
    'src/parse/Coordinator.ts',
    'The second pass over unchanged files is not redundant. Checking out an older commit restores the original timestamp, so the gate never sees the reverted file as changed.',
  );
  await store.write(coupling);
  await store.write(landmine);
  await store.write(record('decision', 'src/billing/Invoice.ts', 'Invoices are generated monthly and the currency comes from the customer record, never from the browser locale, after a Swiss customer was billed in euros.'));
  await store.write(record('decision', 'src/auth/Session.ts', 'Sessions expire after twelve hours because an issued token cannot be revoked, and a stolen token must die on its own within a working day.'));
  await store.write(record('decision', 'src/log/Logger.ts', 'Log lines carry ids and never content, because the log ships to a third party and a customer name in it would be a breach.'));
  await store.write(record('decision', 'src/ui/Theme.ts', 'The theme is read from the operating system once at start and not watched, because watching it caused a flicker on every focus change.'));
  await store.write(record('decision', 'src/api/Pager.ts', 'Pages are keyed by cursor rather than offset, because offsets skipped rows while the table was being written to.'));
  const staleId = ulid();
  await missteps.write({
    id: staleId,
    at: new Date().toISOString(),
    category: 'stale-source-trusted',
    context: 'Merging a fix to main across four repositories and pushing so the user could deploy. Reported every branch level with its remote.',
    claim: 'All local main branches equal origin/main, zero ahead and zero behind, in every repository.',
    basis: 'git rev-list --left-right --count main...origin/main printed 0/0 for each, but fetch had only run in one repository.',
    reality: 'Three of the four remote-tracking refs were days old. After git fetch, two repositories were behind.',
    surfaced_by: 'runtime-failure',
    cost: 'minutes',
    would_have_caught_it: 'Run git fetch in every repository before comparing against origin, or compare with git ls-remote.',
    evidence: ['4 repositories, 1 fetched, 2 behind after fetching'],
  });
  return { coupling: coupling.id, landmine: landmine.id, stale: staleId };
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'niro-memory-home-'));
  env = { ...process.env, NIRO_MEMORY_HOME: home };
  repo = tempRepo('tiny-java');
  store = new FileStore(repo.storeRoot);
  missteps = new MisstepStore(join(home, 'missteps'));
});
afterEach(() => {
  repo.cleanup();
  rmSync(home, { recursive: true, force: true });
});

function search(query: string, exclude?: (id: string) => boolean) {
  return searchByObjective({
    query,
    storeRoots: [repo.storeRoot],
    misstepDir: missteps.root,
    env,
    ...(exclude === undefined ? {} : { exclude }),
  });
}

test('objective: a record anchored to files the session never opened comes back for its topic (UC-27)', async () => {
  // A user says "add co-change coupling detection to the importer" in a session that has not
  // touched signals.ts or run.ts. The rejected alternative anchored to those two files must
  // be shown, the five fillers must not, and the rendering carries the id for follow-up.
  const ids = await plantDiscussionStore();
  const result = search('I want to add co-change coupling detection to the importer so that files which always change together get a coupling record');
  assert.ok(result.hits.length >= 1 && result.hits.length <= 3, `hits ${result.hits.length}`);
  assert.equal(result.hits[0]?.doc.id, ids.coupling);
  assert.ok(!result.hits.some((h) => h.doc.path.includes('Invoice')), 'a filler was shown');
  const text = renderObjectiveHits(result.hits);
  assert.match(text, /^\[rejected-alternative\] Co-change coupling/m);
  assert.match(text, new RegExp(`signals\\.ts · ${ids.coupling}`));
  // One line per note, and never the body: the "Rejected:" reasoning stays behind the id.
  assert.equal(text.split('\n').length, result.hits.length);
  assert.doesNotMatch(text, /derivable from a code graph/);
});

test('objective: a misstep is found and labelled as a misstep, never as a decision (UC-29)', async () => {
  // A user is about to merge and push across several repositories. The misstep about the
  // stale remote must come back, marked as what somebody got wrong, with the line that says
  // what would have caught it.
  const ids = await plantDiscussionStore();
  const result = search('merge the fix to main across all four repositories and push so I can deploy from main');
  assert.ok(result.hits.some((h) => h.doc.id === ids.stale), renderObjectiveHits(result.hits) || 'no hits');
  const text = renderObjectiveHits(result.hits);
  assert.match(text, new RegExp(`^\\[misstep\\] All local main branches equal origin/main.* · stale-source-trusted · ${ids.stale}$`, 'm'));
  assert.doesNotMatch(text, /\[decision\].*origin\/main/);
});

test('objective: silence when nothing in the store is about the prompt (UC-30)', async () => {
  // "Add dark mode to the settings page" shares a few ordinary words with the fillers and
  // nothing else. The right answer is nothing at all, not the least-bad match.
  await plantDiscussionStore();
  const result = search('add dark mode to the settings page');
  assert.deepEqual(result.hits, []);
  assert.ok(result.candidates >= 0);
  assert.equal(renderObjectiveHits(result.hits), '');
});

test('objective: an excluded id is skipped and the next best is not promoted past the floor (UC-31)', async () => {
  // Once a record has been shown in a session it is not shown again. Excluding it must not
  // pull a weak match in to fill the gap.
  const ids = await plantDiscussionStore();
  const first = search('add co-change coupling detection to the importer');
  assert.equal(first.hits[0]?.doc.id, ids.coupling);
  const second = search('add co-change coupling detection to the importer', (id) => id === ids.coupling);
  assert.ok(!second.hits.some((h) => h.doc.id === ids.coupling));
  const floor = absThreshold(second.corpusSize);
  for (const hit of second.hits) assert.ok(hit.z >= SPIKE_Z && hit.score >= floor, `weak hit shown: ${hit.doc.id} z ${hit.z} score ${hit.score}`);
});

test('objective: a prompt that matches many notes moderately is silenced by the spike rule alone', async () => {
  // The independent verifier set the spike threshold to zero and every test stayed green, so
  // nothing locked the rule that doubles precision on real prompts. This does. Forty notes
  // each hold ten words from a pool of forty, so a prompt made of the whole pool matches all
  // forty at about the same score: a flat line, not a spike. The raw score clears the floor,
  // so with the spike rule switched off the notes are shown; with it on, nothing is.
  const pool = ['kestrel', 'basalt', 'lantern', 'marrow', 'quince', 'saffron', 'tundra', 'vellum', 'walrus', 'zephyr',
    'anvil', 'bramble', 'cobalt', 'dahlia', 'ember', 'fjord', 'gimbal', 'heron', 'ingot', 'juniper',
    'kelp', 'lichen', 'magnet', 'nettle', 'obsidian', 'pewter', 'quartz', 'ribbon', 'sable', 'thistle',
    'umber', 'velvet', 'willow', 'xenon', 'yarrow', 'zircon', 'amber', 'birch', 'cedar', 'dune'];
  for (let i = 0; i < 40; i++) {
    const words = Array.from({ length: 10 }, (_, k) => pool[(i + k * 4) % 40]).join(' ');
    await store.write(record('decision', `src/pool/Note${i}.ts`, `Note ${i} concerns ${words} and nothing else of any consequence to anybody reading it later.`));
  }
  const query = pool.join(' ');
  const flat = search(query);
  const unguarded = searchByObjective({ query, storeRoots: [repo.storeRoot], misstepDir: missteps.root, env, spikeZ: 0 });
  assert.ok(unguarded.hits.length > 0, 'the raw floor alone should have let these through');
  assert.ok((unguarded.hits[0]?.score ?? 0) >= absThreshold(unguarded.corpusSize), `raw floor not cleared: ${unguarded.hits[0]?.score}`);
  assert.ok((unguarded.hits[0]?.z ?? 99) < SPIKE_Z, `expected a flat line, got z ${unguarded.hits[0]?.z}`);
  assert.deepEqual(flat.hits, [], `the spike rule should have silenced a flat line, showed ${flat.hits.length}`);
});

test('shown set: round-trips on disk per session and old sessions are pruned', () => {
  // A hook is a new process on every prompt, so "already shown" lives in a file keyed by
  // the session id. A week later the file is gone, so the directory stays bounded.
  saveShown('session-a/b', new Set(['01A', '01B']), env);
  assert.deepEqual([...loadShown('session-a/b', env)].sort(), ['01A', '01B']);
  assert.deepEqual([...loadShown('other', env)], []);
  const dir = join(home, 'sessions');
  const old = join(dir, 'ancient.json');
  writeFileSync(old, '["01Z"]', 'utf8');
  const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  utimesSync(old, eightDaysAgo, eightDaysAgo);
  assert.equal(pruneSessions(env), 1);
  assert.ok(!existsSync(old));
  assert.ok(existsSync(join(dir, 'session-a_b.json')));
});

test('corpus cache: unchanged files are not re-read, and a changed file is', async () => {
  // The hook runs on every prompt. Tokenising every record each time would be the cost the
  // user worried about; the cache keys on modification time so only changed files are read.
  const ids = await plantDiscussionStore();
  search('anything at all');
  const cachePath = keywordCachePath(env);
  assert.ok(existsSync(cachePath));
  const firstWrite = statSync(cachePath).mtimeMs;
  search('anything at all');
  assert.equal(statSync(cachePath).mtimeMs, firstWrite, 'cache rewritten although nothing changed');
  // Append a distinctive word to the landmine record and bump its mtime into the future.
  const path = join(repo.storeRoot, 'shared', `${ids.landmine}.md`);
  appendFileSync(path, '\n\nAlso relevant to zebrafish ontogeny experiments.\n', 'utf8');
  const later = new Date(Date.now() + 5000);
  utimesSync(path, later, later);
  const result = search('zebrafish ontogeny experiments on the parse coordinator');
  assert.equal(result.hits[0]?.doc.id, ids.landmine, 'the changed file was not re-read');
});

test('corpus cache: a corrupt cache file is rebuilt silently', async () => {
  const ids = await plantDiscussionStore();
  const cachePath = keywordCachePath(env);
  mkdirSync(join(home, 'index'), { recursive: true });
  writeFileSync(cachePath, '{ this is not json', 'utf8');
  const result = search('add co-change coupling detection to the importer');
  assert.equal(result.hits[0]?.doc.id, ids.coupling);
  assert.doesNotThrow(() => JSON.parse(readFileSync(cachePath, 'utf8')));
});

test('objective: a store of two thousand records still answers, and the warm path is fast (UC-34, scaled)', async () => {
  // FX-11 at a size a unit test can afford. The full 10,000 is measured in the simulation
  // and reported in the change message. Bounds here are loose on purpose: a loaded machine
  // must not make this red, but a linear re-parse on every call would.
  const ids = await plantDiscussionStore();
  for (let i = 0; i < 2000; i++) {
    await store.write(record('decision', `src/gen/File${i}.ts`, `Generated record number ${i} about module alpha${i % 37} and the beta${i % 53} handler, kept for the size test and nothing else.`));
  }
  const cold0 = Date.now();
  const cold = search('add co-change coupling detection to the importer');
  const coldMs = Date.now() - cold0;
  const warm0 = Date.now();
  const warm = search('add co-change coupling detection to the importer');
  const warmMs = Date.now() - warm0;
  assert.equal(cold.hits[0]?.doc.id, ids.coupling);
  assert.equal(warm.hits[0]?.doc.id, ids.coupling);
  assert.equal(cold.corpusSize, 2008);
  assert.ok(coldMs < 30000, `cold build took ${coldMs} ms`);
  assert.ok(warmMs < 5000, `warm search took ${warmMs} ms`);
  process.stdout.write(`    [measured] 2,008 documents: cold ${coldMs} ms, warm ${warmMs} ms\n`);
});
