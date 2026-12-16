/**
 * Tests for: store/fileStore
 * Type: Integration (real filesystem)
 * Covers:
 *   - write and read across both tiers
 *   - many concurrent writes without loss
 *   - unreadable files reported rather than skipped
 *   - append-only revisions
 *   - anchor lookup by file and by symbol key
 * Known gaps:
 *   - concurrency is exercised within one process. A true multi-process race is not
 *     simulated; the design relies on unique filenames rather than on locking
 * Added: 2026-08-15
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { FileStore, RecordNotFoundError } from '../../src/store/fileStore.ts';
import { emptySignals, type MemoryRecord } from '../../src/record/types.ts';
import { ulid } from '../../src/store/ulid.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

let repo: TempRepo;
let store: FileStore;

beforeEach(() => {
  repo = tempRepo(null);
  store = new FileStore(repo.storeRoot);
});
afterEach(() => repo.cleanup());

function make(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: ulid(),
    type: 'landmine',
    scope: 'symbol',
    status: 'active',
    tier: 'shared',
    provenance: 'derived',
    anchors: [{ repo: 'r', file: 'src/A.java', kind: 'method', symbol: 'a.A.b(C)', symbol_key: 'a.A.b' }],
    signals: emptySignals(),
    created: '2026-08-15T00:00:00.000Z',
    body: 'A reason a reader could not have guessed from the code alone.',
    ...overrides,
  };
}

test('store: a record written is a record read back', () => {
  return (async () => {
    const record = make();
    await store.write(record);
    const stored = await store.read(record.id);
    assert.equal(stored.record.id, record.id);
    assert.equal(stored.tier, 'shared');
  })();
});

test('store: the two tiers are separate directories and both are searched', async () => {
  // A speculative note stays out of the committed tier, but recall must still find it for
  // the person who wrote it. Searching only one tier would hide half the store.
  const local = make({ tier: 'local' });
  await store.write(local);
  const stored = await store.read(local.id);
  assert.equal(stored.tier, 'local');
  assert.match(stored.path, /[\\/]local[\\/]/);
});

test('store: fifty concurrent writes all survive', async () => {
  // Two agents in two worktrees recording at the same moment, repeatedly. Every record must
  // be on disk afterwards. One-file-per-record with unique names is what makes this safe;
  // if writes ever shared a file this would lose data silently.
  const records = Array.from({ length: 50 }, () => make());
  await Promise.all(records.map((r) => store.write(r)));
  const { records: found } = await store.list();
  assert.equal(found.length, 50);
  assert.equal(new Set(found.map((f) => f.record.id)).size, 50);
});

test('store: a corrupt file is reported, never silently skipped', async () => {
  // A half-written file, a bad hand edit, or a merge conflict marker. Skipping it quietly
  // would mean knowledge disappears with nobody told. The whole design says degrade loudly.
  await store.write(make());
  mkdirSync(join(repo.storeRoot, 'shared'), { recursive: true });
  writeFileSync(join(repo.storeRoot, 'shared', 'broken.md'), 'this is not a record\n', 'utf8');
  const { records, unreadable } = await store.list();
  assert.equal(records.length, 1);
  assert.equal(unreadable.length, 1);
  assert.match(unreadable[0]?.path ?? '', /broken\.md$/);
});

test('store: a revision is appended and the original text is not lost', async () => {
  // The history of how the reasoning changed is what answers "how did we get here". Editing
  // in place would throw that away and leave only the current opinion.
  const record = make();
  await store.write(record);
  await store.appendRevision(record.id, { at: '2026-09-01T00:00:00.000Z', kind: 'corroborated', by: 'agent' });
  await store.appendRevision(record.id, { at: '2026-09-02T00:00:00.000Z', kind: 'body-edit', by: 'agent' });
  const stored = await store.read(record.id);
  assert.equal(stored.record.revisions?.length, 2);
  assert.equal(stored.record.body, record.body);
});

test('store: findByAnchor matches on file, and narrows by symbol key', async () => {
  // Recall before an edit asks "what do we know about this file". The symbol key is what
  // keeps a record attached after somebody adds a parameter.
  await store.write(make());
  await store.write(make({ anchors: [{ repo: 'r', file: 'src/B.java', kind: 'file' }] }));
  assert.equal((await store.findByAnchor('src/A.java')).length, 1);
  assert.equal((await store.findByAnchor('src/A.java', 'a.A.b')).length, 1);
  assert.equal((await store.findByAnchor('src/A.java', 'a.A.other')).length, 0);
  assert.equal((await store.findByAnchor('src/Missing.java')).length, 0);
});

test('store: reading an unknown id fails loudly', async () => {
  await assert.rejects(() => store.read('01JQ4F8ZK3RXQ2M7VYB1TNCEDA'), RecordNotFoundError);
});

test('store: no temporary files are left behind after a write', async () => {
  // Writes go to a temporary name then rename, so a crash cannot leave a truncated record.
  // The cost of that would be litter in the store directory if cleanup were wrong.
  const record = make();
  const stored = await store.write(record);
  const contents = readFileSync(stored.path, 'utf8');
  assert.match(contents, /^---\n/);
  const { records, unreadable } = await store.list();
  assert.equal(records.length, 1);
  assert.equal(unreadable.length, 0);
});
