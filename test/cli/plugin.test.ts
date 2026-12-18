/**
 * Tests for: the plugin route (Claude Code, Gemini CLI, Cursor manifests) and how it lives next
 * to the install wizard
 * Type: Unit and Integration (real files, real subprocess for the CLI hook, isolated home)
 * Covers:
 *   - claudePluginEnabled: a user-scope install that is switched on counts; a project-scope
 *     install, a switched-off plugin, another plugin and missing or broken files do not
 *   - the wizard leaves Claude Code alone when the plugin is on, and still does the other clients
 *   - a hook the wizard wrote earlier stays quiet once the plugin is on; the plugin's own hook
 *     (with --plugin) still prints the note
 *   - dist/hooks/hooks.json asks for the same events, matcher and timeout as the wizard writes
 *   - every manifest starts dist/cli.js, the file package.json publishes, and carries
 *     package.json's version; the Claude Code marketplace installs only dist/
 * Known gaps:
 *   - no live Claude Code, Gemini CLI or Cursor session is started here; the Claude Code plugin
 *     was installed by hand into a scratch home (see the commit message)
 *   - the bundled dist/cli.js itself is exercised by CI (scripts/build.mjs --check and the Node 18
 *     package job), not by this file, which runs from src/
 * Added: 2026-12-18
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudePluginEnabled, installClaudeHooks, HOOK_TIMEOUT_SECONDS } from '../../src/cli/claudeHooks.ts';
import { installClients } from '../../src/cli/install.ts';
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
function claudeDir(plugins: Record<string, Array<{ scope: string }>>, enabled: Record<string, boolean>): string {
  const dir = join(home, '.claude');
  mkdirSync(join(dir, 'plugins'), { recursive: true });
  writeFileSync(join(dir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins }));
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: enabled }));
  return dir;
}

// Workflow: someone installed the plugin and later runs the wizard, or still has the wizard's
// hooks from before. Only a plugin that really runs everywhere may silence the older hooks.
test('claudePluginEnabled_onlyAUserScopeInstallThatIsSwitchedOnCounts', () => {
  const id = 'niro-memory@niro-memory';
  assert.equal(claudePluginEnabled(claudeDir({ [id]: [{ scope: 'user' }] }, { [id]: true })), true);
  assert.equal(claudePluginEnabled(claudeDir({ [id]: [{ scope: 'project' }] }, { [id]: true })), false, 'one project only');
  assert.equal(claudePluginEnabled(claudeDir({ [id]: [{ scope: 'user' }] }, { [id]: false })), false, 'switched off');
  assert.equal(claudePluginEnabled(claudeDir({ [id]: [{ scope: 'user' }] }, {})), false, 'never switched on');
  assert.equal(claudePluginEnabled(claudeDir({ 'other@niro-memory': [{ scope: 'user' }] }, { 'other@niro-memory': true })), false);
  // Installed from a fork's marketplace: still ours.
  assert.equal(claudePluginEnabled(claudeDir({ 'niro-memory@fork': [{ scope: 'user' }] }, { 'niro-memory@fork': true })), true);
  assert.equal(claudePluginEnabled(join(home, 'nowhere')), false, 'no Claude Code at all');
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), '{ not json');
  assert.equal(claudePluginEnabled(join(home, '.claude')), false, 'a broken file is not a crash');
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
    claudeDir({ 'niro-memory@niro-memory': [{ scope: 'user' }] }, { 'niro-memory@niro-memory': true });
    // HOME and USERPROFILE point at the scratch home, so the real machine's plugins are never read.
    const env = { ...process.env, NIRO_MEMORY_HOME: join(home, 'nm'), HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude') };
    const run = (session: string, extra: string[]): string =>
      execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', CLI, 'hook', 'prompt', ...extra], {
        input: JSON.stringify({ session_id: session, transcript_path: transcript, cwd: repo.dir, prompt: 'yes please' }),
        cwd: repo.dir, env, encoding: 'utf8',
      });
    assert.equal(run('a', []), '', "the wizard's hook printed while the plugin is on");
    assert.match(run('b', ['--plugin']), new RegExp(id));
    rmSync(join(home, '.claude'), { recursive: true, force: true });
    assert.match(run('c', []), new RegExp(id), 'without the plugin the wizard hook works as before');
  } finally {
    repo.cleanup();
  }
});

// Workflow: the plugin and the wizard must hook the same moments. If one is changed and not the
// other, plugin users and wizard users would silently get different behaviour.
test('hooksJson_sameEventsMatcherAndTimeoutAsTheWizard_runningTheBundledFile', () => {
  const settings = join(home, 'settings.json');
  installClaudeHooks(settings, '/opt/m/dist/cli.js', 'linux');
  type Groups = Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout?: number }> }>>;
  const wizard = (readJson(settings)['hooks'] ?? {}) as Groups;
  const plugin = (readJson(join(ROOT, 'dist', 'hooks', 'hooks.json'))['hooks'] ?? {}) as Groups;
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
  const manifests: Array<[string, string]> = [
    // The Claude Code plugin is dist/ itself (scripts/build.mjs writes this manifest).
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
