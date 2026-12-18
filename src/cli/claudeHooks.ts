/**
 * The Claude Code adapter: two hooks and an installer.
 *
 * The prompt-submit hook runs on every user message. It reads the hook input from stdin,
 * takes the current prompt from that input (never from the transcript file, which is
 * written asynchronously and can lag the current turn) and the last assistant message from
 * the transcript, searches by objective, and prints the few lines that stand out. Text a
 * prompt-submit hook prints is shown to the developer and added to the model's context.
 *
 * The pre-edit hook runs before an Edit or Write. It reuses `recall` by file unchanged and
 * returns the result as additional context, without blocking the edit.
 *
 * Both hooks must never be in the way: on any error, or at the time limit, they print
 * nothing and exit 0. The hook is a new process every time, so the "shown once per session"
 * state lives on disk keyed by the session id the hook is handed. See docs/design.md 12.9.
 */
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { shellQuote } from './hooks.ts';
import { writeConfig } from './clients.ts';
import { FileStore } from '../store/fileStore.ts';
import { candidateStores, resolveHome } from '../store/home.ts';
import { findRepoRoot, findStoreRoot } from '../store/paths.ts';
import { registerStore } from '../store/registry.ts';
import { misstepDir } from '../misstep/store.ts';
import { recall } from '../tools/recall.ts';
import { renderObjectiveHits, searchByObjective } from '../retrieval/objective.ts';
import { loadShown, pruneSessions, saveShown } from '../retrieval/shown.ts';
import { captureQuery, pruneCaptures } from '../retrieval/evalSet.ts';
import { logRead } from '../reads.ts';
import { receipt, withReceipt } from '../receipt.ts';

/** What Claude Code puts on a hook's stdin. Only the fields used here. */
export interface HookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
  prompt?: string;
  /** Older name for the prompt field. Both are accepted. */
  user_input?: string;
  tool_name?: string;
  tool_input?: { file_path?: string };
}

export const PROMPT_TAIL = 600;
export const ASSISTANT_TAIL = 700;
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;

/**
 * The last assistant message in a transcript, read from the tail of the file only. A
 * transcript can be tens of megabytes and the hook runs on every prompt.
 */
export function lastAssistantText(transcriptPath: string | undefined): string {
  if (transcriptPath === undefined || !existsSync(transcriptPath)) return '';
  let fd: number | null = null;
  try {
    fd = openSync(transcriptPath, 'r');
    const size = fstatSync(fd).size;
    const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (line === undefined || line.trim().length === 0) continue;
      let parsed: { type?: string; message?: { content?: unknown } };
      try {
        parsed = JSON.parse(line) as typeof parsed;
      } catch {
        continue; // the first line of the tail is usually cut in half
      }
      if (parsed.type !== 'assistant') continue;
      const content = parsed.message?.content;
      if (!Array.isArray(content)) continue;
      const text = content
        .filter((b): b is { type: string; text: string } => typeof b === 'object' && b !== null && (b as { type?: string }).type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      if (text.length > 0) return text;
    }
    return '';
  } catch {
    return '';
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

export function promptOf(input: HookInput): string {
  return (input.prompt ?? input.user_input ?? '').trim();
}

/** The query: the assistant message the user is answering, then the prompt. Tails of each. */
export function buildPromptQuery(prompt: string, assistant: string): string {
  return `${assistant.slice(-ASSISTANT_TAIL)}\n${prompt.slice(-PROMPT_TAIL)}`.trim();
}

function registerOwnStore(cwd: string, env: NodeJS.ProcessEnv): void {
  if (findRepoRoot(cwd) === null) return;
  const storeRoot = findStoreRoot(cwd);
  if (existsSync(storeRoot)) registerStore(storeRoot, env);
}

/** Returns the text to print, or an empty string for silence. */
export function runPromptHook(input: HookInput, env: NodeJS.ProcessEnv = process.env): string {
  const started = Date.now();
  const cwd = input.cwd ?? process.cwd();
  const prompt = promptOf(input);
  if (prompt.length === 0) return '';
  const query = buildPromptQuery(prompt, lastAssistantText(input.transcript_path));
  const sessionId = input.session_id ?? 'unknown';
  registerOwnStore(cwd, env);
  const shown = loadShown(sessionId, env);
  const result = searchByObjective({
    query,
    storeRoots: candidateStores(cwd, env),
    misstepDir: misstepDir(env),
    env,
    exclude: (id) => shown.has(id),
  });
  logRead(
    {
      at: new Date().toISOString(),
      tool: 'topic',
      trigger: 'hook-prompt',
      cwd,
      stores: result.storesSearched,
      matched: result.candidates,
      shown: result.hits.map((h) => h.doc.id),
      query_chars: query.length,
      session: sessionId,
      ms: Date.now() - started,
    },
    env,
  );
  // Kept only when `niro-memory eval --on` has been run: the question, and what was shown,
  // so a later note_used can be paired with it. See retrieval/evalSet.ts.
  captureQuery({ at: new Date().toISOString(), session: sessionId, cwd, query, shown: result.hits.map((h) => h.doc.id) }, env);
  pruneCaptures(env);
  if (result.hits.length === 0) return '';
  for (const hit of result.hits) shown.add(hit.doc.id);
  saveShown(sessionId, shown, env);
  pruneSessions(env);
  const lines = [
    'niro-memory: notes that may bear on this conversation, one line each. Pull one in full with recall(id) only if it looks relevant.',
    '',
    renderObjectiveHits(result.hits),
  ];
  const count = result.hits.length;
  return withReceipt(lines.join('\n'), receipt(`Surfaced ${count} note${count === 1 ? '' : 's'} related to this conversation`));
}

/** Returns the JSON the client expects, or an empty string for silence. */
export async function runEditHook(input: HookInput, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const started = Date.now();
  const cwd = input.cwd ?? process.cwd();
  const file = input.tool_input?.file_path;
  if (file === undefined || file.length === 0) return '';
  const home = resolveHome(cwd, [file]);
  const placed = home.paths[0];
  const relative = placed?.relative ?? file;
  const contexts = [{ store: new FileStore(home.storeRoot), repoRoot: home.repoRoot }];
  const result = await recall(contexts, { file: relative });
  const shown = result.shown ?? [];
  logRead(
    {
      at: new Date().toISOString(),
      tool: 'recall',
      trigger: 'hook-edit',
      cwd,
      stores: 1,
      matched: result.matched ?? 0,
      shown,
      session: input.session_id ?? 'unknown',
      ms: Date.now() - started,
    },
    env,
  );
  if (!result.ok || shown.length === 0) return '';
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: `niro-memory, recorded about ${relative} (read before editing it):\n${result.text}`,
    },
  });
}

