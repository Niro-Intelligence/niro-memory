/**
 * Tests for: anchor survival across code change
 * Type: Regression
 * Covers:
 *   - a renamed symbol loses its anchor but never the record
 *   - a changed signature still matches through symbol_key
 *   - repair preserves provenance and tier and raises survival
 *   - a superseded record is kept, not deleted
 *
 * These lock behaviour that was argued through in docs/design.md sections 6.2, 7.5 and 8.
 * Do not change these assertions without changing that design first.
 * Added: 2026-08-15
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FileStore } from '../../src/store/fileStore.ts';
import { prepareRecord } from '../../src/record/prepare.ts';
import { recordDecision } from '../../src/tools/recordDecision.ts';
import { updateDecision } from '../../src/tools/updateDecision.ts';
import { normaliseSymbol } from '../../src/record/normalise.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

const FILE = 'src/main/java/com/example/ParseCoordinator.java';
const BODY =
  'The second pass over unchanged files is not redundant. A checkout of an older commit ' +
  'restores the original timestamp, so the gate never sees the file as changed.';

let repo: TempRepo;
let store: FileStore;
let head: string;

beforeEach(() => {
  repo = tempRepo('tiny-java');
  head = repo.commit('add parse coordinator');
  store = new FileStore(repo.storeRoot);
});
afterEach(() => repo.cleanup());

async function writeLandmine(): Promise<string> {
  const result = await recordDecision(
    store,
    {
      type: 'landmine',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)' }],
      evidence: [{ kind: 'commit', ref: head }],
      body: BODY,
    },
    { repoRoot: repo.dir },
  );
  assert.equal(result.ok, true, result.text);
  return /Recorded (\w{26})/.exec(result.text)?.[1] ?? '';
}

test('regression: adding a parameter is a changed signature, not a lost symbol', () => {
  // Someone adds `Set<String> only` to the method. If the key match did not exist, the
  // record would report the symbol as gone and quietly stop being trusted, for a change
  // that did not alter the method's identity at all.
  const before = normaliseSymbol('com.example.ParseCoordinator.parseChangedFiles(BuildContext)');
  const after = normaliseSymbol('com.example.ParseCoordinator.parseChangedFiles(BuildContext,Set)');
  assert.notEqual(before.symbol, after.symbol);
  assert.equal(before.symbol_key, after.symbol_key);
});

test('regression: deleting the symbol loosens the record, it does not delete it', async () => {
  // The method is removed entirely. The reasoning may still matter to whatever replaced it,
  // so the record falls back to its file. Losing it here is the exact failure this project
  // exists to prevent.
  const id = await writeLandmine();
  repo.write(FILE, 'package com.example;\n\npublic class ParseCoordinator {\n}\n');

  const { record } = prepareRecord(
    {
      type: 'landmine',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)' }],
      evidence: [{ kind: 'commit', ref: head }],
      body: BODY,
    },
    { repoRoot: repo.dir },
  );
  assert.equal(record.anchors[0]?.unverified, true);
  assert.equal(record.anchors[0]?.file, FILE);
  assert.ok(await store.has(id));
});

test('regression: repairing an anchor preserves provenance and tier and raises survival', async () => {
  // The rename lands, an agent later working in the file fixes the anchor. A repair must not
  // quietly downgrade a record that a human originally stood behind, and survival going up
  // is what records that the guard has now outlived a refactor.
  const id = await writeLandmine();
  const before = await store.read(id);

  const result = await updateDecision(store, id, {
    action: 'repair-anchor',
    file: FILE,
    from_symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)',
    to_symbol: 'com.example.ParseCoordinator.parseImpactedFiles(BuildContext, java.util.Set)',
  });
  assert.equal(result.ok, true, result.text);

  const after = await store.read(id);
  assert.equal(after.record.anchors[0]?.symbol, 'com.example.ParseCoordinator.parseImpactedFiles(BuildContext,Set)');
  assert.equal(after.record.provenance, before.record.provenance);
  assert.equal(after.tier, before.tier);
  assert.equal(after.record.signals.survival, before.record.signals.survival + 1);
  assert.ok((after.record.revisions ?? []).some((r) => r.kind === 'anchor-repair' && r.by === 'automatic'));
});

test('regression: superseding keeps the old record so history stays answerable', async () => {
  // The reason stops being true. "Why is it like this today" must return only the new
  // record, and "how did we get here" must still find the old one. Deleting it would answer
  // the first question and permanently destroy the second.
  const oldId = await writeLandmine();
  const newId = await writeLandmine();

  const result = await updateDecision(store, oldId, { action: 'supersede', superseded_by: newId });
  assert.equal(result.ok, true, result.text);

  const superseded = await store.read(oldId);
  assert.equal(superseded.record.status, 'superseded');
  assert.deepEqual(superseded.record.superseded_by, [newId]);
  assert.equal(superseded.record.body, BODY);
});

test('regression: superseding by an id that does not exist changes nothing', async () => {
  // A typo in an id must not orphan a live record by marking it superseded by nothing.
  const id = await writeLandmine();
  const result = await updateDecision(store, id, { action: 'supersede', superseded_by: '01JQ4F8ZK3RXQ2M7VYB1TNCEDA' });
  assert.equal(result.ok, false);
  assert.equal((await store.read(id)).record.status, 'active');
});

test('regression: no secret ever reaches the store, checked across every file', async () => {
  // The broad sweep rather than a unit check: write something with a credential in it, then
  // grep the entire store. This is the assertion that would catch a redaction bypass added
  // by some future code path that forgets to call it.
  await recordDecision(
    store,
    {
      type: 'decision',
      provenance: 'inferred',
      anchors: [{ repo: 'fx', file: FILE }],
      body: `${BODY} We rotated it after ghp_AAAABBBBCCCCDDDDEEEEFFFF appeared in a log.`,
    },
    { repoRoot: repo.dir },
  );
  const { records } = await store.list();
  assert.ok(records.length > 0);
  for (const stored of records) {
    assert.ok(!JSON.stringify(stored.record).includes('ghp_AAAABBBB'), `leak in ${stored.path}`);
  }
});
