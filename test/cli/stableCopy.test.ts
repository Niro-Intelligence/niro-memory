/**
 * Tests for: cli/stableCopy, client detection (cli/clients detectInstalled), and the two hook
 * installers updating an old path (cli/hooks, cli/claudeHooks)
 * Type: Integration (real files and a real git repository in temporary folders)
 * Covers:
 *   - a run from npx's cache copies the package and its dependencies to a stable folder, keeps
 *     symlinks as links, does nothing the second time, and replaces the copy on a new version
 *   - a run from anywhere else copies nothing; an unrecognised cache layout fails safely and
 *     leaves no half-built folder behind
 *   - clients are detected by their folder or their command on PATH, and nothing else
 *   - the git hook goes into the right folder inside a git worktree, replaces our own block when
 *     its path is old, keeps a colleague's lines, and quotes a path holding `$` safely
 *   - the Claude Code hooks are pointed at the new path when it changes, and another tool's
 *     hook that also runs a cli.js is never touched
 * Known gaps:
 *   - the swap is not tested while a server holds the old files open (Windows would refuse the
 *     rename; the code then keeps the old copy and reports a failure)
 * Added: 2026-12-16
 */
import { test, beforeEach, afterEach, mock } from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { ensureStableCopy } from '../../src/cli/stableCopy.ts';
import { detectInstalled, type Environment } from '../../src/cli/clients.ts';
import { installPostCommitHook, shellQuote } from '../../src/cli/hooks.ts';
import { installClaudeHooks } from '../../src/cli/claudeHooks.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nm-stable-'));
  // git here must never read the developer's own settings (a global core.hooksPath would
  // change what these tests see). Each test file runs in its own process.
  writeFileSync(join(dir, 'empty.gitconfig'), '');
  process.env['GIT_CONFIG_GLOBAL'] = join(dir, 'empty.gitconfig');
  process.env['GIT_CONFIG_NOSYSTEM'] = '1';
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const unixOnly = { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs Unix permissions and a non-root user' };

/** A tree shaped like npx's cache: the package and one dependency side by side. */
function fakeNpxCache(version: string): string {
  const modules = join(dir, '.npm', '_npx', 'abc123', 'node_modules');
  const pkg = join(modules, '@niroai', 'memory');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@niroai/memory', version }));
  writeFileSync(join(pkg, 'dist', 'cli.js'), `// cli ${version}\n`);
  mkdirSync(join(modules, 'yaml'), { recursive: true });
  writeFileSync(join(modules, 'yaml', 'index.js'), '// dep\n');
  mkdirSync(join(modules, '.bin'), { recursive: true });
  const link = join(modules, '.bin', 'niro-memory');
  if (!existsSync(link)) symlinkSync('../@niroai/memory/dist/cli.js', link);
  return join(pkg, 'dist', 'cli.js');
}

// Workflow: someone runs `npx @niroai/memory install`. The hooks it writes must survive npm
// cleaning its cache, so they point at a copy that stays.
test('stableCopy_fromNpxCache_copiesOnceAndReplacesOnNewVersion', { skip: process.platform === 'win32' && 'the fake cache has a symlink, which needs admin rights on Windows' }, () => {
  const app = join(dir, 'home', '.niro-memory', 'app');
  const first = ensureStableCopy(fakeNpxCache('1.0.0'), app);
  assert.equal(first.outcome, 'copied');
  assert.equal(first.cliPath, join(app, 'node_modules', '@niroai', 'memory', 'dist', 'cli.js'));
  assert.ok(existsSync(join(app, 'node_modules', 'yaml', 'index.js')), 'dependencies come along');
  assert.ok(lstatSync(join(app, 'node_modules', '.bin', 'niro-memory')).isSymbolicLink());

  assert.equal(ensureStableCopy(fakeNpxCache('1.0.0'), app).outcome, 'current');

  rmSync(join(dir, '.npm'), { recursive: true, force: true });
  const upgraded = ensureStableCopy(fakeNpxCache('1.1.0'), app);
  assert.equal(upgraded.outcome, 'copied');
  assert.match(readFileSync(upgraded.cliPath, 'utf8'), /cli 1\.1\.0/);
  assert.deepEqual(readdirSync(dirname(app)).sort(), ['app'], 'no .new or .old folder left behind');
});

// Workflow: a global install or a source checkout is already permanent; copying it would only
// waste 31 MB. A cache layout we do not recognise must fail without leaving debris.
test('stableCopy_notFromNpxOrUnrecognised_copiesNothing', () => {
  const app = join(dir, 'app');
  assert.deepEqual(ensureStableCopy('/usr/lib/node_modules/@niroai/memory/dist/cli.js', app), {
    cliPath: '/usr/lib/node_modules/@niroai/memory/dist/cli.js',
    outcome: 'not-needed',
  });
  const odd = join(dir, '_npx', 'x', 'cli.js');
  mkdirSync(dirname(odd), { recursive: true });
  writeFileSync(odd, '');
  const result = ensureStableCopy(odd, app);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.cliPath, odd);
  assert.equal(existsSync(app), false);
});