// --- the installer ---------------------------------------------------------------------

export const HOOK_TIMEOUT_SECONDS = 5;

interface HookCommand {
  type: string;
  command: string;
  timeout?: number;
}
interface HookGroup {
  matcher?: string;
  hooks: HookCommand[];
}
interface Settings {
  hooks?: Record<string, HookGroup[]>;
  [key: string]: unknown;
}

export function defaultClaudeSettingsPath(): string {
  return join(homedir(), '.claude', 'settings.json');
}

/** What Claude Code calls our plugin: `niro-memory@<marketplace>`. */
const PLUGIN_ID_PREFIX = 'niro-memory@';

export interface ClaudePluginState {
  /** The plugin runs in a session started in this folder: installed for the user or for this
   * project, and switched on at the setting that decides (local, then project, then user). */
  active: boolean;
  /** Installed for the user and switched on in the user settings: it runs in every project
   * that does not switch it off. */
  userWide: boolean;
}

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function enabledIn(path: string, id: string): boolean | undefined {
  const value = (readJsonFile(path) as { enabledPlugins?: Record<string, unknown> } | undefined)?.enabledPlugins?.[id];
  return typeof value === 'boolean' ? value : undefined;
}

function isSameOrInside(dir: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(dir));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Whether the niro-memory Claude Code plugin runs in a session started in `cwd`. The plugin
 * brings its own MCP server and hooks (dist/.claude-plugin/plugin.json), so a hook the wizard
 * wrote earlier into the user settings stays quiet wherever the plugin is active, and every note
 * is shown once. Installs are read from `plugins/installed_plugins.json`: a user install counts
 * everywhere, a project or local install only inside its `projectPath`. Whether it is switched on
 * follows Claude Code's settings order: `.claude/settings.local.json`, then `.claude/settings.json`
 * in the project (the nearest folder from `cwd` up to its git root that sets it), then the user
 * settings. So a
 * project that switches the plugin off keeps the wizard's hooks. Any file that is missing or
 * unreadable counts as not installed. Claude Code keeps its files in CLAUDE_CONFIG_DIR when set.
 */
