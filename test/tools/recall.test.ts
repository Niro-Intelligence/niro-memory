/**
 * Tests for: tools/recall
 * Type: Integration (real files, real store)
 * Covers:
 *   - records come back ranked by damage prevented
 *   - a changed signature still finds the record, with a warning
 *   - drifted records are returned, not hidden
 *   - an empty answer says so plainly
 *   - the budget reports what it withheld
 * Known gaps:
 *   - flow-scoped ranking is not in this milestone
 * Added: 2026-08-16
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FileStore } from '../../src/store/fileStore.ts';
import { recordDecision } from '../../src/tools/recordDecision.ts';
import { recall } from '../../src/tools/recall.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

const FILE = 'src/main/java/com/example/ParseCoordinator.java';
const SYMBOL = 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)';

let repo: TempRepo;
let store: FileStore;
let head: string;

beforeEach(() => {
  repo = tempRepo('tiny-java');
  head = repo.commit('add parse coordinator');
  store = new FileStore(repo.storeRoot);
});
afterEach(() => repo.cleanup());

async function write(type: string, body: string, extra: Record<string, unknown> = {}) {
  const result = await recordDecision(
    store,
    {
      type,
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: SYMBOL, kind: 'method' }],
      evidence: [{ kind: 'commit', ref: head }],
      body,
      ...extra,
    } as never,
    { repoRoot: repo.dir },
  );
  assert.equal(result.ok, true, result.text);
}

test('recall: the landmine comes first, ahead of a plain decision', async () => {
  // An agent is about to change this method. It gets the thing that costs money if unknown
  // before the thing that is merely interesting. Ordering by word overlap would bury it.
  await write('decision', 'We poll rather than use webhooks because the vendor has no retry at all, and events were being lost silently on every redeploy.');
  await write('landmine', 'The second pass is not redundant. Checking out an older commit restores the original timestamp, so the gate never sees the file as changed.');
  const result = await recall([{ store, repoRoot: repo.dir }], { file: FILE, symbol: SYMBOL });
  const landmineAt = result.text.indexOf('[landmine]');
  const decisionAt = result.text.indexOf('[decision]');
  assert.ok(landmineAt > -1 && decisionAt > -1, result.text);
  assert.ok(landmineAt < decisionAt, result.text);
});

test('recall: adding a parameter still finds the record and says the signature moved', async () => {
  // Somebody adds an argument, then asks what is known. If this returned nothing the agent
  // would conclude there are no constraints and remove the very thing being protected.
  await write('landmine', 'The second pass is not redundant. Checking out an older commit restores the original timestamp, so the gate never sees the file as changed.');
  const result = await recall(
    [{ store, repoRoot: repo.dir }],
    { file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext,Set)' },
  );
  assert.match(result.text, /\[landmine\]/);
  assert.match(result.text, /signature changed/);
});

test('recall: a record whose symbol has gone is returned with a warning, not hidden', async () => {
  // Half broken knowledge beats silence. Hiding it is what makes people stop trusting the
  // tool, because it disappears exactly when the code changed most.
  await write('landmine', 'The second pass is not redundant. Checking out an older commit restores the original timestamp, so the gate never sees the file as changed.');
  repo.write(FILE, 'package com.example;\npublic class ParseCoordinator {\n}\n');
  const result = await recall([{ store, repoRoot: repo.dir }], { file: FILE });
  assert.match(result.text, /\[landmine\]/);
  assert.match(result.text, /no longer in/);
});

test('recall: nothing recorded is said out loud', async () => {
  // Silence reads as "no constraints". The wording has to make the difference explicit.
  const result = await recall([{ store, repoRoot: repo.dir }], { file: 'src/Unknown.java' });
  assert.equal(result.ok, true);
  assert.match(result.text, /Nothing has been recorded/);
});

test('recall: over-budget results are counted rather than quietly cut', async () => {
  // Silent truncation reads as "there was nothing else", which the reader cannot detect.
  for (let i = 0; i < 7; i++) {
    await write(
      'decision',
      `Reason number ${i}. This is a genuine constraint that a reader could not have worked out ` +
        'from the code alone, and it is written out at length so the validator sees real substance.',
    );
  }
  const result = await recall([{ store, repoRoot: repo.dir }], { file: FILE });
  assert.match(result.text, /more not shown/);
});

test('recall: a quote from the user is shown, because it is the strongest thing there is', async () => {
  await recordDecision(
    store,
    {
      type: 'constraint',
      provenance: 'stated',
      quote: 'Do not widen the timestamp window, it re-parses everything.',
      anchors: [{ repo: 'fx', file: FILE, symbol: SYMBOL, kind: 'method' }],
      body: 'The parse stage must stay under twenty milliseconds per file. Widening the window re-parses the whole repository on a large checkout and breaks that budget.',
    },
    { repoRoot: repo.dir },
  );
  const result = await recall([{ store, repoRoot: repo.dir }], { file: FILE });
  assert.match(result.text, /quoted: "Do not widen the timestamp window/);
});

test('recall: asking with neither a file nor a symbol is refused', async () => {
  const result = await recall([{ store, repoRoot: repo.dir }], {});
  assert.equal(result.ok, false);
});
