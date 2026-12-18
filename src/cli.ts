#!/usr/bin/env node
/**
 * Entry point. With no arguments it runs the MCP server over stdio, which is what an agent
 * client launches. The other commands are for the git hook, the agent hooks, the installer,
 * and for looking at the store and at what was read from it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_NAME, SERVER_VERSION, startServer } from './server.ts';
import { findRepoRoot, findStoreRoot } from './store/paths.ts';
import { registerStore } from './store/registry.ts';
import { candidateStores } from './store/home.ts';
import { formatDriftReport, runDrift } from './cli/drift.ts';
import { generateIndex } from './cli/indexGen.ts';
import { installPostCommitHook } from './cli/hooks.ts';
import { CLIENTS, detectInstalled, machineEnvironment } from './cli/clients.ts';
import { ensureStableCopy } from './cli/stableCopy.ts';
import { userDir } from './store/userDir.ts';
import { chooseMany } from './cli/choose.ts';
import { OTHER, clientListText, installClients, parseClientList } from './cli/install.ts';
import {
  claudePlugin,
  defaultClaudeSettingsPath,
  runEditHook,
  runPromptHook,
  type HookInput,
} from './cli/claudeHooks.ts';
import { MisstepStore, misstepDir } from './misstep/store.ts';
import { formatImportReport, runImport } from './import/run.ts';
import { listReads, readsPath, summariseReads } from './reads.ts';
import { searchByObjective } from './retrieval/objective.ts';
import { evalEnabled, formatEval, labelledPath, listLabelled, runEval, setEvalEnabled } from './retrieval/evalSet.ts';

// `niro-memory search ... | head` closes the pipe early. That is not an error worth a stack
// trace in somebody's terminal.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

const argv = process.argv.slice(2);
const [command] = argv;
const repoRoot = findRepoRoot() ?? process.cwd();
const storeRoot = findStoreRoot();
const cliPath = fileURLToPath(import.meta.url);

/**
 * The CLI path to write into hooks and client configs. From npx's cache that path disappears
 * when the cache is cleaned, so the package is copied somewhere stable first (src/cli/stableCopy.ts).
 */
function lastingCliPath(): string {
  const appRoot = resolve(userDir(), 'app');
  const copy = ensureStableCopy(cliPath, appRoot);
  if (copy.outcome === 'copied') process.stdout.write(`Copied niro-memory to ${appRoot}, so hooks keep working after npm cleans its cache.\n`);
  if (copy.outcome === 'kept-old') process.stdout.write(`Note: ${copy.message ?? ''}.\n`);
  if (copy.outcome === 'failed') {
    process.stdout.write(
      `Warning: ${copy.message ?? 'the copy failed'}. The hooks will point into npx's cache and stop working when npm cleans it. Fix the problem and run install again.\n`,
    );
  }
  return copy.cliPath;
}

function describeGitHook(git: ReturnType<typeof installPostCommitHook>): string {
  if (git.result !== 'custom-hooks-path') return `git post-commit hook: ${git.result} (${git.path})`;
  return [
    `git post-commit hook: not written. git runs hooks from ${git.path} here (core.hooksPath), which may`,
    'be shared with other repositories or committed. To mark drifted notes after each commit, add',
    'these lines to the post-commit hook there yourself:',
    '',
    git.lines ?? '',
  ].join('\n');
}

/** Any command run inside a repository with a store makes that store findable from anywhere. */
function registerHere(): void {
  if (findRepoRoot() !== null && existsSync(storeRoot)) registerStore(storeRoot);
}

function flag(name: string): string | undefined {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit === undefined ? undefined : hit.slice(name.length + 3);
}

/**
 * A hook must never be in the way. It gets a hard time limit, prints nothing on the limit or
 * on any error, and always exits 0. The limit is well under the timeout the installer
 * writes into the client's settings, so the client never sees a slow hook either.
 */
async function runHook(verb: string): Promise<void> {
  const limit = Number.parseInt(process.env['NIRO_MEMORY_HOOK_LIMIT_MS'] ?? '2000', 10);
  const timer = setTimeout(() => process.exit(0), limit);
  try {
    const raw = readFileSync(0, 'utf8');
    const input = (raw.trim().length === 0 ? {} : JSON.parse(raw)) as HookInput;
    // Hooks from the Claude Code plugin pass --plugin. One without it was written into the user
    // settings by the wizard; where the plugin is active it stays quiet, so a note is shown once.
    if (!argv.includes('--plugin') && claudePlugin(input.cwd ?? process.cwd()).active) process.exit(0);
    const output = verb === 'prompt' ? runPromptHook(input) : verb === 'edit' ? await runEditHook(input) : '';
    clearTimeout(timer);
    if (output.length > 0) process.stdout.write(`${output}\n`);
  } catch {
    clearTimeout(timer);
  }
  process.exit(0);
}

