/**
 * Registering this MCP server with the AI clients on a machine.
 *
 * The client list and each client's config location are copied from niro-cli's installer
 * (src/mcp/setup.js, CLIENTS), which has registered with all of them in real use. It is a copy,
 * not a shared package, because this project is TypeScript with almost no dependencies; the
 * duplicate is listed in TODO.md. Decision 01M9ZZH5KM7DNY75NBAJ112KYY.
 *
 * Three ways a client gets registered:
 *   json     this code edits the client's JSON config file
 *   command  this code runs the client's own `mcp add` command, with no shell except on Windows
 *   goose    this code edits Goose's YAML config file
 *
 * Rules every write follows, because these files belong to other programs:
 *   - A file that exists but cannot be parsed, or holds the server list in an unexpected shape,
 *     is never rewritten. The entry to paste is printed instead. (niro-cli starts such a file
 *     afresh, which drops whatever was in it.)
 *   - Only the fields that say what to launch are ours. Anything else in our entry (the user
 *     disabled it, added an env, approved tools) is kept on every later run.
 *   - The first time a file is changed, its content is copied to `<file>.niro-memory.bak`.
 *     Later runs keep that first copy, so the user's original is never overwritten.
 *   - Writes go to a temporary file, created with the original's mode, then renamed over the
 *     real file. A symlinked config is written through the link, not replaced by a plain file.
 *   - Every path must be absolute. A relative one would land in whatever folder the command
 *     happened to run in, possibly inside somebody's repository.
 *   - Running it twice changes nothing the second time.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument, stringify } from 'yaml';

export const SERVER_KEY = 'niro-memory';
export const BACKUP_SUFFIX = '.niro-memory.bak';

/** What the client launches. */
export interface ServerCommand {
  command: string;
  args: string[];
}

/** The machine facts a registration depends on, injectable so tests never touch a real home. */
export interface Environment {
  home: string;
  platform: NodeJS.Platform;
  appData?: string;
  /** Environment variables read here: CLAUDE_CONFIG_DIR, CODEX_HOME, PATH, PATHEXT. */
  vars: Record<string, string | undefined>;
  /** Runs a client's own CLI. Throws with code ENOENT when the CLI is not installed. */
  run: (file: string, args: string[]) => void;
}

export type Outcome = 'registered' | 'updated' | 'already' | 'manual';

export interface Result {
  client: string;
  outcome: Outcome;
  /** The file written or read, when there is one. */
  path?: string;
  /** For 'manual': why it was not done, and what to do by hand. */
  message?: string;
}

interface Entry {
  /** The fields that say what to launch. Compared, and replaced when they differ. */
  core: Record<string, unknown>;
  /** Set only when the entry is new. The user's own values win afterwards. */
  defaults?: Record<string, unknown>;
}

interface JsonClient {
  kind: 'json';
  id: string;
  name: string;
  path: (env: Environment) => string | null;
  topLevelKey?: string;
  entry?: (server: ServerCommand) => Entry;
}

interface CommandClient {
  kind: 'command';
  id: string;
  name: string;
  /** The config file the client's CLI writes, read to tell whether we are already there. */
  path: (env: Environment) => string | null;
  /** What is registered now, or null when nothing is; `{}` when present but unreadable. */
  current: (content: string) => Partial<ServerCommand> | null;
  addCommand: (server: ServerCommand) => [string, string[]];
  /** Only for clients whose remove command is known; others are told to do it by hand. */
  removeCommand?: () => [string, string[]];
}

interface GooseClient {
  kind: 'goose';
  id: string;
  name: string;
  path: (env: Environment) => string | null;
}

export type Client = JsonClient | CommandClient | GooseClient;

/** Only Claude Code has an adapter that shows notes without being asked (design 12.7). */
export const CLIENTS_WITH_HINTS = new Set(['claude-code']);

