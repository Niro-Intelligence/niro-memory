/**
 * Tests for: the plugin route (Claude Code, Gemini CLI, Cursor manifests) and how it lives next
 * to the install wizard
 * Type: Unit and Integration (real files, real subprocess for the CLI hook, isolated home)
 * Covers:
 *   - claudePlugin: active for a user install that is switched on, and inside its project for a
 *     project or local install; project and local settings decide over the user settings;
 *     another plugin and missing or broken files do not count
 *   - the wizard leaves Claude Code alone when the plugin is on, and still does the other clients
 *   - a hook the wizard wrote earlier stays quiet once the plugin is on; the plugin's own hook
 *     (with --plugin) still prints the note
 *   - the plugin's hooks (scripts/plugin-files.mjs) ask for the same events, matcher and timeout as
 *     the wizard writes
 *   - every manifest starts dist/cli.js, the file package.json publishes, and carries
 *     package.json's version; the Claude Code marketplace installs only dist/
 *   - the release rule (scripts/check-release.mjs), read from a real git history: dist/ stays as
 *     the last release left it, the last release is higher than every earlier one, a broken commit
 *     stays reported, and a shallow clone is refused
 * Known gaps:
 *   - no live Claude Code, Gemini CLI or Cursor session is started here; the Claude Code plugin
 *     was installed by hand into a scratch home (see the commit message)
 *   - the bundled dist/cli.js itself is exercised by CI (the Node 18 package job builds and starts
 *     it), not by this file, which runs from src/; scripts/build.mjs --check is run by CI at a
 *     release, not here; rebuilding the last release in a temporary worktree (check-release.mjs,
 *     lastReleaseBuildsAsCommitted) needs the real build and is tried by hand in a scratch clone
 * Added: 2026-12-18
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudePlugin, installClaudeHooks, HOOK_TIMEOUT_SECONDS } from '../../src/cli/claudeHooks.ts';
import { installClients } from '../../src/cli/install.ts';
// @ts-expect-error: plain JavaScript build scripts, without type declarations
import { pluginHooks, pluginManifest } from '../../scripts/plugin-files.mjs';
// @ts-expect-error: as above
import { compareVersions, decide, releaseState } from '../../scripts/check-release.mjs';
import type { Environment } from '../../src/cli/clients.ts';
import { FileStore } from '../../src/store/fileStore.ts';
import { emptySignals, type MemoryRecord } from '../../src/record/types.ts';
import { ulid } from '../../src/store/ulid.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const CLI = join(ROOT, 'src', 'cli.ts');
const readJson = (path: string): Record<string, unknown> => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'nm-plugin-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** A Claude Code config folder as Claude Code leaves it after `/plugin install`. */
function claudeDir(plugins: Record<string, Array<{ scope: string; projectPath?: string }>>, enabled: Record<string, boolean>): string {
  const dir = join(home, '.claude');
  mkdirSync(join(dir, 'plugins'), { recursive: true });
  writeFileSync(join(dir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins }));
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: enabled }));
  return dir;
}

/** A project's own .claude settings file, as `/plugin install --scope project|local` writes it. */
function projectSetting(project: string, file: 'settings.json' | 'settings.local.json', enabled: Record<string, boolean>): void {
  mkdirSync(join(project, '.claude'), { recursive: true });
  writeFileSync(join(project, '.claude', file), JSON.stringify({ enabledPlugins: enabled }));
}

const ID = 'niro-memory@niro-memory';