// Workflow: the wizard ticks the clients a developer actually has. A folder the client creates,
// or its command on PATH, counts; nothing else does.
test('detectInstalled_findsClientsByFolderOrCommand', () => {
  const home = join(dir, 'home');
  const bin = join(dir, 'bin');
  mkdirSync(join(home, '.cursor'), { recursive: true });
  mkdirSync(join(home, '.kiro'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\n');
  chmodSync(join(bin, 'codex'), 0o755);
  const env: Environment = { home, platform: 'linux', vars: { PATH: bin }, run: () => undefined };
  assert.deepEqual(detectInstalled(env), ['codex', 'cursor', 'kiro']);
  assert.deepEqual(detectInstalled({ ...env, home: 'relative' }), [], 'no usable home, no guesses');
});

function gitRepo(): string {
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
  return repo;
}

// Workflow: a developer works in a git worktree, where .git is a file. The hook must go where
// git runs hooks from, not crash trying to create a folder inside a file.
test('postCommitHook_inGitWorktree_goesWhereGitLooks', () => {
  const repo = gitRepo();
  const worktree = join(dir, 'wt');
  execFileSync('git', ['worktree', 'add', '-q', worktree, '-b', 'side'], { cwd: repo });
  const { result, path } = installPostCommitHook(worktree, '/x/cli.js');
  assert.equal(result, 'installed');
  // Compared after following links: git answers with the real folder, and the temp folder is
  // a link on macOS (/var to /private/var) and a short name on Windows (RUNNER~1).
  // .native: the plain call keeps Windows short names (RUNNER~1); the native one expands them.
  assert.equal(fs.realpathSync.native(path), fs.realpathSync.native(join(repo, '.git', 'hooks', 'post-commit')));
});

// Workflow: the hook was written from an npx run whose cache is now gone. Re-running install
// must point it at the new path, keep a colleague's lines, and quote a path safely.
test('postCommitHook_oldPath_isReplacedAndQuotedSafely', () => {
  const repo = gitRepo();
  const hook = join(repo, '.git', 'hooks', 'post-commit');
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, '#!/bin/sh\necho colleague\n');
  installPostCommitHook(repo, '/old/cache/cli.js');
  const odd = '/home/a$(touch pwned)/cli.js';
  assert.equal(installPostCommitHook(repo, odd).result, 'updated');
  const text = readFileSync(hook, 'utf8');
  assert.match(text, /echo colleague/);
  assert.doesNotMatch(text, /old\/cache/);
  assert.ok(text.includes(`node ${shellQuote(odd)} drift`));
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
  assert.equal(installPostCommitHook(repo, odd).result, 'already-installed');
});

// Workflow: Claude Code hooks written before this change point into a cleaned npx cache, and
// another tool has its own `cli.js ... hook prompt` hook. Ours is updated; theirs is untouched.
test('claudeHooks_oldPathUpdated_otherToolsHookUntouched', () => {
  const settings = join(dir, 'settings.json');
  const theirs = 'node "/opt/other-tool/dist/cli.js" hook prompt';
  writeFileSync(
    settings,
    JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: 'node "/home/u/.npm/_npx/1/node_modules/@niroai/memory/dist/cli.js" hook prompt' }] },
          { hooks: [{ type: 'command', command: theirs }] },
        ],
      },
    }),
  );
  // 'linux': the quoting checked below is the Unix one; Windows quoting has its own test.
  const result = installClaudeHooks(settings, '/home/u/.niro-memory/app/node_modules/@niroai/memory/dist/cli.js', 'linux');
  assert.equal(result.result, 'updated');
  const written = JSON.parse(readFileSync(settings, 'utf8')) as { hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> };
  const prompts = written.hooks['UserPromptSubmit']!.flatMap((g) => g.hooks.map((h) => h.command));
  assert.equal(prompts.length, 2, 'updated in place, not added a second time');
  assert.ok(prompts.includes(theirs));
  assert.ok(prompts.some((c) => c.includes("'/home/u/.niro-memory/app/node_modules/@niroai/memory/dist/cli.js' hook prompt # niro-memory")));
});