function platformPath(env: Environment, mac: string[], windows: string[], linux: string[]): string | null {
  if (env.platform === 'darwin') return join(env.home, ...mac);
  if (env.platform === 'win32') return env.appData === undefined ? null : join(env.appData, ...windows);
  return join(env.home, ...linux);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function launchOf(value: unknown): Partial<ServerCommand> {
  if (!isObject(value)) return {};
  const out: Partial<ServerCommand> = {};
  if (typeof value['command'] === 'string') out.command = value['command'];
  if (Array.isArray(value['args'])) out.args = value['args'].map(String);
  return out;
}

/** Our entry in a JSON file with an `mcpServers` map, for the command clients that use one. */
function currentInJson(content: string): Partial<ServerCommand> | null {
  try {
    const parsed: unknown = JSON.parse(content);
    if (!isObject(parsed)) return null;
    const servers = parsed['mcpServers'];
    // Only the user-wide map counts. An entry Claude Code keeps for one project (under
    // `projects`) does not serve the others, and `claude mcp add --scope user` adds the
    // user-wide one beside it without complaint (checked against the real CLI, 2026-12-16).
    if (isObject(servers) && servers[SERVER_KEY] !== undefined) return launchOf(servers[SERVER_KEY]);
    return null;
  } catch {
    return null;
  }
}

/** Our table in Codex's config.toml, read with a pattern; the file is never written here. */
function currentInCodexToml(content: string): Partial<ServerCommand> | null {
  const header = /^\[mcp_servers\.(?:niro-memory|"niro-memory")\]\s*$/m.exec(content);
  if (header === null) return null;
  const body = content.slice(header.index + header[0].length).split(/^\[/m)[0] ?? '';
  const out: Partial<ServerCommand> = {};
  const command = /^\s*command\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/m.exec(body);
  if (command !== null) out.command = JSON.parse(`"${command[1]}"`) as string;
  const args = /^\s*args\s*=\s*(\[.*\])\s*$/m.exec(body);
  if (args !== null) {
    try {
      out.args = (JSON.parse(args[1]!) as unknown[]).map(String);
    } catch {
      // Not plain JSON-compatible TOML. Leave args unknown, which reads as "cannot tell".
    }
  }
  return out;
}

/** A command string for clients that take the whole command as one argument. */
function asOneString(server: ServerCommand): string {
  return [server.command, ...server.args].map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ');
}

const plain = (server: ServerCommand): Record<string, unknown> => ({ command: server.command, args: server.args });

export const CLIENTS: Client[] = [
  {
    kind: 'command',
    id: 'claude-code',
    name: 'Claude Code',
    // CLAUDE_CONFIG_DIR moves the whole config, .claude.json included.
    path: (env) => join(env.vars['CLAUDE_CONFIG_DIR'] ?? env.home, '.claude.json'),
    current: currentInJson,
    addCommand: (s) => ['claude', ['mcp', 'add', '--scope', 'user', SERVER_KEY, '--', s.command, ...s.args]],
    removeCommand: () => ['claude', ['mcp', 'remove', '--scope', 'user', SERVER_KEY]],
  },
  {
    kind: 'command',
    id: 'codex',
    name: 'Codex',
    path: (env) => join(env.vars['CODEX_HOME'] ?? join(env.home, '.codex'), 'config.toml'),
    current: currentInCodexToml,
    addCommand: (s) => ['codex', ['mcp', 'add', SERVER_KEY, '--', s.command, ...s.args]],
    removeCommand: () => ['codex', ['mcp', 'remove', SERVER_KEY]],
  },
  {
    kind: 'json',
    id: 'claude-desktop',
    name: 'Claude Desktop',
    path: (env) =>
      platformPath(
        env,
        ['Library', 'Application Support', 'Claude', 'claude_desktop_config.json'],
        ['Claude', 'claude_desktop_config.json'],
        ['.config', 'claude', 'claude_desktop_config.json'],
      ),
  },
  {
    kind: 'json',
    id: 'cursor',
    name: 'Cursor',
    path: (env) => join(env.home, '.cursor', 'mcp.json'),
    // niro-cli adds this for Cursor only, and Cursor honours it.
    entry: (s) => ({ core: { ...plain(s), transport: 'stdio' } }),
  },
  {
    kind: 'json',
    id: 'windsurf',
    name: 'Windsurf',
    // Under the home folder on every platform. niro-cli uses APPDATA on Windows, which is
    // most likely wrong there; Windsurf's own docs give ~/.codeium/windsurf/mcp_config.json.
    path: (env) => join(env.home, '.codeium', 'windsurf', 'mcp_config.json'),
  },
  {
    kind: 'json',
    id: 'vscode',
    name: 'VS Code',
    path: (env) =>
      platformPath(
        env,
        ['Library', 'Application Support', 'Code', 'User', 'mcp.json'],
        ['Code', 'User', 'mcp.json'],
        ['.config', 'Code', 'User', 'mcp.json'],
      ),
    topLevelKey: 'servers',
    entry: (s) => ({ core: { type: 'stdio', ...plain(s) } }),
  },
  {
    // Written directly rather than through `gemini mcp add`: its argument parser may read the
    // server's own flags (npx's -y, Node's --experimental-strip-types) as its own.
    kind: 'json',
    id: 'gemini-cli',
    name: 'Gemini CLI',
    path: (env) => join(env.home, '.gemini', 'settings.json'),
  },
  {
    kind: 'command',
    id: 'copilot-cli',
    name: 'GitHub Copilot CLI',
    path: (env) => join(env.home, '.copilot', 'mcp-config.json'),
    current: currentInJson,
    addCommand: (s) => ['copilot', ['mcp', 'add', SERVER_KEY, '--', s.command, ...s.args]],
  },
  {
    kind: 'command',
    id: 'factory',
    name: 'Factory (droid)',
    path: (env) => join(env.home, '.factory', 'mcp.json'),
    current: currentInJson,
    // droid takes the whole server command as one argument.
    addCommand: (s) => ['droid', ['mcp', 'add', SERVER_KEY, asOneString(s)]],
  },
  {
    kind: 'goose',
    id: 'goose',
    name: 'Goose',
    path: (env) =>
      env.platform === 'win32'
        ? env.appData === undefined
          ? null
          : join(env.appData, 'Block', 'goose', 'config', 'config.yaml')
        : join(env.home, '.config', 'goose', 'config.yaml'),
  },
  {
    kind: 'json',
    id: 'opencode',
    name: 'OpenCode',
    path: (env) => join(env.home, '.config', 'opencode', 'opencode.json'),
    topLevelKey: 'mcp',
    entry: (s) => ({ core: { type: 'local', command: [s.command, ...s.args] }, defaults: { enabled: true } }),
  },
  {
    kind: 'json',
    id: 'cline',
    name: 'Cline',
    path: (env) => {
      const storage = ['Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'];
      return platformPath(env, ['Library', 'Application Support', ...storage], storage, ['.config', ...storage]);
    },
    entry: (s) => ({ core: plain(s), defaults: { disabled: false, autoApprove: [] } }),
  },
  {
    kind: 'json',
    id: 'kiro',
    name: 'Kiro',
    path: (env) => join(env.home, '.kiro', 'settings', 'mcp.json'),
    // niro-cli approves every tool here because all of Niro's are read only. These are not:
    // record_decision writes into the repository, so each call is left for the user to approve.
    entry: (s) => ({ core: plain(s), defaults: { disabled: false, autoApprove: [] } }),
  },
  {
    kind: 'json',
    id: 'antigravity',
    name: 'Antigravity',
    path: (env) => {
      const legacy = join(env.home, '.gemini', 'antigravity', 'mcp_config.json');
      const unified = join(env.home, '.gemini', 'config', 'mcp_config.json');
      // Older installs used the legacy path. Keep writing there only when it is the one in use.
      return existsSync(legacy) && !existsSync(unified) ? legacy : unified;
    },
  },
];

/**
 * Signs that a client is installed: a folder or file it creates, or its command on PATH. Only
 * existence is checked, nothing is read, so no config content (or key in it) is touched.
 */
const SIGNS: Record<string, { paths?: (env: Environment) => Array<string | null>; commands?: string[] }> = {
  'claude-code': { paths: (env) => [join(env.vars['CLAUDE_CONFIG_DIR'] ?? env.home, '.claude')], commands: ['claude'] },
  codex: { paths: (env) => [env.vars['CODEX_HOME'] ?? join(env.home, '.codex')], commands: ['codex'] },
  'claude-desktop': { paths: (env) => [parentOf(findClient('claude-desktop')!.path(env))] },
  cursor: { paths: (env) => [join(env.home, '.cursor')], commands: ['cursor'] },
  windsurf: { paths: (env) => [join(env.home, '.codeium', 'windsurf')], commands: ['windsurf'] },
  vscode: { paths: (env) => [parentOf(findClient('vscode')!.path(env))], commands: ['code'] },
  'gemini-cli': { paths: (env) => [join(env.home, '.gemini', 'settings.json')], commands: ['gemini'] },
  'copilot-cli': { paths: (env) => [join(env.home, '.copilot')], commands: ['copilot'] },
  factory: { paths: (env) => [join(env.home, '.factory')], commands: ['droid'] },
  goose: { paths: (env) => [parentOf(findClient('goose')!.path(env))], commands: ['goose'] },
  opencode: { paths: (env) => [join(env.home, '.config', 'opencode')], commands: ['opencode'] },
  cline: { paths: (env) => [parentOf(parentOf(findClient('cline')!.path(env)))] },
  kiro: { paths: (env) => [join(env.home, '.kiro')], commands: ['kiro'] },
  antigravity: {
    paths: (env) => [join(env.home, '.gemini', 'antigravity'), join(env.home, '.gemini', 'config', 'mcp_config.json')],
    commands: ['antigravity'],
  },
};

function parentOf(path: string | null): string | null {
  return path === null ? null : dirname(path);
}

function onPath(command: string, env: Environment): boolean {
  const dirs = (env.vars['PATH'] ?? '').split(env.platform === 'win32' ? ';' : delimiter).filter((d) => isAbsolute(d));
  const extensions = env.platform === 'win32' ? (env.vars['PATHEXT'] ?? '.EXE;.CMD;.BAT').split(';') : [''];
  return dirs.some((dir) =>
    extensions.some((ext) => {
      try {
        return statSync(join(dir, `${command}${ext}`)).isFile();
      } catch {
        return false;
      }
    }),
  );
}

/** The ids of the clients that look installed on this machine, in list order. */
export function detectInstalled(env: Environment): string[] {
  if (!isAbsolute(env.home)) return [];
  return CLIENTS.filter((client) => {
    const signs = SIGNS[client.id] ?? {};
    const paths = (signs.paths?.(env) ?? []).filter((p): p is string => p !== null && isAbsolute(p));
    return paths.some((p) => existsSync(p)) || (signs.commands ?? []).some((c) => onPath(c, env));
  }).map((client) => client.id);
}

export function findClient(id: string): Client | undefined {
  return CLIENTS.find((c) => c.id === id);
}

/**
 * What a client should launch.
 *
 * A path inside npx's cache disappears when that cache is cleaned, so a run from npx registers
 * `npx -y @niroai/memory` instead (through `cmd /c` on Windows, where npx is a .cmd file that a
 * client starting the server without a shell cannot run). Anything else (a global install, a
 * source checkout) is registered by its absolute path, with the absolute path of this Node,
 * because desktop apps often start without the shell's PATH and would not find `node`.
 */
export function serverCommand(cliPath: string, nodePath: string = process.execPath, platform: NodeJS.Platform = process.platform): ServerCommand {
  // Either separator, whatever this machine uses, the same test as stableCopy's isInNpxCache.
  if (cliPath.split(/[\\/]/).includes('_npx')) {
    if (platform === 'win32') return { command: 'cmd', args: ['/c', 'npx', '-y', '@niroai/memory'] };
    const npx = join(dirname(nodePath), 'npx');
    return { command: existsSync(npx) ? npx : 'npx', args: ['-y', '@niroai/memory'] };
  }
  const args = cliPath.endsWith('.ts') ? ['--experimental-strip-types', '--no-warnings', cliPath] : [cliPath];
  // A Node that itself came from npx (`npx -p node@22 ...`) lives in the same cache and goes
  // away with it. Found by running the packed tarball through npx on Node 18 and 22.
  const nodeFromCache = nodePath.split(/[\\/]/).includes('_npx');
  return { command: nodeFromCache ? 'node' : nodePath, args };
}

/** The entry for a client that is not on the list, to paste into its MCP settings. */
export function genericSnippet(server: ServerCommand): string {
  return JSON.stringify({ mcpServers: { [SERVER_KEY]: plain(server) } }, null, 2);
}

/**
 * Keep the user's first original; a later run never replaces it. The copy gets the original's
 * mode, because these files often hold other servers' API keys, and sits next to the path the
 * client reads (the link, not its target), so it never lands inside a dotfiles repository.
 */
function keepBackup(path: string, content: string, mode: number | undefined): void {
  const backup = `${path}${BACKUP_SUFFIX}`;
  if (!existsSync(backup)) writeFileSync(backup, content, mode === undefined ? 'utf8' : { encoding: 'utf8', mode });
}

/**
 * Replace a config file safely: through a symlink, keeping the file's mode, with a one-time
 * backup of `before`. Shared with the Claude Code hook installer.
 */
export function writeConfig(path: string, before: string | null, content: string): void {
  // Write through a symlink (a dotfiles repo, for example) instead of replacing the link.
  const target = existsSync(path) ? realpathSync(path) : path;
  mkdirSync(dirname(target), { recursive: true });
  const mode = existsSync(target) ? statSync(target).mode & 0o777 : undefined;
  if (before !== null) keepBackup(path, before, mode);
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, content, mode === undefined ? 'utf8' : { encoding: 'utf8', mode });
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function readIfPresent(path: string): string | null {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

/** Whether every field we set already has the value we want. */
function coreMatches(current: unknown, core: Record<string, unknown>): boolean {
  return isObject(current) && Object.entries(core).every(([k, v]) => isDeepStrictEqual(current[k], v));
}

function registerJson(client: JsonClient, path: string, server: ServerCommand): Result {
  const key = client.topLevelKey ?? 'mcpServers';
  const { core, defaults = {} } = client.entry !== undefined ? client.entry(server) : { core: plain(server) };
  const leaveAlone = (why: string): Result => ({
    client: client.id,
    outcome: 'manual',
    path,
    message: `${why}, so it was left alone. Add this under "${key}":\n${JSON.stringify({ [SERVER_KEY]: { ...core, ...defaults } }, null, 2)}`,
  });
  const before = readIfPresent(path);
  let config: Record<string, unknown> = {};
  if (before !== null && before.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(before);
    } catch {
      return leaveAlone(`could not read ${path} as plain JSON (it may hold comments)`);
    }
    if (!isObject(parsed)) return leaveAlone(`${path} does not hold a JSON object`);
    config = parsed;
  }
  const servers = config[key] ?? {};
  if (!isObject(servers)) return leaveAlone(`"${key}" in ${path} is not a map of servers`);
  const current = servers[SERVER_KEY];
  if (coreMatches(current, core)) return { client: client.id, outcome: 'already', path };
  config[key] = { ...servers, [SERVER_KEY]: { ...defaults, ...(isObject(current) ? current : {}), ...core } };
  writeConfig(path, before, `${JSON.stringify(config, null, 2)}\n`);
  return { client: client.id, outcome: current === undefined ? 'registered' : 'updated', path };
}

function registerGoose(client: GooseClient, path: string, server: ServerCommand): Result {
  const core = { cmd: server.command, args: server.args, type: 'stdio' };
  const defaults = { name: SERVER_KEY, display_name: SERVER_KEY, enabled: true, timeout: 300 };
  const before = readIfPresent(path);
  // parseDocument keeps the user's comments and layout when the file is written back.
  const doc = parseDocument(before ?? '');
  const extensions: unknown = doc.errors.length === 0 ? (doc.toJS() as Record<string, unknown> | null)?.['extensions'] : undefined;
  if (doc.errors.length > 0 || (extensions !== undefined && extensions !== null && !isObject(extensions))) {
    return {
      client: client.id,
      outcome: 'manual',
      path,
      message: `could not read ${path} as YAML with an "extensions" map, so it was left alone. Add this under "extensions":\n${stringify({ [SERVER_KEY]: { ...defaults, ...core } })}`,
    };
  }
  const current = isObject(extensions) ? extensions[SERVER_KEY] : undefined;
  if (coreMatches(current, core)) return { client: client.id, outcome: 'already', path };
  for (const [field, value] of Object.entries({ ...defaults, ...(isObject(current) ? current : {}), ...core })) {
    doc.setIn(['extensions', SERVER_KEY, field], doc.createNode(value));
  }
  writeConfig(path, before, doc.toString());
  return { client: client.id, outcome: current === undefined ? 'registered' : 'updated', path };
}

function shown(file: string, args: string[]): string {
  return [file, ...args].map((part) => (/[\s"']/.test(part) ? JSON.stringify(part) : part)).join(' ');
}

/**
 * One command line for cmd.exe. Backslashes stay as they are (JSON-style escaping would double
 * them, and the client would store the doubled path). A part holding `"` or `%`, which cmd.exe
 * cannot take safely inside quotes, is refused rather than guessed at.
 */
export const UNSAFE_FOR_CMD = 'NIRO_UNSAFE_FOR_CMD';

export function windowsCommandLine(file: string, args: string[]): string {
  return [file, ...args]
    .map((part) => {
      if (/["%]/.test(part)) throw Object.assign(new Error(`cannot pass ${part} safely to cmd.exe`), { code: UNSAFE_FOR_CMD });
      return /[\s&|<>^()]/.test(part) ? `"${part}"` : part;
    })
    .join(' ');
}

function registerCommand(client: CommandClient, path: string, server: ServerCommand, env: Environment): Result {
  const before = readIfPresent(path);
  const current = before === null ? null : client.current(before);
  const [addFile, addArgs] = client.addCommand(server);
  const add = shown(addFile, addArgs);
  let stale = false;
  if (current !== null) {
    // Present. Unchanged, or we cannot tell what it launches: leave it.
    const known = current.command !== undefined && current.args !== undefined;
    if (!known || (current.command === server.command && isDeepStrictEqual(current.args, server.args))) {
      return { client: client.id, outcome: 'already', path };
    }
    stale = true;
    if (client.removeCommand === undefined) {
      return {
        client: client.id,
        outcome: 'manual',
        path,
        message: `it is registered with an old command (${shown(current.command ?? '', current.args ?? [])}). Remove "${SERVER_KEY}" from ${client.name}, then run:\n  ${add}`,
      };
    }
  }
  let removed = false;
  try {
    if (stale && client.removeCommand !== undefined) {
      const [removeFile, removeArgs] = client.removeCommand();
      env.run(removeFile, removeArgs);
      removed = true;
    }
    env.run(addFile, addArgs);
  } catch (error) {
    const said = String((error as { stderr?: unknown }).stderr ?? '').trim().split('\n')[0] ?? '';
    // A config this code could not find (a moved home, a project scope) already has it.
    if (/already exists/i.test(said)) return { client: client.id, outcome: 'already', path };
    const code = (error as NodeJS.ErrnoException).code;
    const why =
      code === 'ENOENT'
        ? `the \`${addFile}\` command was not found`
        : code === UNSAFE_FOR_CMD
          ? `the command holds a quote or a %, which cmd.exe cannot be trusted to pass on (a Node installed under a folder with a space, for example), so it was not run`
          : `\`${addFile} mcp\` failed${said.length > 0 ? ` (${said})` : ''}`;
    const gone = removed ? ' The old entry was already removed, so it is not registered at all until you do.' : '';
    return { client: client.id, outcome: 'manual', path, message: `${why}.${gone} Run this yourself:\n  ${add}` };
  }
  // The client's CLI rewrote its own file. Keep the user's original next to it, as for the others.
  if (before !== null && existsSync(path)) keepBackup(path, before, statSync(realpathSync(path)).mode & 0o777);
  return { client: client.id, outcome: stale ? 'updated' : 'registered', path };
}

/** Register with one client. Never throws for an expected problem: it reports 'manual'. */
export function register(client: Client, server: ServerCommand, env: Environment): Result {
  if (!isAbsolute(env.home)) {
    return { client: client.id, outcome: 'manual', message: 'no usable home folder was found, so nothing was written' };
  }
  const path = client.path(env);
  if (path === null || !isAbsolute(path)) {
    return { client: client.id, outcome: 'manual', message: `no config location is known for ${client.name} on this system` };
  }
  try {
    if (client.kind === 'json') return registerJson(client, path, server);
    if (client.kind === 'goose') return registerGoose(client, path, server);
    return registerCommand(client, path, server, env);
  } catch (error) {
    return { client: client.id, outcome: 'manual', path, message: `could not write ${path}: ${(error as Error).message}` };
  }
}

/** The real machine. */
export function machineEnvironment(): Environment {
  const appData = process.env['APPDATA'];
  const windows = process.platform === 'win32';
  return {
    home: homedir(),
    platform: process.platform,
    ...(appData !== undefined && appData.length > 0 ? { appData } : {}),
    vars: {
      CLAUDE_CONFIG_DIR: process.env['CLAUDE_CONFIG_DIR'],
      CODEX_HOME: process.env['CODEX_HOME'],
      PATH: process.env['PATH'],
      PATHEXT: process.env['PATHEXT'],
    },
    run: (file, args) => {
      // On Windows, npm installs these CLIs as .cmd files, which only a shell can start. The
      // arguments are fixed names and paths, quoted when they hold a space.
      const output = windows
        ? execFileSync(windowsCommandLine(file, args), { shell: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
        : execFileSync(file, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
      for (const line of String(output).split('\n')) if (line.trim().length > 0) process.stdout.write(`    ${line.trim()}\n`);
    },
  };
}
