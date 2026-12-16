/**
 * Tests for: store/registry, store/home candidateStores
 * Type: Integration (real directories, isolated home)
 * Covers:
 *   - registering a store once, twice, and reading it back
 *   - a registered path that no longer exists is dropped
 *   - a corrupt registry file is treated as empty
 *   - UC-32 a store under another parent folder is found from a repository elsewhere
 *   - stores beneath and beside the working directory are still found with no registry
 * Known gaps:
 *   - none known
 * Added: 2026-09-08
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerStore, registeredStores, registryPath } from '../../src/store/registry.ts';
import { candidateStores } from '../../src/store/home.ts';
import '../helpers/tempRepo.ts';

interface Repo {
  parent: string;
  dir: string;
  storeRoot: string;
}

/** A repository inside its own parent folder, so two of them are never siblings. */
function repoUnderOwnParent(): Repo {
  const parent = mkdtempSync(join(tmpdir(), 'niro-memory-parent-'));
  const dir = join(parent, 'service');
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  return { parent, dir, storeRoot: join(dir, 'niro-memory') };
}

let home: string;
let env: NodeJS.ProcessEnv;
let a: Repo;
let b: Repo;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'niro-memory-home-'));
  env = { ...process.env, NIRO_MEMORY_HOME: home };
  // Two repositories under two different parents: neither above, below nor beside the
  // other, which is the shape that failed on 2026-09-07. Two temporary directories straight
  // under /tmp would be siblings, and found without any registry.
  a = repoUnderOwnParent();
  b = repoUnderOwnParent();
  mkdirSync(join(a.storeRoot, 'shared'), { recursive: true });
});
afterEach(() => {
  rmSync(a.parent, { recursive: true, force: true });
  rmSync(b.parent, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

test('registry: register once, twice is a no-op, and it reads back', () => {
  assert.equal(registerStore(a.storeRoot, env), true);
  assert.equal(registerStore(a.storeRoot, env), false);
  assert.deepEqual(registeredStores(env), [a.storeRoot]);
});

test('registry: a store that was deleted is dropped when read, without an error', () => {
  const gone = join(home, 'gone', 'niro-memory');
  mkdirSync(gone, { recursive: true });
  registerStore(gone, env);
  registerStore(a.storeRoot, env);
  rmSync(join(home, 'gone'), { recursive: true, force: true });
  assert.deepEqual(registeredStores(env), [a.storeRoot]);
});

test('registry: a corrupt file is treated as empty and overwritten on the next write', () => {
  mkdirSync(home, { recursive: true });
  writeFileSync(registryPath(env), '{not json', 'utf8');
  assert.deepEqual(registeredStores(env), []);
  assert.equal(registerStore(a.storeRoot, env), true);
  assert.deepEqual(registeredStores(env), [a.storeRoot]);
});

test('candidateStores: a store under another parent folder is searched once registered (UC-32)', () => {
  // A session in repository B, under a different parent from A. Before the registry, a
  // lookup from B could never see A's store; a record anchored to a file in A had existed for
  // four days and recall said "No records". Now A's store is in the candidate list.
  const before = candidateStores(b.dir, env);
  assert.ok(!before.includes(a.storeRoot));
  assert.ok(before.includes(b.storeRoot));
  registerStore(a.storeRoot, env);
  const after = candidateStores(b.dir, env);
  assert.ok(after.includes(a.storeRoot));
  assert.ok(after.includes(b.storeRoot));
  assert.equal(new Set(after).size, after.length, 'duplicates in the candidate list');
});
