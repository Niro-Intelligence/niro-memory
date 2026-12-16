/**
 * Tests for: tools/why and tools/history
 * Type: Integration (real store, real git)
 * Covers:
 *   - what is true now, and what it replaced
 *   - nothing recorded is stated plainly and loudly
 *   - the gaps list names unverified evidence, drifted anchors and unconfirmed readings
 *   - git history appears as context, labelled as not being the reason
 *   - history walks superseded records that why does not show
 * Known gaps:
 *   - the server cannot stop an agent inventing prose on top of an honest answer. Naming the
 *     gaps means it has to contradict data it was handed, which is an improvement not a
 *     guarantee, and is recorded as such in the design
 * Added: 2026-08-25
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FileStore } from '../../src/store/fileStore.ts';
import { recordDecision } from '../../src/tools/recordDecision.ts';
import { updateDecision } from '../../src/tools/updateDecision.ts';
import { why } from '../../src/tools/why.ts';
import { history } from '../../src/tools/history.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

const FILE = 'src/main/java/com/example/ParseCoordinator.java';
const SYMBOL = 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)';

let repo: TempRepo;
let store: FileStore;
let head: string;
let contexts: Array<{ store: FileStore; repoRoot: string }>;

beforeEach(() => {
  repo = tempRepo('tiny-java');
  head = repo.commit('add parse coordinator');
  store = new FileStore(repo.storeRoot);
  contexts = [{ store, repoRoot: repo.dir }];
});
afterEach(() => repo.cleanup());

async function write(type: string, body: string, extra: Record<string, unknown> = {}): Promise<string> {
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
  return /Recorded (\w{26})/.exec(result.text)?.[1] ?? '';
}

const BODY =
  'The second pass is not redundant. Checking out an older commit restores the original ' +
  'timestamp, so the gate never sees the file as changed.';

test('why: returns what is true now, with the evidence behind it', async () => {
  // Somebody asks why a guard exists before removing it. The answer has to carry what backs
  // the claim, not just the claim, or it is only another opinion.
  await write('landmine', BODY);
  const result = await why(contexts, { file: FILE, symbol: SYMBOL });
  assert.match(result.text, /WHY IT IS THIS WAY NOW/);
  assert.match(result.text, /Checking out an older commit/);
  assert.match(result.text, new RegExp(`commit:${head.slice(0, 7)}`));
});

test('why: nothing recorded is stated loudly, with an instruction not to invent one', async () => {
  // The single most dangerous thing this system could do is hand a model an empty answer and
  // let it produce a confident rationale from reading the code. So the emptiness is stated,
  // and the instruction not to fill it travels with the answer.
  const result = await why(contexts, { file: FILE });
  assert.match(result.text, /NOTHING IS RECORDED/);
  assert.match(result.text, /Do not construct a reason from the code/);
});

test('why: a superseded record is shown as what the current one replaced', async () => {
  // "Why is it like this today" and "how did we get here" are different questions. The first
  // needs the current answer, but the reason the old approach was abandoned is often exactly
  // what stops somebody reinstating it.
  const oldId = await write('landmine', BODY);
  const newId = await write('decision', 'The timestamp gate was replaced by content hashing in March, which cannot miss a reverted file at all, so the second pass was removed with it.');
  await updateDecision(store, oldId, { action: 'supersede', superseded_by: newId });
  const stored = await store.read(newId);
  await store.write({ ...stored.record, supersedes: [oldId] });

  const result = await why(contexts, { file: FILE });
  assert.match(result.text, /THIS REPLACED 1 earlier record/);
  assert.match(result.text, /Checking out an older commit/);
});

test('why: git history is offered as context and labelled as not being the reason', async () => {
  // What changed and when was never the missing piece. Presenting commits as the answer is
  // exactly the confusion this whole project exists to correct.
  await write('landmine', BODY);
  const result = await why(contexts, { file: FILE });
  assert.match(result.text, /FROM GIT \(what changed and when, not why\)/);
  assert.match(result.text, /add parse coordinator/);
});

test('why: the gaps list names an unconfirmed reading', async () => {
  // A record an agent read off the code is worth having and is not the same as a fact. If
  // the answer does not say so, the distinction is lost the moment it is quoted onwards.
  await recordDecision(
    store,
    {
      type: 'decision',
      provenance: 'inferred',
      anchors: [{ repo: 'fx', file: FILE, symbol: SYMBOL, kind: 'method' }],
      body: `${BODY} Rejected: widening the window.`,
    },
    { repoRoot: repo.dir },
  );
  const result = await why(contexts, { file: FILE });
  assert.match(result.text, /WHAT IS NOT RECORDED/);
  assert.match(result.text, /never confirmed by anyone/);
});

test('why: the gaps list counts commits that no record explains', async () => {
  // The honest denominator. One record on a file that has changed twenty times means most of
  // what happened here still has no recorded reason, and saying so stops the one record
  // being mistaken for the whole story.
  await write('landmine', BODY);
  repo.write(FILE, 'package com.example;\npublic class ParseCoordinator { void a() {} }\n');
  repo.commit('an unexplained change');
  repo.write(FILE, 'package com.example;\npublic class ParseCoordinator { void b() {} }\n');
  repo.commit('another unexplained change');

  const result = await why(contexts, { file: FILE });
  assert.match(result.text, /commit\(s\) have touched these files/);
  assert.match(result.text, /no recorded reason/);
});

test('why: asking with neither a file nor a symbol is refused', async () => {
  assert.equal((await why(contexts, {})).ok, false);
});

test('history: walks superseded records that why does not show', async () => {
  // The record that was replaced is kept precisely so this question can be answered. If it
  // were deleted, "how did we get here" would be permanently unanswerable.
  const oldId = await write('landmine', BODY);
  const newId = await write('decision', 'The timestamp gate was replaced by content hashing in March, which cannot miss a reverted file at all, so the second pass was removed with it.');
  await updateDecision(store, oldId, { action: 'supersede', superseded_by: newId });

  const result = await history(contexts, { file: FILE });
  assert.match(result.text, /How the thinking about/);
  assert.match(result.text, /superseded/);
  assert.match(result.text, new RegExp(oldId));
});

test('history: says so plainly when there is no history to tell', async () => {
  const result = await history(contexts, { file: 'src/Unknown.java' });
  assert.equal(result.ok, true);
  assert.match(result.text, /no history of the reasoning/);
});

test('why: the answer is bounded, and says how much it withheld', async () => {
  // Measured before this existed: three records came back as roughly 2,800 tokens, and
  // nothing capped it. On a well documented file that grows without limit, and every token
  // is paid for by whoever asked the question.
  for (let i = 0; i < 9; i++) {
    await write('decision', `Reason ${i}. ${BODY} Rejected: the obvious alternative, for reasons set out at length here.`);
  }
  const result = await why(contexts, { file: FILE });
  assert.match(result.text, /showing 5/);
  assert.match(result.text, /more record\(s\) not shown/);
});

test('why: a caller can ask for more when the answer looks incomplete', async () => {
  for (let i = 0; i < 9; i++) {
    await write('decision', `Reason ${i}. ${BODY} Rejected: the obvious alternative, for reasons set out at length here.`);
  }
  const result = await why(contexts, { file: FILE, limit: 20 });
  assert.ok(!/not shown/.test(result.text), result.text.slice(0, 200));
});

test('why: a superseded record is summarised, not reprinted in full', async () => {
  // Replaced records are context. Printing each one whole is how a single question turns
  // into thousands of tokens of things that stopped being true.
  const oldId = await write('landmine', `${BODY}\n\nA second paragraph that must not appear in the summary of a replaced record.`);
  const newId = await write('decision', 'The timestamp gate was replaced by content hashing in March, which cannot miss a reverted file at all, so the second pass was removed with it.');
  await updateDecision(store, oldId, { action: 'supersede', superseded_by: newId });
  const stored = await store.read(newId);
  await store.write({ ...stored.record, supersedes: [oldId] });

  const result = await why(contexts, { file: FILE });
  assert.match(result.text, /opening lines only/);
  assert.ok(!result.text.includes('must not appear in the summary'), 'the second paragraph leaked');
});