export function claudePlugin(cwd: string, claudeDir: string = process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude')): ClaudePluginState {
  const none = { active: false, userWide: false };
  const installed = readJsonFile(join(claudeDir, 'plugins', 'installed_plugins.json')) as { plugins?: Record<string, unknown> } | undefined;
  const userSettings = join(claudeDir, 'settings.json');
  let state = none;
  for (const [id, entries] of Object.entries(installed?.plugins ?? {})) {
    if (!id.startsWith(PLUGIN_ID_PREFIX) || !Array.isArray(entries)) continue;
    const scopes = entries as Array<{ scope?: unknown; projectPath?: unknown } | null>;
    const forUser = scopes.some((e) => e?.scope === 'user');
    const forHere = scopes.some(
      (e) => (e?.scope === 'project' || e?.scope === 'local') && typeof e.projectPath === 'string' && isSameOrInside(cwd, e.projectPath),
    );
    const userOn = enabledIn(userSettings, id) === true;
    let decided: boolean | undefined;
    // Only the project's own settings: from cwd up to its git root (cwd alone outside git). A
    // `.claude` folder further up, or the home folder's, is not this project's and must not decide.
    const stop = findRepoRoot(cwd) ?? resolve(cwd);
    const notProject = new Set([resolve(claudeDir), resolve(homedir(), '.claude')]);
    for (let dir = resolve(cwd); decided === undefined; ) {
      const claude = join(dir, '.claude');
      if (!notProject.has(resolve(claude))) {
        decided = enabledIn(join(claude, 'settings.local.json'), id) ?? enabledIn(join(claude, 'settings.json'), id);
      }
      const parent = dirname(dir);
      if (dir === stop || parent === dir) break;
      dir = parent;
    }
    const on = decided ?? userOn;
    state = {
      active: state.active || ((forUser || forHere) && on),
      userWide: state.userWide || (forUser && userOn),
    };
  }
  return state;
}

/** Ends every hook command we write, as a shell comment, so we can tell our hooks apart. */
const OWNER_MARK = '# niro-memory';

/**
 * Whether a hook command is ours. Since install rewrites our hooks' paths, this must never match
 * another tool's hook: so either our marker is on it, or (hooks written before the marker) the
 * path names this package as well as ending in cli.js.
 */
function isOurs(command: string, verb: 'prompt' | 'edit'): boolean {
  if (!new RegExp(`\\bhook ${verb}\\b`).test(command)) return false;
  // `[\\/]+`: hooks written on Windows before the marker stored the path JSON-escaped, `\\\\`.
  return command.trimEnd().endsWith(OWNER_MARK) || /(niro-memory|@niroai[\\/]+memory)[^\s'"]*cli\.(js|ts)/.test(command);
}

/**
 * Adds the two hooks to a settings file, leaving everything else in it exactly as it was.
 * Running it again changes nothing. Somebody else's hooks are never touched. A hook of ours
 * that runs another CLI path (an old npx cache, a moved install) is pointed at the new one,
 * so it never keeps calling a file that is gone. The file is written the way client configs
 * are (src/cli/clients.ts writeConfig): through a symlink, same mode, one backup.
 */
export function installClaudeHooks(
  settingsPath: string,
  cliPath: string,
  platform: NodeJS.Platform = process.platform,
): { result: 'installed' | 'already-installed' | 'updated'; path: string } {
  let settings: Settings = {};
  let before = '';
  if (existsSync(settingsPath)) {
    before = readFileSync(settingsPath, 'utf8');
    settings = before.trim().length === 0 ? {} : (JSON.parse(before) as Settings);
  }
  const hooks = settings.hooks ?? {};
  const node = process.execPath.includes(' ') ? JSON.stringify(process.execPath) : 'node';
  const wanted: Array<{ event: string; matcher?: string; verb: 'prompt' | 'edit' }> = [
    { event: 'UserPromptSubmit', verb: 'prompt' },
    { event: 'PreToolUse', matcher: 'Edit|Write|MultiEdit', verb: 'edit' },
  ];
  let added = 0;
  let changed = 0;
  for (const w of wanted) {
    const groups = hooks[w.event] ?? [];
    // On Windows the hook may run in cmd.exe, where single quotes mean nothing. Plain double
    // quotes work there and in Git Bash, and a Windows path cannot hold `"`. Not JSON quoting:
    // that doubles every backslash, which turns a \\server share into \\\\server in cmd.exe.
    // Everywhere else, single quotes, so a `$` or a backtick in a folder name stays literal.
    const quoted = platform === 'win32' ? `"${cliPath}"` : shellQuote(cliPath);
    const command = `${node} ${quoted} hook ${w.verb} ${OWNER_MARK}`;
    const ours = groups.flatMap((g) => g.hooks).filter((h) => isOurs(h.command, w.verb));
    if (ours.length > 0) {
      for (const h of ours) {
        if (h.command !== command) {
          h.command = command;
          changed++;
        }
      }
      continue;
    }
    const group: HookGroup = { hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS }] };
    if (w.matcher !== undefined) group.matcher = w.matcher;
    groups.push(group);
    hooks[w.event] = groups;
    added++;
  }
  if (added === 0 && changed === 0) return { result: 'already-installed', path: settingsPath };
  settings.hooks = hooks;
  // Through a symlink, keeping the mode (the file's `env` often holds keys), with a backup.
  writeConfig(settingsPath, before.length === 0 ? null : before, `${JSON.stringify(settings, null, 2)}\n`);
  return { result: before.length === 0 ? 'installed' : 'updated', path: settingsPath };
}
