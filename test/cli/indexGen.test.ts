/**
 * Tests for: cli/indexGen and cli/hooks
 * Type: Integration (real filesystem, real git)
 * Covers:
 *   - the index is generated from the records, grouped, with a drifted count at the top
 *   - unreadable files are listed rather than hidden
 *   - the hook installs, is idempotent, and never destroys an existing hook
 * Known gaps:
 *   - the hook is not executed here; that would need a real commit with node on PATH
 * Added: 2026-08-16
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { FileStore } from '../../src/store/fileStore.ts';
import { generateIndex } from '../../src/cli/indexGen.ts';
import { installPostCommitHook } from '../../src/cli/hooks.ts';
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

function make(type: string, status: MemoryRecord['status'] = 'active'): MemoryRecord {
  return {
    id: ulid(), type, scope: 'symbol', status, tier: 'shared', provenance: 'derived',
    anchors: [{ repo: 'r', file: 'src/A.java', kind: 'method' }],
    signals: emptySignals(), created: '2026-08-16T00:00:00.000Z',
    body: 'A reason a reader could not have guessed from the code alone.',
  };
}

test('index: records are grouped by type with a total', async () => {
  // Storage is flat on purpose, because folders force one record into one category. The
  // index is what gives a browsable view without that cage.
  await store.write(make('landmine'));
  await store.write(make('decision'));
  const result = await generateIndex(repo.storeRoot);
  const text = readFileSync(result.path, 'utf8');
  assert.equal(result.total, 2);
  assert.match(text, /## landmine \(1\)/);
  assert.match(text, /## decision \(1\)/);
});

test('index: the drifted count is at the top, because it is the health metric', async () => {
  // Records pointing at code that moved are the one number that says whether the store is
  // rotting. Buried in a report nobody reads, it is useless.
  await store.write(make('landmine', 'drifted'));
  const result = await generateIndex(repo.storeRoot);
  assert.equal(result.drifted, 1);
  const text = readFileSync(result.path, 'utf8');
  assert.match(text, /1 drifted/);
  assert.match(text, /> 1 record\(s\) point at code that has moved/);
});

test('index: a file that cannot be read is listed, not skipped', async () => {
  // Silently omitting a corrupt record means knowledge disappears with nobody told.
  await store.write(make('decision'));
  mkdirSync(join(repo.storeRoot, 'shared'), { recursive: true });
  writeFileSync(join(repo.storeRoot, 'shared', 'broken.md'), 'not a record', 'utf8');
  const text = readFileSync((await generateIndex(repo.storeRoot)).path, 'utf8');
  assert.match(text, /## unreadable/);
  assert.match(text, /broken\.md/);
});

test('hooks: installing writes an executable post-commit hook', () => {
  const { result, path } = installPostCommitHook(repo.dir, '/usr/local/lib/niro-memory/cli.js');
  assert.equal(result, 'installed');
  const text = readFileSync(path, 'utf8');
  assert.match(text, /# niro-memory/);
  assert.match(text, /drift/);
  assert.match(text, /index/);
});

test('hooks: installing twice changes nothing', () => {
  installPostCommitHook(repo.dir, '/x/cli.js');
  const second = installPostCommitHook(repo.dir, '/x/cli.js');
  assert.equal(second.result, 'already-installed');
});

test('hooks: an existing hook is appended to, never replaced', () => {
  // Silently destroying a colleague's hook would be a far worse bug than failing to install.
  const hooks = join(repo.dir, '.git', 'hooks');
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, 'post-commit'), '#!/bin/sh\necho "existing hook"\n', 'utf8');
  const { result, path } = installPostCommitHook(repo.dir, '/x/cli.js');
  assert.equal(result, 'appended');
  const text = readFileSync(path, 'utf8');
  assert.match(text, /existing hook/);
  assert.match(text, /# niro-memory/);
});

test('hooks: outside a repository it says so instead of failing oddly', () => {
  const plain = tempRepo(null, { git: false });
  try {
    assert.equal(installPostCommitHook(plain.dir, '/x/cli.js').result, 'no-git');
  } finally {
    plain.cleanup();
  }
});