// Workflow: someone installed the plugin and still has the wizard's hooks from before. The older
// hooks may stay quiet only where the plugin really runs, or a note shows twice (both hooks run at
// the same moment) or not at all.
test('claudePlugin_activeOnlyWhereClaudeCodeRunsIt', () => {
  const project = join(home, 'work', 'app');
  const elsewhere = join(home, 'work', 'other');
  mkdirSync(join(project, 'src'), { recursive: true });
  mkdirSync(join(project, '.git'), { recursive: true });
  mkdirSync(elsewhere, { recursive: true });
  const both = (state: { active: boolean; userWide: boolean }): string => `${state.active}/${state.userWide}`;

  let dir = claudeDir({ [ID]: [{ scope: 'user' }] }, { [ID]: true });
  assert.equal(both(claudePlugin(elsewhere, dir)), 'true/true', 'user install, switched on');
  dir = claudeDir({ [ID]: [{ scope: 'user' }] }, { [ID]: false });
  assert.equal(both(claudePlugin(elsewhere, dir)), 'false/false', 'switched off');
  dir = claudeDir({ [ID]: [{ scope: 'user' }] }, {});
  assert.equal(both(claudePlugin(elsewhere, dir)), 'false/false', 'never switched on');

  // Installed for one project only: active in it and below it, not elsewhere, never user-wide.
  dir = claudeDir({ [ID]: [{ scope: 'project', projectPath: project }] }, {});
  projectSetting(project, 'settings.json', { [ID]: true });
  assert.equal(both(claudePlugin(join(project, 'src'), dir)), 'true/false', 'project install, inside it');
  assert.equal(both(claudePlugin(elsewhere, dir)), 'false/false', 'project install, another project');
  rmSync(join(project, '.claude'), { recursive: true, force: true });

  // A local install records its switch in settings.local.json.
  dir = claudeDir({ [ID]: [{ scope: 'local', projectPath: project }] }, {});
  projectSetting(project, 'settings.local.json', { [ID]: true });
  assert.equal(claudePlugin(project, dir).active, true, 'local install');
  rmSync(join(project, '.claude'), { recursive: true, force: true });

  // On for the user, switched off in one project: there the older hooks must keep working.
  dir = claudeDir({ [ID]: [{ scope: 'user' }] }, { [ID]: true });
  projectSetting(project, 'settings.json', { [ID]: false });
  assert.equal(both(claudePlugin(project, dir)), 'false/true', 'switched off for this project');
  projectSetting(project, 'settings.local.json', { [ID]: true });
  assert.equal(claudePlugin(project, dir).active, true, 'settings.local.json wins over settings.json');
  rmSync(join(project, '.claude'), { recursive: true, force: true });

  // A .claude folder above the project's git root is not the project's, and must not switch the
  // plugin on (found in review: on Windows the temp folder sits under the real home folder).
  dir = claudeDir({ [ID]: [{ scope: 'user' }] }, { [ID]: false });
  projectSetting(join(home, 'work'), 'settings.json', { [ID]: true });
  assert.equal(claudePlugin(project, dir).active, false, 'a parent folder above the git root decided');
  assert.equal(claudePlugin(join(project, 'src'), dir).active, false);
  rmSync(join(home, 'work', '.claude'), { recursive: true, force: true });

  dir = claudeDir({ 'other@niro-memory': [{ scope: 'user' }] }, { 'other@niro-memory': true });
  assert.equal(claudePlugin(elsewhere, dir).active, false, 'another plugin');
  dir = claudeDir({ 'niro-memory@fork': [{ scope: 'user' }] }, { 'niro-memory@fork': true });
  assert.equal(claudePlugin(elsewhere, dir).active, true, "installed from a fork's marketplace: still ours");
  assert.equal(claudePlugin(elsewhere, join(home, 'nowhere')).active, false, 'no Claude Code at all');
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), '{ not json');
  assert.equal(claudePlugin(elsewhere, join(home, '.claude')).active, false, 'a broken file is not a crash');
});

// Workflow: the plugin is installed, then the person runs `npx @niroai/memory install` and ticks
// Claude Code and Cursor. Claude Code must not get a second server and a second set of hooks;
// Cursor is registered as usual.
test('installClients_pluginOn_leavesClaudeCodeAloneAndRegistersTheRest', () => {
  const calls: Array<[string, string[]]> = [];
  const env: Environment = { home, platform: 'linux', vars: {}, run: (file, args) => void calls.push([file, args]) };
  const settings = join(home, '.claude', 'settings.json');
  let out = '';
  const { succeeded, hooksInstalled } = installClients({
    ids: ['claude-code', 'cursor'],
    cliPath: '/opt/m/dist/cli.js',
    claudeSettingsPath: settings,
    env,
    write: (text) => void (out += text),
    claudePlugin: true,
  });
  assert.equal(calls.length, 0, '`claude mcp add` must not run');
  assert.equal(hooksInstalled, false);
  assert.throws(() => readFileSync(settings), 'no hooks written into settings.json');
  assert.match(out, /Claude Code\s+left alone: the niro-memory plugin is installed/);
  assert.equal(succeeded, 1, 'Cursor');
  assert.ok(readJson(join(home, '.cursor', 'mcp.json'))['mcpServers'], 'Cursor registered');
});