switch (command) {
  case undefined:
  case 'serve':
    registerHere();
    await startServer();
    break;

  case 'hook':
    await runHook(argv[1] ?? '');
    break;

  case 'install': {
    // Every client gets the MCP tools; Claude Code also gets its hooks (src/cli/install.ts).
    // --agent is the older name of --client and still works.
    if (argv.includes('--list')) {
      process.stdout.write(`${clientListText()}\n`);
      break;
    }
    const named = flag('client') ?? flag('agent');
    let ids: string[];
    if (named !== undefined) {
      const parsed = parseClientList(named);
      if (parsed.unknown.length > 0 || parsed.ids.length === 0) {
        process.stderr.write(`unknown client: ${parsed.unknown.join(', ') || '(none given)'}\nknown clients:\n${clientListText()}\n`);
        process.exit(2);
      }
      ids = parsed.ids;
    } else {
      // With no terminal the list answers with its default, Claude Code, which is what
      // `install` did before there was a list. With one, the clients found on this machine
      // start ticked and say so.
      const found = process.stdin.isTTY ? detectInstalled(machineEnvironment()) : [];
      if (process.stdin.isTTY) process.stdout.write('\nWhich AI clients should use niro-memory? The ones found on this machine are ticked.\n');
      ids = await chooseMany(
        [
          ...CLIENTS.map((c) => ({ value: c.id, label: found.includes(c.id) ? `${c.name} (found)` : c.name })),
          { value: OTHER, label: 'Other (print the entry to paste)' },
        ],
        found.length > 0 ? found : ['claude-code'],
      );
    }
    process.stdout.write('\n');
    const given = flag('cli');
    const installCli = given !== undefined ? resolve(given) : lastingCliPath();
    const settingsGiven = flag('settings');
    const claudeSettingsPath = settingsGiven ?? defaultClaudeSettingsPath();
    const { results, succeeded, hooksInstalled } = installClients({
      ids,
      cliPath: installCli,
      claudeSettingsPath,
      claudePlugin: (settingsGiven === undefined ? claudePlugin(process.cwd()) : claudePlugin(process.cwd(), dirname(settingsGiven))).userWide,
      env: machineEnvironment(),
      write: (text) => process.stdout.write(text),
    });
    if (findRepoRoot() !== null) {
      const git = installPostCommitHook(repoRoot, installCli);
      process.stdout.write(`\n${describeGitHook(git)}\n`);
      registerHere();
    }
    // Non-zero only when nothing at all went in. Hooks installed without the MCP registration
    // exited 0 before there was a wizard, and scripts rely on that.
    if (results.length > 0 && succeeded === 0 && !hooksInstalled) process.exitCode = 1;
    break;
  }

  case 'search': {
    // The measurement command: what recall by objective would show for a topic, with the
    // numbers behind the decision, so a threshold can be checked against a real store.
    const topic = argv.slice(1).filter((a) => !a.startsWith('--')).join(' ');
    if (topic.length === 0) {
      process.stderr.write('usage: niro-memory search <topic words> [--all]\n');
      process.exit(2);
    }
    const all = argv.includes('--all');
    const result = searchByObjective({
      query: topic,
      storeRoots: candidateStores(process.cwd()),
      misstepDir: misstepDir(),
      ...(all ? { limit: 10, spikeZ: 0, absMin: 0 } : {}),
    });
    process.stdout.write(`${result.corpusSize} document(s) in ${result.storesSearched} store(s) plus missteps; ${result.candidates} scored above zero\n`);
    if (result.hits.length === 0) process.stdout.write('nothing stands out (this is what the hook would print: nothing)\n');
    for (const hit of result.hits) {
      process.stdout.write(
        `  score ${hit.score.toFixed(1)}  z ${hit.z.toFixed(1)}  ${hit.doc.kind} ${hit.doc.id}  ${hit.doc.title.slice(0, 90)}\n` +
          `      matched: ${hit.matched.slice(0, 6).join(', ')}\n`,
      );
    }
    break;
  }

  case 'eval': {
    // The repeatable test: every labelled pair replayed against the current search.
    if (argv.includes('--on') || argv.includes('--off')) {
      const on = argv.includes('--on');
      const path = setEvalEnabled(on);
      process.stdout.write(on
        ? `capture switched on (${path}). The prompt hook now keeps each question locally, and every note_used call pairs one with the note that helped.\n`
        : `capture switched off (${path} removed). Existing pairs are kept.\n`);
      break;
    }
    const pairs = listLabelled();
    const report = runEval(pairs, { storeRoots: candidateStores(process.cwd()), misstepDir: misstepDir() });
    if (argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      break;
    }
    process.stdout.write(`${formatEval(report)}\n  capture is ${evalEnabled() ? 'on' : 'off'}; pairs in ${labelledPath()}\n`);
    break;
  }

  case 'reads': {
    const entries = listReads();
    if (argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(entries, null, 2)}\n`);
      break;
    }
    process.stdout.write(`${summariseReads(entries)}\n  ${readsPath()}\n`);
    break;
  }

  case 'drift': {
    registerHere();
    const report = await runDrift(repoRoot, storeRoot, { all: argv.includes('--all') });
    process.stdout.write(`${formatDriftReport(report)}\n`);
    break;
  }

  case 'index': {
    registerHere();
    const result = await generateIndex(storeRoot);
    process.stdout.write(`${result.path}\n${result.total} record(s), ${result.drifted} drifted\n`);
    break;
  }

  case 'install-hooks': {
    if (!existsSync(join(repoRoot, '.git'))) {
      process.stderr.write('not a git repository, so there is nothing to hook into\n');
      process.exit(1);
    }
    process.stdout.write(`${describeGitHook(installPostCommitHook(repoRoot, lastingCliPath()))}\n`);
    break;
  }

  case 'import': {
    registerHere();
    const limitArg = flag('limit');
    const report = await runImport(repoRoot, storeRoot, {
      dryRun: argv.includes('--dry-run'),
      ...(limitArg === undefined ? {} : { limit: Number.parseInt(limitArg, 10) }),
    });
    process.stdout.write(`${formatImportReport(report)}\n`);
    break;
  }

  case 'missteps': {
    const store = new MisstepStore();
    const all = await store.list();
    if (argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(all, null, 2)}\n`);
      break;
    }
    if (all.length === 0) {
      process.stdout.write(`no missteps recorded yet\n${store.root}\n`);
      break;
    }
    const byCategory = new Map<string, number>();
    const byCause = new Map<string, number>();
    for (const m of all) {
      byCategory.set(m.category, (byCategory.get(m.category) ?? 0) + 1);
      byCause.set(m.surfaced_by, (byCause.get(m.surfaced_by) ?? 0) + 1);
    }
    const lines = [`${all.length} misstep(s)`, `  ${store.root}`, '', 'by shape:'];
    for (const [k, v] of [...byCategory].sort((a, b) => b[1] - a[1])) lines.push(`  ${String(v).padStart(3)}  ${k}`);
    lines.push('', 'caught by:');
    for (const [k, v] of [...byCause].sort((a, b) => b[1] - a[1])) lines.push(`  ${String(v).padStart(3)}  ${k}`);
    lines.push('', 'what would have caught them earlier:');
    for (const m of all) lines.push(`  - ${m.would_have_caught_it.split('\n')[0]}`);
    process.stdout.write(`${lines.join('\n')}\n`);
    break;
  }

  case 'where':
    registerHere();
    process.stdout.write(
      `${SERVER_NAME} ${SERVER_VERSION}\n` +
        `repository: ${findRepoRoot() ?? '(none, git is optional)'}\n` +
        `store:      ${storeRoot}\n` +
        `reads:      ${readsPath()}\n`,
    );
    break;

  case '--version':
  case '-v':
    process.stdout.write(`${SERVER_VERSION}\n`);
    break;

  default:
    process.stderr.write(
      `unknown command: ${command}\n` +
        'usage: niro-memory [serve|install [--client=ID,ID] [--list] [--settings=PATH]|search <topic> [--all]|reads [--json]|eval [--on|--off|--json]|' +
        'import [--dry-run] [--limit=N]|drift [--all]|index|missteps [--json]|install-hooks|where|--version]\n',
    );
    process.exit(2);
}
