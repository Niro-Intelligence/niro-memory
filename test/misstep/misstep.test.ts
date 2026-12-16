/**
 * Tests for: misstep recording
 * Type: Unit and integration
 * Covers:
 *   - a complete entry round trips through disk
 *   - vague entries are refused, because a vague one teaches nobody anything
 *   - "nothing would have caught it" is pushed back on
 *   - secrets in quoted reasoning are removed
 *   - entries never land inside the repository being worked on
 * Known gaps:
 *   - nothing here can make an agent notice it was wrong. Capture is the hard part and it
 *     is not solved by storage
 * Added: 2026-08-25
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MisstepStore, misstepDir, parseMisstep, serialiseMisstep } from '../../src/misstep/store.ts';
import { recordMisstep, type MisstepInput } from '../../src/tools/recordMisstep.ts';
import type { Misstep } from '../../src/misstep/types.ts';

let dir: string;
let store: MisstepStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'niro-missteps-'));
  store = new MisstepStore(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const GOOD: MisstepInput = {
  category: 'generalised-from-one-sample',
  context:
    'Building the bootstrap importer in niro-memory, which reads git history and turns it into records. ' +
    'The coupling detector finds files that always change together, in src/cli/drift.ts and the simulation script.',
  evidence: [
    'ai-orchestrator: 71 raw pairs, 39 kept after the filter',
    'niro-cli: the same filter dropped 0 of 16 pairs',
    'docs/usecases/simulation-bootstrap-importer.md section S8',
  ],
  claim: 'I said the coupling filter was working correctly and produced useful pairs.',
  basis: 'It ran without errors and the output looked plausible on the one repository I tried.',
  reality: 'Run against a second repository in another language it dropped nothing at all, because the rule was shaped around Java naming.',
  surfaced_by: 'second-sample',
  cost: 'hours',
  would_have_caught_it: 'Running it against a repository in a different language before claiming the filter worked.',
};

test('misstep: a complete entry survives a trip to disk and back', async () => {
  // These are meant to be read months later by someone building a tool from them. If the
  // format loses a field, the entry stops being a specification and becomes an anecdote.
  const result = await recordMisstep(store, GOOD, { newId: () => '01AAAAAAAAAAAAAAAAAAAAAAAA' });
  assert.equal(result.ok, true, result.text);
  const [stored] = await store.list();
  assert.equal(stored?.claim, GOOD.claim);
  assert.equal(stored?.basis, GOOD.basis);
  assert.equal(stored?.reality, GOOD.reality);
  assert.equal(stored?.would_have_caught_it, GOOD.would_have_caught_it);
  assert.equal(stored?.category, GOOD.category);
  assert.equal(stored?.cost, 'hours');
});

test('misstep: an entry with no checkable evidence is refused', async () => {
  // The first eight entries written had every number available and included none of them.
  // A day later nobody could tell what "the coupling detector" or "the design" referred to.
  // An entry has to stand alone for a reader who was not in the room.
  const noEvidence = await recordMisstep(store, { ...GOOD, evidence: [] }, {});
  assert.equal(noEvidence.ok, false);
  assert.match(noEvidence.text, /evidence/);

  const vagueEvidence = await recordMisstep(store, { ...GOOD, evidence: ['it looked wrong', 'we noticed'] }, {});
  assert.equal(vagueEvidence.ok, false);
  assert.match(vagueEvidence.text, /checked by anybody/);
  assert.equal((await store.list()).length, 0);
});

test('misstep: an entry with no context is refused', async () => {
  // "the detector" and "the design" name nothing. Without the project and the file, the
  // entry cannot be understood, counted, or written up by anybody later.
  const result = await recordMisstep(store, { ...GOOD, context: 'the detector' }, {});
  assert.equal(result.ok, false);
  assert.match(result.text, /context/);
});

test('misstep: a vague entry is refused', async () => {
  // "I was wrong about the code" is worthless. It cannot be counted, categorised, or turned
  // into a check that would have caught it, so it is not worth storing.
  const result = await recordMisstep(store, { ...GOOD, claim: 'I was wrong.', basis: 'It seemed fine.' }, {});
  assert.equal(result.ok, false);
  assert.match(result.text, /claim/);
  assert.match(result.text, /basis/);
  assert.equal((await store.list()).length, 0);
});

test('misstep: claiming nothing would have caught it is pushed back on', async () => {
  // This is the field the whole exercise exists for. Accepting "nothing" turns the store
  // into a list of apologies instead of a list of tool ideas.
  const result = await recordMisstep(store, { ...GOOD, would_have_caught_it: 'nothing' }, {});
  assert.equal(result.ok, false);
  assert.match(result.text, /would_have_caught_it/);
});

test('misstep: a secret quoted in the reasoning is removed before it is written', async () => {
  // Entries quote what the agent and the user actually said, which is exactly the text most
  // likely to contain a token pasted from a config file.
  await recordMisstep(
    store,
    { ...GOOD, basis: `${GOOD.basis} The config showed ghp_AAAABBBBCCCCDDDDEEEEFFFF at the time.` },
    {},
  );
  const [stored] = await store.list();
  assert.ok(!stored?.basis.includes('ghp_AAAABBBB'), stored?.basis);
});

test('misstep: entries default to a user-level folder, never inside a project', async () => {
  // "The agent was confidently wrong about X" must not end up in a customer's git history.
  assert.ok(misstepDir({}).includes('.niro-memory'), misstepDir({}));
  assert.ok(!misstepDir({}).includes('niro-mvp'));
  assert.equal(misstepDir({ NIRO_MEMORY_MISSTEPS_DIR: '/tmp/elsewhere' }), '/tmp/elsewhere');
});

test('misstep: an unknown shape is allowed but flagged for review', async () => {
  // The taxonomy came from real examples and is certainly incomplete. Refusing a new shape
  // would quietly discard the most interesting entries.
  const result = await recordMisstep(store, { ...GOOD, category: 'something-nobody-has-named-yet' }, {});
  assert.equal(result.ok, true);
  assert.match(result.text, /not one of the known shapes/);
});

test('misstep: the file is readable and editable by hand', () => {
  // Somebody will want to correct or annotate these while writing them up. The format has to
  // survive that.
  const misstep: Misstep = {
    id: '01AAAAAAAAAAAAAAAAAAAAAAAA',
    at: '2026-08-25T12:00:00.000Z',
    category: 'asymmetric-implementation',
    context: 'Writing the record serialiser for niro-memory, in src/record/serialise.ts, so records survive on disk.',
    evidence: ['test/record/serialise.test.ts round-trip test', 'the verified flag on evidence entries'],
    claim: 'I said the round trip preserved every field on the record.',
    basis: 'I had written both the reader and the writer and they looked symmetrical.',
    reality: 'The writer emitted the verified flag and the reader silently dropped it.',
    surfaced_by: 'test-run',
    cost: 'minutes',
    would_have_caught_it: 'A round-trip test asserting deep equality rather than checking a few fields.',
  };
  const text = serialiseMisstep(misstep);
  assert.match(text, /^---\n/);
  assert.match(text, /## Claim/);
  assert.match(text, /## What would have caught it earlier/);
  assert.deepEqual(parseMisstep(text), misstep);
});

test('misstep: the store starts empty rather than failing', async () => {
  const fresh = new MisstepStore(join(dir, 'not-created-yet'));
  assert.deepEqual(await fresh.list(), []);
  assert.ok(!existsSync(fresh.root));
});