// Workflow: a developer used the wizard last month (its hooks are in settings.json) and has now
// installed the plugin. Both hooks fire on every prompt; the note must be shown once, by the
// plugin's hook.
test('cliHook_pluginOn_theWizardsHookIsQuietAndThePluginsHookPrints', async () => {
  const repo: TempRepo = tempRepo('tiny-java');
  try {
    // The prompt hook shows a note only when it stands out from the rest of the store, so the
    // store needs a few unrelated notes besides the one the prompt is about (as in claudeHooks.test.ts).
    const store = new FileStore(repo.storeRoot);
    const note = (type: string, file: string, body: string): Promise<unknown> => {
      const record: MemoryRecord = { id: ulid(), type, scope: 'file', status: 'active', tier: 'shared', provenance: 'derived',
        anchors: [{ repo: 'fx', file, kind: 'file' }], signals: emptySignals(), created: new Date().toISOString(), body };
      return store.write(record).then(() => record.id);
    };
    const id = (await note('rejected-alternative', 'src/import/signals.ts',
      'Co-change coupling was built into the importer, measured, shipped, and then removed. Do not add it back without a new argument.')) as string;
    await note('decision', 'src/billing/Invoice.ts', 'Invoices are generated monthly and the currency comes from the customer record, never from the browser locale.');
    await note('decision', 'src/auth/Session.ts', 'Sessions expire after twelve hours because an issued token cannot be revoked once it is out.');
    await note('decision', 'src/log/Logger.ts', 'Log lines carry ids and never content, because the log ships to a third party.');
    const transcript = join(home, 't.jsonl');
    writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Shall I add co-change coupling detection to the importer?' }] } })}\n`);
    claudeDir({ [ID]: [{ scope: 'user' }] }, { [ID]: true });
    // HOME and USERPROFILE point at the scratch home, so the real machine's plugins are never read.
    const env = { ...process.env, NIRO_MEMORY_HOME: join(home, 'nm'), HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude') };
    const run = (session: string, extra: string[]): string =>
      execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', CLI, 'hook', 'prompt', ...extra], {
        input: JSON.stringify({ session_id: session, transcript_path: transcript, cwd: repo.dir, prompt: 'yes please' }),
        cwd: repo.dir, env, encoding: 'utf8',
      });
    assert.equal(run('a', []), '', "the wizard's hook printed while the plugin is on");
    assert.match(run('b', ['--plugin']), new RegExp(id));
    // Installed for this one project only: the wizard's hook is quiet here too.
    claudeDir({ 'niro-memory@niro-memory': [{ scope: 'project', projectPath: repo.dir }] }, {});
    projectSetting(repo.dir, 'settings.json', { 'niro-memory@niro-memory': true });
    assert.equal(run('d', []), '', "the wizard's hook printed in a project where the plugin is installed");
    rmSync(join(repo.dir, '.claude'), { recursive: true, force: true });
    rmSync(join(home, '.claude'), { recursive: true, force: true });
    assert.match(run('c', []), new RegExp(id), 'without the plugin the wizard hook works as before');
  } finally {
    repo.cleanup();
  }
});

// Workflow: the plugin and the wizard must hook the same moments. If one is changed and not the
// other, plugin users and wizard users would silently get different behaviour. Read from the
// definition the build writes, not from dist/, which changes only at a release.
test('hooksJson_sameEventsMatcherAndTimeoutAsTheWizard_runningTheBundledFile', () => {
  const settings = join(home, 'settings.json');
  installClaudeHooks(settings, '/opt/m/dist/cli.js', 'linux');
  type Groups = Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout?: number }> }>>;
  const wizard = (readJson(settings)['hooks'] ?? {}) as Groups;
  const plugin = (pluginHooks()['hooks'] ?? {}) as Groups;
  assert.deepEqual(Object.keys(plugin).sort(), Object.keys(wizard).sort());
  for (const [event, groups] of Object.entries(plugin)) {
    assert.equal(groups.length, 1, event);
    assert.equal(groups[0]?.matcher, wizard[event]?.[0]?.matcher, `${event} matcher`);
    const hook = groups[0]?.hooks[0];
    assert.equal(hook?.timeout, HOOK_TIMEOUT_SECONDS, `${event} timeout`);
    const verb = event === 'UserPromptSubmit' ? 'prompt' : 'edit';
    assert.equal(hook?.command, `node "\${CLAUDE_PLUGIN_ROOT}/cli.js" hook ${verb} --plugin`);
  }
});

