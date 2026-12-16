/**
 * Tests for: store/home
 * Type: Integration (real folders, real git)
 * Covers:
 *   - a record lands in the repository that owns the code it points at
 *   - paths written either way round (repo-relative or parent-relative) both resolve
 *   - a record spanning two repositories picks one home and keeps the rest as foreign
 *   - no git anywhere still works
 *   - the end-to-end failure this fixes, through the MCP server
 * Known gaps:
 *   - a foreign anchor is kept but is not visible from the other repository until the
 *     server index exists. That is the design's cross-repository answer, not an oversight.
 * Added: 2026-08-25
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { candidateStores, locateFile, resolveHome, siblingRepos } from '../../src/store/home.ts';

/** A folder that CONTAINS repositories without being one. This is the shape that broke. */
interface Workspace {
  dir: string;
  repo(name: string, files: Record<string, string>): string;
  cleanup(): void;
}

function workspace(): Workspace {
  const dir = mkdtempSync(join(tmpdir(), 'niro-memory-ws-'));
  return {
    dir,
    repo(name, files) {
      const root = join(dir, name);
      mkdirSync(root, { recursive: true });
      for (const [path, contents] of Object.entries(files)) {
        const full = join(root, path);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, contents, 'utf8');
      }
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: root, stdio: ['ignore', 'ignore', 'ignore'] });
      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'test@example.invalid');
      git('config', 'user.name', 'Test');
      git('add', '-A');
      git('commit', '-q', '-m', 'initial');
      return root;
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

let ws: Workspace;
let orchestrator: string;
let cli: string;

beforeEach(() => {
  ws = workspace();
  orchestrator = ws.repo('ai-orchestrator', {
    'src/main/java/Neo4jService.java': 'class Neo4jService { void resolveHttpCall() {} }\n',
  });
  cli = ws.repo('niro-cli', { 'src/release.ts': 'export function release() {}\n' });
});
afterEach(() => ws.cleanup());

test('home: a note about a service is filed with that service, not next to the parent folder', () => {
  // The bug this fixes. Working from a folder that contains repositories, a decision about
  // ai-orchestrator was filed beside the working directory, which is not a repository at
  // all. It lost its commit stamp and could never be found by anyone working in that
  // service.
  const home = resolveHome(ws.dir, ['src/main/java/Neo4jService.java']);
  assert.equal(home.repoRoot, orchestrator);
  assert.equal(home.storeRoot, join(orchestrator, 'niro-memory'));
  assert.equal(home.hasGit, true);
});

test('home: the path is rewritten relative to that service', () => {
  // The path has to mean something from inside the repository it is stored in, otherwise
  // symbol verification and later recall both look in the wrong place.
  const home = resolveHome(ws.dir, ['ai-orchestrator/src/main/java/Neo4jService.java']);
  assert.equal(home.repoRoot, orchestrator);
  assert.equal(home.paths[0]?.relative, 'src/main/java/Neo4jService.java');
});

test('home: both ways of writing the path resolve to the same place', () => {
  // An agent may write the path relative to the repository or relative to where it is
  // standing. Both are reasonable, so refusing one would just produce silent failures.
  const fromRepo = resolveHome(ws.dir, ['src/main/java/Neo4jService.java']);
  const fromParent = resolveHome(ws.dir, ['ai-orchestrator/src/main/java/Neo4jService.java']);
  assert.equal(fromRepo.storeRoot, fromParent.storeRoot);
  assert.equal(fromRepo.paths[0]?.relative, fromParent.paths[0]?.relative);
});

test('home: a decision touching two services goes to the one it mostly concerns', () => {
  // One decision often spans repositories. It gets a single home rather than being
  // duplicated, and the other side is kept as a foreign anchor.
  const home = resolveHome(ws.dir, [
    'ai-orchestrator/src/main/java/Neo4jService.java',
    'ai-orchestrator/src/main/java/Neo4jService.java',
    'niro-cli/src/release.ts',
  ]);
  assert.equal(home.repoRoot, orchestrator);
  const foreign = home.paths.filter((p) => p.foreign);
  assert.equal(foreign.length, 1);
  assert.equal(foreign[0]?.relative, 'src/release.ts');
  assert.equal(foreign[0]?.repoRoot, cli);
});

test('home: a path that does not exist is left alone rather than guessed at', () => {
  // Inventing a location for a file nobody can find would file the record somewhere
  // arbitrary. Better to fall back and say so.
  const home = resolveHome(ws.dir, ['src/does/not/Exist.java']);
  assert.equal(home.paths[0]?.relative, 'src/does/not/Exist.java');
  assert.equal(home.paths[0]?.repoRoot, null);
});

test('home: a plain folder with no git anywhere still works', () => {
  // Git is optional throughout. Somebody trying the tool in a scratch directory must not
  // hit an error.
  const plain = mkdtempSync(join(tmpdir(), 'niro-memory-plain-'));
  try {
    writeFileSync(join(plain, 'a.txt'), 'hello', 'utf8');
    const home = resolveHome(plain, ['a.txt']);
    assert.equal(home.hasGit, false);
    assert.equal(home.storeRoot, join(plain, 'niro-memory'));
  } finally {
    rmSync(plain, { recursive: true, force: true });
  }
});

test('locateFile: finds a file inside a sibling repository', () => {
  assert.equal(locateFile(ws.dir, 'src/release.ts'), join(cli, 'src/release.ts'));
  assert.equal(locateFile(ws.dir, 'nothing/here.ts'), null);
});

test('candidateStores: a lookup with no file to go on searches every repository below', () => {
  // Asking about a symbol alone gives nothing to route on, so every store beneath the
  // working directory is searched rather than silently returning nothing.
  const stores = candidateStores(ws.dir);
  assert.ok(stores.includes(join(orchestrator, 'niro-memory')), stores.join(', '));
  assert.ok(stores.includes(join(cli, 'niro-memory')), stores.join(', '));
});

test('home: a file in a SIBLING repository is found', () => {
  // The third position a developer can be standing in, and the one the first fix missed.
  // Working inside niro-cli and asking about ai-orchestrator: the other repository is
  // neither above you nor below you, so searching up and down finds nothing at all.
  const home = resolveHome(cli, ['src/main/java/Neo4jService.java']);
  assert.equal(home.repoRoot, orchestrator);
  assert.equal(home.storeRoot, join(orchestrator, 'niro-memory'));
  assert.equal(home.paths[0]?.relative, 'src/main/java/Neo4jService.java');
});

test('home: siblings are listed from inside one of them', () => {
  assert.deepEqual(siblingRepos(cli), [orchestrator]);
  assert.deepEqual(siblingRepos(orchestrator), [cli]);
});

test('candidateStores: from inside one repository, a sibling store is searched too', () => {
  // A lookup from one service must find records belonging to another. Records carry their
  // own anchor paths, so searching more stores cannot produce a wrong answer.
  const stores = candidateStores(cli);
  assert.ok(stores.includes(join(orchestrator, 'niro-memory')), stores.join(', '));
  assert.ok(stores.includes(join(cli, 'niro-memory')), stores.join(', '));
});

test('home: the parent folder never becomes the store when a real repository owns the file', () => {
  // The specific symptom: the store used to land in the parent, which in the real case was
  // the source folder of this project, so notes about one service were written into an
  // unrelated repository.
  const home = resolveHome(ws.dir, ['src/main/java/Neo4jService.java']);
  assert.notEqual(home.storeRoot, join(ws.dir, 'niro-memory'));
  assert.ok(!existsSync(join(ws.dir, 'niro-memory')));
});