// Workflow: an upgrade cannot write the new copy (a full disk, a locked folder). The hooks must
// keep pointing at the older copy that works, not move into npx's cache.
test('stableCopy_updateFails_keepsTheOlderCopyRegistered', unixOnly, () => {
  const home = join(dir, 'home');
  const app = join(home, 'app');
  const first = ensureStableCopy(fakeNpxCache('1.0.0'), app);
  assert.equal(first.outcome, 'copied');
  chmodSync(home, 0o555);
  try {
    rmSync(join(dir, '.npm'), { recursive: true, force: true });
    const second = ensureStableCopy(fakeNpxCache('1.1.0'), app);
    assert.equal(second.outcome, 'kept-old');
    assert.equal(second.cliPath, first.cliPath);
    // With no older copy at all, the cache path is all there is, and it says so.
    const none = ensureStableCopy(fakeNpxCache('1.1.0'), join(home, 'other'));
    assert.equal(none.outcome, 'failed');
    assert.match(none.cliPath, /_npx/);
  } finally {
    chmodSync(home, 0o755);
  }
});

// Workflow: an install crashed halfway, leaving a 31 MB half copy, and later a dependency went
// missing from the copy. The next install clears the debris and repairs the copy.
test('stableCopy_leftoversRemovedAndMissingDependencyRepaired', { skip: process.platform === 'win32' && 'symlink in the fake cache' }, () => {
  const app = join(dir, 'home', 'app');
  mkdirSync(join(dir, 'home', 'app.new-999999999'), { recursive: true });
  const cli = fakeNpxCache('1.0.0');
  const pkg = join(dirname(dirname(cli)), 'package.json');
  writeFileSync(pkg, JSON.stringify({ name: '@niroai/memory', version: '1.0.0', dependencies: { yaml: '^2' } }));
  assert.equal(ensureStableCopy(cli, app).outcome, 'copied');
  assert.deepEqual(readdirSync(join(dir, 'home')), ['app']);
  rmSync(join(app, 'node_modules', 'yaml'), { recursive: true });
  writeFileSync(join(dirname(cli), '..', '..', '..', 'yaml', 'package.json'), '{}');
  assert.equal(ensureStableCopy(cli, app).outcome, 'copied', 'a missing dependency is not "current"');
  assert.equal(ensureStableCopy(cli, app).outcome, 'current');
});

// Workflow: NIRO_MEMORY_HOME set to a relative folder. A client started from another folder
// would not find a relative path, so the registered path is absolute.
test('stableCopy_relativeHome_registersAnAbsolutePath', { skip: process.platform === 'win32' && 'symlink in the fake cache' }, () => {
  const before = process.cwd();
  process.chdir(dir);
  try {
    const result = ensureStableCopy(fakeNpxCache('1.0.0'), join('relhome', 'app'));
    assert.ok(isAbsolute(result.cliPath), result.cliPath);
  } finally {
    process.chdir(before);
  }
});

// Workflow: a repository uses Husky (core.hooksPath .husky). Writing there would commit an
// absolute path into the developer's home; a global hooksPath would reach every repository.
// Install writes nothing and hands back the lines instead.
test('postCommitHook_customHooksPath_writesNothingAndReturnsTheLines', () => {
  const repo = gitRepo();
  execFileSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: repo });
  const result = installPostCommitHook(repo, '/x/cli.js');
  assert.equal(result.result, 'custom-hooks-path');
  assert.equal(result.path, '.husky');
  assert.match(result.lines ?? '', /cli\.js' drift/);
  assert.equal(existsSync(join(repo, '.husky')), false);
  assert.equal(existsSync(join(repo, '.git', 'hooks', 'post-commit')), false);
});