// Workflow: a release. Every client reads its own manifest; each must start the file npm
// publishes and the repository commits, and say the same version as package.json.
test('manifests_allStartDistCliJsAndCarryPackageJsonsVersion', () => {
  const pkg = readJson(join(ROOT, 'package.json'));
  assert.ok((pkg['files'] as string[]).includes('dist/cli.js'));
  assert.equal((pkg['bin'] as Record<string, string>)['niro-memory'], 'dist/cli.js');
  // The Claude Code plugin is dist/ itself; scripts/build.mjs writes its manifest from this.
  const built = pluginManifest(pkg) as Record<string, unknown>;
  assert.equal(built['description'], pkg['description']);
  assert.deepEqual(built['mcpServers'], { 'niro-memory': { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/cli.js'] } });
  assert.equal('hooks' in built, false, 'Claude Code finds hooks/hooks.json by itself');
  const manifests: Array<[string, string]> = [
    // The committed copy: it and package.json change version together, in a release.
    ['dist/.claude-plugin/plugin.json', '${CLAUDE_PLUGIN_ROOT}/cli.js'],
    ['gemini-extension.json', '${extensionPath}${/}dist${/}cli.js'],
    ['.cursor-plugin/plugin.json', '${CURSOR_PLUGIN_ROOT}/dist/cli.js'],
  ];
  for (const [file, path] of manifests) {
    const manifest = readJson(join(ROOT, file));
    assert.equal(manifest['version'], pkg['version'], `${file} version`);
    const server = (manifest['mcpServers'] as Record<string, { command: string; args: string[] }>)['niro-memory'];
    assert.deepEqual(server, { command: 'node', args: [path] }, file);
  }
  const market = readJson(join(ROOT, '.claude-plugin', 'marketplace.json'));
  assert.deepEqual((market['plugins'] as Array<{ name: string; source: string }>).map((p) => [p.name, p.source]), [['niro-memory', './dist']]);
});

// Workflow: the person runs the real wizard command with the plugin installed. The CLI must read
// the plugin state from the folder Claude Code uses (CLAUDE_CONFIG_DIR, or the folder of
// --settings) and pass it on; checked through the real command, not by calling installClients.
test('cliInstall_pluginOnForTheUser_claudeCodeLeftAloneThroughTheRealCommand', () => {
  claudeDir({ [ID]: [{ scope: 'user' }] }, { [ID]: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, NIRO_MEMORY_HOME: join(home, 'nm'), CLAUDE_CONFIG_DIR: join(home, '.claude'), PATH: '' };
  const install = (args: string[]): string =>
    execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', CLI, 'install', '--client=claude-code', '--cli=/opt/m/dist/cli.js', ...args], {
      cwd: home, env, encoding: 'utf8',
    });
  assert.match(install([]), /Claude Code\s+left alone/, 'found through CLAUDE_CONFIG_DIR');
  const other = join(home, 'elsewhere');
  mkdirSync(other, { recursive: true });
  assert.match(install([`--settings=${join(home, '.claude', 'settings.json')}`]), /Claude Code\s+left alone/, 'found through --settings');
  const out = install([`--settings=${join(other, 'settings.json')}`]);
  assert.doesNotMatch(out, /left alone/, 'a settings folder without the plugin');
  assert.ok(readJson(join(other, 'settings.json'))['hooks'], 'the wizard wrote its hooks there');
});

// Workflow: a contributor rebuilds dist/ and commits it with an ordinary change, and a release
// later rebuilds it with a new version. Only the release may change dist/, because plugin users
// install dist/ straight from the default branch: otherwise two people on one version could run
// different code. Read from a real git history, the way CI reads it. Found in review: a check
// measured only from the previous push forgot a broken commit at the next push, and let a
// version go down; so every commit is compared with the last release in its own history.
test('releaseRule_distChangesOnlyTogetherWithANewVersion', () => {
  const repo = join(home, 'rel');
  mkdirSync(join(repo, 'dist'), { recursive: true });
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (version: string, bundle: string | undefined, message: string): string => {
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ version }));
    if (bundle !== undefined) writeFileSync(join(repo, 'dist', 'cli.js'), bundle);
    writeFileSync(join(repo, 'src.txt'), message);
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const rule = (): string => decide(releaseState(repo));
  git('init', '-q');
  commit('0.1.0', undefined, 'before any bundle');
  assert.equal(rule(), 'compare', 'no bundle yet: dist/ must match a fresh build');
  commit('0.1.0', 'bundle 1', 'first bundle, no release yet');
  assert.equal(rule(), 'compare', 'until the first release with a bundle, dist/ follows src/');
  const release = commit('0.2.0', 'bundle 2', 'release 0.2.0');
  assert.equal(rule(), 'compare', 'a release: dist/ must match a fresh build');
  assert.equal(releaseState(repo).lastRelease, release);
  commit('0.2.0', undefined, 'source change only');
  assert.equal(rule(), 'nothing', 'source moves on, dist/ stays');
  commit('0.2.0', 'bundle 3', 'rebuilt dist/ by hand');
  assert.equal(rule(), 'dist', 'dist/ changed without a new version');
  commit('0.2.0', undefined, 'the next push changes only source');
  assert.equal(rule(), 'dist', 'a later commit still reports the broken dist/');
  git('checkout', release, '--', 'dist');
  git('commit', '-q', '-m', 'put dist/ back');
  assert.equal(rule(), 'nothing', 'putting dist/ back clears it');

  // A merge from a side branch that changed dist/ counts on main's own line.
  git('checkout', '-q', '-b', 'side');
  commit('0.2.0', 'bundle 4', 'side branch rebuilt dist/');
  git('checkout', '-q', '-');
  git('merge', '-q', '--no-ff', '-m', 'merge side', 'side');
  assert.equal(rule(), 'dist', 'merged in from a side branch');
  git('reset', '-q', '--hard', 'HEAD~1');
  // A release prepared on a branch and merged: on main the merge commit is the release, and it
  // is the one compared with a fresh build (read along main's own line, first parents only).
  git('checkout', '-q', '-b', 'side2');
  commit('0.2.5', 'bundle 4b', 'release 0.2.5 prepared on a branch');
  git('checkout', '-q', '-');
  git('merge', '-q', '--no-ff', '-m', 'merge release 0.2.5', 'side2');
  assert.equal(releaseState(repo).lastRelease, git('rev-parse', 'HEAD'), 'the merge is the release on main');
  assert.equal(rule(), 'compare', 'the merged release is compared with a fresh build');
  git('reset', '-q', '--hard', 'HEAD~1');

  commit('0.1.5', 'bundle 5', 'version goes down (a revert of a release looks like this)');
  assert.equal(rule(), 'version', 'a lower version');
  commit('0.1.5', undefined, 'source change only');
  assert.equal(rule(), 'version', 'a later commit still reports the version that went down');
  commit('0.3.0', 'bundle 6', 'a new, higher release');
  assert.equal(rule(), 'compare', 'a higher release clears it, so main is not red for good');

  // A shallow clone sees its oldest commit as the first of all, which would count as a release.
  const shallow = join(home, 'shallow');
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${repo}`, shallow]);
  assert.throws(() => releaseState(shallow), /shallow/);
  // A version used by two releases in a row (package.json removed in between, then put back).
  const at = (version: string) => ({ sha: version, version });
  assert.equal(decide({ releases: [at('0.2.0'), at('0.2.0')], releaseIsHead: true, distAtHead: 'a', distAtRelease: 'a' }), 'version');
});

// Workflow: a release must raise the version, pre-releases included, or two bundles share one.
test('compareVersions_ordersReleasesAndPreReleases', () => {
  assert.equal(compareVersions('0.2.0', '0.10.0'), -1, 'numbers, not text');
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1, 'a pre-release comes before its release');
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-rc.2'), -1);
  assert.equal(compareVersions('2.0.0', '1.9.9'), 1);
  // Found in review: pre-release parts compare one by one, numbers as numbers, and a dash inside
  // a pre-release is part of it.
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.equal(compareVersions('1.0.0-rc-1', '1.0.0-rc-2'), -1);
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1, 'fewer parts come first');
  assert.equal(compareVersions('1.0.0-1', '1.0.0-alpha'), -1, 'numbers come before words');
  assert.equal(compareVersions('1.0.0-1', '1.0.0--x'), -1, 'even a word that sorts first as text');
  assert.equal(compareVersions('1.0.0+build.5', '1.0.0'), 0, 'build metadata is ignored');
});
