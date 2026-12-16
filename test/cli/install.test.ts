/**
 * Tests for: cli/clients, cli/install and cli/choose (the multi-client install wizard)
 * Type: Integration (real files in a temporary home, a real subprocess for the CLI path)
 * Covers:
 *   - a JSON client is registered in an empty home, and a second run changes nothing
 *   - other servers, other keys and the file mode are kept; the original is backed up first
 *   - a file that is not plain JSON (a comment in it) is left byte for byte, with the entry printed
 *   - each client's own shape: VS Code's "servers", OpenCode's command array, Cursor's transport
 *   - a changed entry is reported as updated
 *   - a client registered through its own CLI: the exact command, skipped when already there,
 *     and the command to run by hand when the CLI is not installed
 *   - Goose's YAML: written into an empty file, comments and other extensions kept, a second
 *     run changes nothing, a broken file left alone
 *   - no usable home, or no Windows APPDATA, writes nothing
 *   - what a client launches: npx for a run from npx's cache, the absolute path otherwise
 *   - --client parsing, and the picker's keys
 *   - the summary: Claude Code gets its hooks, other clients are told they get tools only,
 *     "Other" prints an entry to paste
 *   - the user's own fields in our entry survive a re-run; a server list that is not a map, and
 *     a symlinked config, are handled without damage; the first backup is never replaced
 *   - an old entry in a command client is removed and re-added, or explained by hand
 *   - CLAUDE_CONFIG_DIR is honoured, and "already exists" from `mcp add` counts as registered
 *   - the real CLI: --client=cursor writes the file; an unknown client exits 2; with no
 *     terminal and no --client it falls back to Claude Code and exits 0, as install always did
 * Known gaps:
 *   - no live client is started to prove it loads what was written; each shape is copied from
 *     niro-cli, which registers with these clients in real use
 *   - the arrow-key screen drawing needs a terminal and is not exercised; `reduce` holds the logic
 *   - Windows: running a client's `.cmd` CLI without a shell is untested
 * Added: 2026-12-16
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BACKUP_SUFFIX, findClient, register, serverCommand, windowsCommandLine, type Client, type Environment } from '../../src/cli/clients.ts';
import { installClaudeHooks } from '../../src/cli/claudeHooks.ts';
import { installClients, parseClientList } from '../../src/cli/install.ts';
import { reduce, type PickerState } from '../../src/cli/choose.ts';

const SERVER = { command: '/usr/bin/node', args: ['/opt/niro-memory/dist/cli.js'] };

let home: string;
let calls: Array<[string, string[]]>;
let env: Environment;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'nm-install-'));
  calls = [];
  env = { home, platform: 'linux', vars: {}, run: (file, args) => void calls.push([file, args]) };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function client(id: string): Client {
  const found = findClient(id);
  assert.ok(found, `client ${id} exists`);
  return found;
}

const readJson = (path: string): Record<string, Record<string, unknown>> =>
  JSON.parse(readFileSync(path, 'utf8')) as Record<string, Record<string, unknown>>;

// Workflow: a developer with Cursor runs the wizard for the first time, then again after an
// upgrade. The first run must register; the second must not touch the file.
test('install_cursorInEmptyHome_registersThenSecondRunChangesNothing', () => {
  const first = register(client('cursor'), SERVER, env);
  const path = join(home, '.cursor', 'mcp.json');
  assert.equal(first.outcome, 'registered');
  assert.equal(first.path, path);
  assert.deepEqual(readJson(path).mcpServers?.['niro-memory'], { ...SERVER, transport: 'stdio' });
  assert.equal(existsSync(`${path}${BACKUP_SUFFIX}`), false, 'nothing to back up on a new file');

  const before = readFileSync(path, 'utf8');
  const second = register(client('cursor'), SERVER, env);
  assert.equal(second.outcome, 'already');
  assert.equal(readFileSync(path, 'utf8'), before);
  assert.equal(existsSync(`${path}${BACKUP_SUFFIX}`), false, 'an unchanged file is not backed up');
});

// Workflow: a developer already has other MCP servers and settings in Claude Desktop, and a
// file readable only by them. Registering must keep all of it and leave a copy to go back to.
test('install_existingJsonConfig_keepsOtherEntriesAndModeAndBacksUp', () => {
  const path = join(home, '.config', 'claude', 'claude_desktop_config.json');
  mkdirSync(dirname(path), { recursive: true });
  const original = `${JSON.stringify({ mcpServers: { other: { command: 'x' } }, theme: 'dark' }, null, 2)}\n`;
  writeFileSync(path, original);
  chmodSync(path, 0o600);

  const result = register(client('claude-desktop'), SERVER, env);
  assert.equal(result.outcome, 'registered');
  const after = readJson(path);
  assert.deepEqual(after.mcpServers?.['other'], { command: 'x' });
  assert.deepEqual(after.mcpServers?.['niro-memory'], SERVER);
  assert.equal((after as Record<string, unknown>)['theme'], 'dark');
  // Windows has no Unix permission bits to keep; the rest of the test still runs there.
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(readFileSync(`${path}${BACKUP_SUFFIX}`, 'utf8'), original);
});

// Workflow: VS Code's mcp.json allows comments. Rewriting it from a parse that failed would
// drop the developer's whole config, which is what this must never do.
test('install_configThatIsNotPlainJson_isLeftAloneAndEntryPrinted', () => {
  const path = join(home, '.config', 'Code', 'User', 'mcp.json');
  mkdirSync(dirname(path), { recursive: true });
  const original = '{\n  // my servers\n  "servers": {}\n}\n';
  writeFileSync(path, original);

  const result = register(client('vscode'), SERVER, env);
  assert.equal(result.outcome, 'manual');
  assert.match(result.message ?? '', /left alone/);
  assert.match(result.message ?? '', /"niro-memory"/);
  assert.equal(readFileSync(path, 'utf8'), original);
  assert.equal(existsSync(`${path}${BACKUP_SUFFIX}`), false);
});

// Workflow: each client reads its own shape. A Cursor-shaped entry in VS Code or OpenCode is
// silently ignored by that client, so the server would just never appear.
test('install_clientSpecificShapes_vscodeServersAndOpencodeCommandArray', () => {
  register(client('vscode'), SERVER, env);
  register(client('opencode'), SERVER, env);
  register(client('kiro'), SERVER, env);
  assert.deepEqual(readJson(join(home, '.config', 'Code', 'User', 'mcp.json')).servers?.['niro-memory'], { type: 'stdio', ...SERVER });
  assert.deepEqual(readJson(join(home, '.config', 'opencode', 'opencode.json')).mcp?.['niro-memory'], {
    type: 'local',
    command: [SERVER.command, ...SERVER.args],
    enabled: true,
  });
  // Unlike niro-cli, nothing is approved in advance: record_decision writes into the repository.
  assert.deepEqual(readJson(join(home, '.kiro', 'settings', 'mcp.json')).mcpServers?.['niro-memory'], {
    ...SERVER,
    disabled: false,
    autoApprove: [],
  });
});

// Workflow: the package moved (a new Node, a global install after an npx one). The old entry
// points at a path that no longer exists, so it must be replaced, not kept.
test('install_entryPointingElsewhere_isUpdated', () => {
  register(client('windsurf'), { command: 'node', args: ['/old/cli.js'] }, env);
  const result = register(client('windsurf'), SERVER, env);
  assert.equal(result.outcome, 'updated');
  assert.deepEqual(readJson(join(home, '.codeium', 'windsurf', 'mcp_config.json')).mcpServers?.['niro-memory'], SERVER);
});

// Workflow: Codex, Gemini, Copilot, droid and Claude Code own their files and have an
// `mcp add` command. The wizard runs that command, with no shell, and only when needed.
test('install_commandClient_runsItsOwnAddCommandOnlyWhenMissing', () => {
  assert.equal(register(client('codex'), SERVER, env).outcome, 'registered');
  assert.deepEqual(calls, [['codex', ['mcp', 'add', 'niro-memory', '--', SERVER.command, ...SERVER.args]]]);

  calls = [];
  const toml = join(home, '.codex', 'config.toml');
  mkdirSync(dirname(toml), { recursive: true });
  writeFileSync(toml, '[mcp_servers.niro-memory]\ncommand = "node"\n');
  assert.equal(register(client('codex'), SERVER, env).outcome, 'already');
  assert.deepEqual(calls, [], 'not run again when already registered');

  register(client('factory'), { command: '/a b/node', args: ['/x/cli.js'] }, env);
  assert.deepEqual(calls, [['droid', ['mcp', 'add', 'niro-memory', '"/a b/node" /x/cli.js']]], 'droid takes one quoted string');
});

// Workflow: a developer ticks Copilot CLI but never installed it. They must get the exact
// command to run later, not a stack trace and not a false "registered".
test('install_commandClientNotInstalled_reportsTheCommandToRun', () => {
  const missing: Environment = {
    ...env,
    run: () => {
      throw Object.assign(new Error('spawn copilot ENOENT'), { code: 'ENOENT' });
    },
  };
  const result = register(client('copilot-cli'), SERVER, missing);
  assert.equal(result.outcome, 'manual');
  assert.match(result.message ?? '', /`copilot` command was not found/);
  assert.match(result.message ?? '', /copilot mcp add niro-memory -- \/usr\/bin\/node/);
});

// Workflow: Gemini's `mcp add` may read the server's own flags (npx's -y) as its own, so its
// settings file is written directly instead, with no CLI involved.
test('install_gemini_isWrittenDirectlyEvenWithDashedArgs', () => {
  const npxServer = { command: '/usr/bin/npx', args: ['-y', '@niroai/memory'] };
  assert.equal(register(client('gemini-cli'), npxServer, env).outcome, 'registered');
  assert.deepEqual(calls, []);
  assert.deepEqual(readJson(join(home, '.gemini', 'settings.json')).mcpServers?.['niro-memory'], npxServer);
});

// Workflow: the developer turned the server off in Kiro, or gave it an env. A re-run (after an
// upgrade, say) must not switch it back on or drop what they added.
test('install_rerun_keepsTheUsersOwnFieldsInOurEntry', () => {
  const path = join(home, '.kiro', 'settings', 'mcp.json');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ mcpServers: { 'niro-memory': { ...SERVER, disabled: true, env: { X: '1' }, autoApprove: ['why'] } } }));
  assert.equal(register(client('kiro'), SERVER, env).outcome, 'already');
  register(client('kiro'), { command: '/new/node', args: ['/new/cli.js'] }, env);
  assert.deepEqual(readJson(path).mcpServers?.['niro-memory'], {
    command: '/new/node',
    args: ['/new/cli.js'],
    disabled: true,
    env: { X: '1' },
    autoApprove: ['why'],
  });
});

// Workflow: a server list in a shape nobody expects. Merging into it would turn an array into
// an object keyed "0", so the file is left alone.
test('install_serverListThatIsNotAMap_isLeftAlone', () => {
  const path = join(home, '.cursor', 'mcp.json');
  mkdirSync(dirname(path), { recursive: true });
  const original = '{"mcpServers":[{"a":1}]}';
  writeFileSync(path, original);
  assert.equal(register(client('cursor'), SERVER, env).outcome, 'manual');
  assert.equal(readFileSync(path, 'utf8'), original);
});

// Workflow: dotfiles kept in a git repository, with ~/.cursor/mcp.json a symlink into it. The
// entry must land in the real file and the link must stay a link.
test('install_symlinkedConfig_isWrittenThroughTheLink', { skip: process.platform === 'win32' && 'creating symlinks on Windows needs admin rights' }, () => {
  const real = join(home, 'dotfiles', 'cursor-mcp.json');
  mkdirSync(dirname(real), { recursive: true });
  writeFileSync(real, '{"mcpServers":{}}');
  const link = join(home, '.cursor', 'mcp.json');
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(real, link);
  register(client('cursor'), SERVER, env);
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.ok(readJson(real).mcpServers?.['niro-memory']);
  assert.ok(existsSync(`${link}${BACKUP_SUFFIX}`), 'backup beside the link');
  assert.equal(existsSync(`${real}${BACKUP_SUFFIX}`), false, 'never inside the dotfiles folder');
});

// Workflow: a config readable only by its owner, holding another server's API key. Its backup
// must be just as private.
test('install_backupOfPrivateConfig_keepsItsMode', { skip: process.platform === 'win32' && 'Windows has no Unix permission bits' }, () => {
  const path = join(home, '.kiro', 'settings', 'mcp.json');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ mcpServers: { other: { env: { KEY: 'secret' } } } }));
  chmodSync(path, 0o600);
  register(client('kiro'), SERVER, env);
  assert.equal(statSync(`${path}${BACKUP_SUFFIX}`).mode & 0o777, 0o600);
});

// Workflow: on Windows, a client CLI is started through cmd.exe. A path like
// C:\Program Files\nodejs\node.exe must arrive with single backslashes, or the client stores a
// different path and every later run removes and re-adds it.
test('windowsCommandLine_keepsBackslashesAndRefusesUnsafeCharacters', () => {
  assert.equal(
    windowsCommandLine('claude', ['mcp', 'add', 'niro-memory', '--', 'C:\\Program Files\\nodejs\\node.exe', 'C:\\m\\cli.js']),
    'claude mcp add niro-memory -- "C:\\Program Files\\nodejs\\node.exe" C:\\m\\cli.js',
  );
  assert.equal(windowsCommandLine('x', ['a&b']), 'x "a&b"');
  assert.throws(() => windowsCommandLine('x', ['100%']));
});

// Workflow: two changes in a row. The backup must still hold the file as it was before
// niro-memory first touched it, not the in-between version.
test('install_secondChange_keepsTheFirstBackup', () => {
  const path = join(home, '.codeium', 'windsurf', 'mcp_config.json');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{"mine":true}');
  register(client('windsurf'), { command: 'a', args: [] }, env);
  register(client('windsurf'), { command: 'b', args: [] }, env);
  assert.equal(readFileSync(`${path}${BACKUP_SUFFIX}`, 'utf8'), '{"mine":true}');
});

// Workflow: the developer moved from an npx run to a global install. Claude Code still points
// at the old path, so the wizard removes it and adds the new one; for a client whose remove
// command is not known, it says exactly what to do.
test('install_commandClientWithOldEntry_isReplacedOrExplained', () => {
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'niro-memory': { command: 'npx', args: ['-y', '@niroai/memory'] } } }));
  assert.equal(register(client('claude-code'), SERVER, env).outcome, 'updated');
  assert.deepEqual(calls.map(([file, args]) => [file, args.slice(0, 2)]), [
    ['claude', ['mcp', 'remove']],
    ['claude', ['mcp', 'add']],
  ]);

  const copilot = join(home, '.copilot', 'mcp-config.json');
  mkdirSync(dirname(copilot), { recursive: true });
  writeFileSync(copilot, JSON.stringify({ mcpServers: { 'niro-memory': { command: 'old', args: [] } } }));
  const result = register(client('copilot-cli'), SERVER, env);
  assert.equal(result.outcome, 'manual');
  assert.match(result.message ?? '', /old command/);
});

// Workflow: CLAUDE_CONFIG_DIR moves Claude Code's config. The check must read the moved file,
// and if `mcp add` still says the server exists, that is "already", not a failure.
test('install_claudeConfigDirAndAlreadyExists_countAsAlreadyRegistered', () => {
  const moved = join(home, 'claude-config');
  mkdirSync(moved, { recursive: true });
  writeFileSync(join(moved, '.claude.json'), JSON.stringify({ mcpServers: { 'niro-memory': SERVER } }));
  assert.equal(register(client('claude-code'), SERVER, { ...env, vars: { CLAUDE_CONFIG_DIR: moved } }).outcome, 'already');
  assert.deepEqual(calls, []);

  const refuses: Environment = {
    ...env,
    run: () => {
      throw Object.assign(new Error('exit 1'), { stderr: 'MCP server niro-memory already exists in user config\n' });
    },
  };
  assert.equal(register(client('claude-code'), SERVER, refuses).outcome, 'already');
});

// Workflow: Goose keeps hand-edited YAML with comments and other extensions. The wizard adds
// its entry without losing any of that, and a broken file is never rewritten.
test('install_goose_keepsCommentsAndOtherExtensionsAndLeavesBrokenFileAlone', () => {
  const path = join(home, '.config', 'goose', 'config.yaml');
  assert.equal(register(client('goose'), SERVER, env).outcome, 'registered');
  assert.match(readFileSync(path, 'utf8'), /niro-memory:/);
  assert.equal(register(client('goose'), SERVER, env).outcome, 'already');

  writeFileSync(path, '# my goose setup\nGOOSE_MODEL: x\nextensions:\n  developer:\n    enabled: true\n');
  assert.equal(register(client('goose'), SERVER, env).outcome, 'registered');
  const after = readFileSync(path, 'utf8');
  assert.match(after, /# my goose setup/);
  assert.match(after, /developer:\n\s+enabled: true/);
  assert.match(after, /niro-memory:\n\s+name: niro-memory/);

  const broken = 'extensions: [unclosed\n';
  writeFileSync(path, broken);
  const result = register(client('goose'), SERVER, env);
  assert.equal(result.outcome, 'manual');
  assert.equal(readFileSync(path, 'utf8'), broken);
});

// Workflow: HOME is unset or relative (a CI job, a misconfigured shell). Writing anyway would
// put a config file inside whatever folder the command ran in, possibly a repository.
test('install_noUsableHome_writesNothing', () => {
  const relative: Environment = { ...env, home: 'relative/home' };
  const result = register(client('cursor'), SERVER, relative);
  assert.equal(result.outcome, 'manual');
  assert.equal(existsSync(join('relative', 'home')), false);

  const windows: Environment = { ...env, platform: 'win32' };
  assert.equal(register(client('claude-desktop'), SERVER, windows).outcome, 'manual', 'no APPDATA, no guess');
});

// Workflow: most people try it with `npx @niroai/memory install`. A path inside npx's cache
// breaks when that cache is cleaned, so clients must launch npx instead.
test('serverCommand_npxCacheGetsNpxAndOtherPathsGetAbsoluteNode', () => {
  // 'linux' given: the default is the machine's platform, and Windows answers `cmd /c npx`
  // (checked below). Found when CI first ran on Windows, 2026-12-16.
  const fromNpx = serverCommand(`${sep}home${sep}u${sep}.npm${sep}_npx${sep}abc${sep}node_modules${sep}@niroai${sep}memory${sep}dist${sep}cli.js`, '/usr/bin/node', 'linux');
  assert.deepEqual(fromNpx.args, ['-y', '@niroai/memory']);
  assert.match(fromNpx.command, /npx$/);
  assert.deepEqual(serverCommand('C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\1\\node_modules\\@niroai\\memory\\dist\\cli.js', 'C:\\node.exe', 'win32'), {
    command: 'cmd',
    args: ['/c', 'npx', '-y', '@niroai/memory'],
  });
  assert.deepEqual(serverCommand('/opt/m/dist/cli.js', '/usr/bin/node'), { command: '/usr/bin/node', args: ['/opt/m/dist/cli.js'] });
  assert.deepEqual(serverCommand('/src/m/src/cli.ts', '/usr/bin/node').args, ['--experimental-strip-types', '--no-warnings', '/src/m/src/cli.ts']);
  assert.equal(serverCommand('/opt/m/dist/cli.js', '/home/u/.npm/_npx/9f/node_modules/node/bin/node').command, 'node', 'a Node from the npx cache goes with it');
});

// Workflow: scripts and docs name clients with --client. Typos must be caught, not ignored.
test('parseClientList_acceptsCommasAndSpacesAndReportsUnknown', () => {
  assert.deepEqual(parseClientList('cursor,Codex  cursor other'), { ids: ['cursor', 'codex', 'other'], unknown: [] });
  assert.deepEqual(parseClientList('cursr,codex'), { ids: ['codex'], unknown: ['cursr'] });
});

// Workflow: the person ticks several clients in the list. The keys must behave as shown.
test('reduce_spaceTicksAllTogglesAndEnterWithNothingTickedPicksTheCursor', () => {
  const start: PickerState = { cursor: 0, picked: new Set(), count: 3, done: null };
  assert.equal(reduce(start, { name: 'up' }).cursor, 2, 'wraps to the bottom');
  const ticked = reduce(reduce(reduce(start, { name: 'space' }), { name: 'down' }), { name: 'space' });
  assert.deepEqual([...ticked.picked].sort(), [0, 1]);
  assert.deepEqual(reduce(ticked, { name: 'return' }).done, [0, 1]);
  const all = reduce(start, { name: 'a' });
  assert.equal(all.picked.size, 3);
  assert.equal(reduce(all, { name: 'a' }).picked.size, 0, 'a again clears');
  assert.deepEqual(reduce({ ...start, cursor: 2 }, { name: 'return' }).done, [2]);
});

// Workflow: someone picks Claude Code, Cursor and Other in one go. Claude Code gets its hooks
// as well, Cursor's user is told hints need an adapter, and Other prints an entry to paste.
test('installClients_mixedChoice_hooksForClaudeToolsOnlyNoteAndPasteEntry', () => {
  let out = '';
  const settings = join(home, '.claude', 'settings.json');
  const { succeeded } = installClients({
    ids: ['claude-code', 'cursor', 'other'],
    cliPath: '/opt/m/dist/cli.js',
    claudeSettingsPath: settings,
    env,
    write: (text) => void (out += text),
  });
  assert.equal(succeeded, 2);
  assert.equal(calls[0]?.[0], 'claude');
  assert.ok(existsSync(settings), 'Claude Code hooks written');
  assert.match(out, /Cursor: the tools are there/);
  assert.doesNotMatch(out, /Claude Code: the tools are there/);
  assert.match(out, /Any other MCP client/);
  assert.match(out, /Restart each client/);
});

// Workflow: the real command, run the way a person or a script runs it, against a temporary
// home. PATH is an empty folder, so no real client CLI can be reached from the test.
test('cli_install_endToEnd_clientFlagUnknownClientAndNoTerminalDefault', () => {
  const cli = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'cli.ts');
  const cwd = mkdtempSync(join(tmpdir(), 'nm-install-cwd-'));
  // An empty PATH folder: with nvm or Homebrew, real client CLIs sit next to node.
  const emptyBin = mkdtempSync(join(tmpdir(), 'nm-install-bin-'));
  // USERPROFILE too: on Windows os.homedir() reads it, not HOME, and the test must never reach
  // a real profile. SystemRoot is needed for Node to start there at all.
  const childEnv: Record<string, string> = { HOME: home, USERPROFILE: home, NIRO_MEMORY_HOME: join(home, '.niro-memory'), PATH: emptyBin };
  if (process.env['SystemRoot'] !== undefined) childEnv['SystemRoot'] = process.env['SystemRoot'];
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', cli, 'install', ...args], { cwd, env: childEnv, encoding: 'utf8', input: '' });
  try {
    const cursor = run('--client=cursor');
    assert.equal(cursor.status, 0, cursor.stderr);
    assert.ok(existsSync(join(home, '.cursor', 'mcp.json')));

    const bad = run('--client=cursr');
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /unknown client: cursr/);

    const fallback = run();
    assert.match(fallback.stdout, /Claude Code\s+NOT DONE: the `claude` command was not found/);
    assert.ok(existsSync(join(home, '.claude', 'settings.json')), 'hooks still installed, as before');
    assert.equal(fallback.status, 0, 'hooks went in, so exit 0 as install always did');

    assert.match(execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', cli, 'install', '--list'], { cwd, env: childEnv, encoding: 'utf8' }), /antigravity\s+Antigravity/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(emptyBin, { recursive: true, force: true });
  }
});

// Workflow: someone once ran `claude mcp add` inside one project, which stores the entry for that
// project only. Install must still add the user-wide entry, or every other project lacks the tools.
test('install_claudeProjectOnlyEntry_stillAddsUserWideEntry', () => {
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { '/work/a': { mcpServers: { 'niro-memory': SERVER } } } }));
  assert.equal(register(client('claude-code'), SERVER, env).outcome, 'registered');
  assert.deepEqual(calls[0], ['claude', ['mcp', 'add', '--scope', 'user', 'niro-memory', '--', ...[SERVER.command, ...SERVER.args]]]);
});

// Workflow: Factory on Windows with Node in "C:\Program Files". The one-string command holds
// quotes, which cmd.exe cannot be trusted with; the user gets a clear reason and the command.
test('install_droidOnWindowsWithSpacedNode_explainsInsteadOfFailingOddly', () => {
  const windows: Environment = { ...env, platform: 'win32', run: (file, args) => void windowsCommandLine(file, args) };
  const result = register(client('factory'), { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\m\\cli.js'] }, windows);
  assert.equal(result.outcome, 'manual');
  assert.match(result.message ?? '', /cmd\.exe/);
  assert.match(result.message ?? '', /droid mcp add/);
});

// Workflow: Claude Code's settings.json is a link into a dotfiles repository and is private
// (its `env` can hold keys). Updating our hooks must write through the link, keep the mode,
// and keep the user's original once.
test('claudeHooks_symlinkedPrivateSettings_keepLinkModeAndBackup', { skip: process.platform === 'win32' && 'symlinks and Unix modes' }, () => {
  const real = join(home, 'dotfiles', 'settings.json');
  mkdirSync(dirname(real), { recursive: true });
  writeFileSync(real, '{"env":{"A":"x"}}\n', { mode: 0o600 });
  chmodSync(real, 0o600);
  const link = join(home, '.claude', 'settings.json');
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(real, link);
  assert.equal(installClaudeHooks(link, '/opt/m/dist/cli.js', 'linux').result, 'updated');
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(statSync(real).mode & 0o777, 0o600);
  assert.match(readFileSync(real, 'utf8'), /hook prompt/);
  assert.equal(readFileSync(`${link}${BACKUP_SUFFIX}`, 'utf8'), '{"env":{"A":"x"}}\n');
});

// Workflow: hooks written on Windows before this change stored the path JSON-escaped, with
// doubled backslashes. Re-running install must update that hook, not add a second one.
test('claudeHooks_oldWindowsHook_isUpdatedNotDuplicated', () => {
  const settings = join(home, 'settings.json');
  const oldPath = 'C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\1\\node_modules\\@niroai\\memory\\dist\\cli.js';
  const old = `node ${JSON.stringify(oldPath)} hook prompt`;
  writeFileSync(settings, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: old }] }] } }));
  installClaudeHooks(settings, 'C:\\Users\\u\\.niro-memory\\app\\node_modules\\@niroai\\memory\\dist\\cli.js', 'win32');
  const written = JSON.parse(readFileSync(settings, 'utf8')) as { hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> };
  const prompts = written.hooks['UserPromptSubmit']!.flatMap((g) => g.hooks.map((h) => h.command));
  assert.equal(prompts.length, 1);
  // Plain double quotes, single backslashes: JSON quoting would double them for cmd.exe.
  assert.ok(prompts[0]?.startsWith('node "C:\\Users\\u\\.niro-memory\\app\\'), prompts[0]);
  assert.match(prompts[0] ?? '', /cli\.js" hook prompt # niro-memory$/);
});