// Workflow: the post-commit hook was saved on Windows with CRLF line endings. An old path in it
// must still be replaced, and the file keeps its line endings.
test('postCommitHook_crlfHook_oldPathReplaced', () => {
  const repo = gitRepo();
  installPostCommitHook(repo, '/old/cli.js');
  const hook = join(repo, '.git', 'hooks', 'post-commit');
  writeFileSync(hook, readFileSync(hook, 'utf8').replace(/\n/g, '\r\n'));
  assert.equal(installPostCommitHook(repo, '/new/cli.js').result, 'updated');
  const text = readFileSync(hook, 'utf8');
  assert.doesNotMatch(text, /old\/cli/);
  assert.match(text, /'\/new\/cli\.js' drift >\/dev\/null 2>&1 \|\| true\r\n/);
  assert.equal(installPostCommitHook(repo, '/new/cli.js').result, 'already-installed');
});

/** Make one fs function fail for some calls; named imports of node:fs see it after the sync. */
function failing(name: 'renameSync' | 'rmSync', shouldFail: (path: string, call: number) => boolean, code: string): void {
  const original = fs[name] as (...args: unknown[]) => unknown;
  let call = 0;
  mock.method(fs, name, (...args: unknown[]) => {
    call++;
    if (shouldFail(String(args[0]), call)) throw Object.assign(new Error(`${code} (test)`), { code });
    return original(...args);
  });
  syncBuiltinESMExports();
}

function restoreFs(): void {
  mock.restoreAll();
  syncBuiltinESMExports();
}

// Workflow: on Windows, antivirus holds the folder, so the new copy cannot be put in place and
// the old one cannot be put back either. The old copy must survive, and the next install must
// move it back, because hooks may still point at it.
test('stableCopy_bothRenamesFail_oldCopySurvivesAndIsMovedBackNextTime', { skip: process.platform === 'win32' && 'symlink in the fake cache' }, () => {
  const home = join(dir, 'home');
  const app = join(home, 'app');
  assert.equal(ensureStableCopy(fakeNpxCache('1.0.0'), app).outcome, 'copied');
  rmSync(join(dir, '.npm'), { recursive: true, force: true });
  const newer = fakeNpxCache('1.1.0');
  failing('renameSync', (_path, call) => call >= 2, 'EPERM');
  let result;
  try {
    result = ensureStableCopy(newer, app);
  } finally {
    restoreFs();
  }
  assert.equal(result.outcome, 'failed');
  const left = readdirSync(home);
  assert.deepEqual(left, [`app.old-${process.pid}`], 'the working copy is set aside, not deleted');
  // A later install runs as another process.
  fs.renameSync(join(home, left[0]!), join(home, 'app.old-999999999'));
  rmSync(join(dir, '.npm'), { recursive: true, force: true });
  assert.equal(ensureStableCopy(fakeNpxCache('1.0.0'), app).outcome, 'current');
  assert.deepEqual(readdirSync(home), ['app']);
});

// Workflow: the old copy cannot be deleted after a successful swap (a file still open). That is
// untidy, not fatal: install must carry on and register the new copy.
test('stableCopy_oldCopyCannotBeDeleted_installCarriesOn', { skip: process.platform === 'win32' && 'symlink in the fake cache' }, () => {
  const app = join(dir, 'home', 'app');
  ensureStableCopy(fakeNpxCache('1.0.0'), app);
  rmSync(join(dir, '.npm'), { recursive: true, force: true });
  const newer = fakeNpxCache('1.1.0');
  failing('rmSync', (path) => path.includes('.old-'), 'EBUSY');
  let result;
  try {
    result = ensureStableCopy(newer, app);
  } finally {
    restoreFs();
  }
  assert.equal(result.outcome, 'copied');
  assert.match(readFileSync(result.cliPath, 'utf8'), /cli 1\.1\.0/);
});
