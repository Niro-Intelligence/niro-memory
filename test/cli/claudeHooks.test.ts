/**
 * Tests for: cli/claudeHooks (the Claude Code adapter) and the `hook` CLI command
 * Type: Integration (real files, real subprocess for the CLI path, isolated home)
 * Covers:
 *   - UC-39 the installer adds both hooks with a timeout, leaves other hooks alone, and a
 *     second run changes nothing
 *   - the last assistant message is read from the tail of a transcript; a missing file is ''
 *   - UC-28 a prompt of "yes" still finds the right note through the assistant message, and
 *     with no transcript shows nothing
 *   - UC-31 the same session is not shown the same note twice; a new session is
 *   - UC-36 the pre-edit hook returns the landmine as additional context and nothing for a
 *     file with no records
 *   - UC-34 the CLI hook exits 0 with no output on garbage input
 *   - UC-38 both hooks log a read
 * Known gaps:
 *   - the client's exact JSON field names are taken from its documentation, not exercised
 *     against a live client here
 * Added: 2026-09-08
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStore } from '../../src/store/fileStore.ts';
import { emptySignals, type MemoryRecord } from '../../src/record/types.ts';
import { ulid } from '../../src/store/ulid.ts';
import { listReads } from '../../src/reads.ts';
import { setEvalEnabled } from '../../src/retrieval/evalSet.ts';
import { existsSync as fileExists, readFileSync as readFileText } from 'node:fs';
import {
  buildPromptQuery,
  installClaudeHooks,
  lastAssistantText,
  runEditHook,
  runPromptHook,
} from '../../src/cli/claudeHooks.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', '..', 'src', 'cli.ts');

let home: string;
let env: NodeJS.ProcessEnv;
let repo: TempRepo;
let store: FileStore;

function record(type: string, file: string, body: string): MemoryRecord {
  return {
    id: ulid(), type, scope: 'file', status: 'active', tier: 'shared', provenance: 'derived',
    anchors: [{ repo: 'fx', file, kind: 'file' }], signals: emptySignals(), created: new Date().toISOString(), body,
  };
}

async function plant(): Promise<{ coupling: string; landmine: string }> {
  const coupling = record('rejected-alternative', 'src/import/signals.ts',
    'Co-change coupling was built into the importer, measured, shipped, and then removed. Do not add it back without a new argument.');
  const landmine = record('landmine', 'src/main/java/com/example/ParseCoordinator.java',
    'The second pass over unchanged files is not redundant. Checking out an older commit restores the original timestamp, so the gate never sees the reverted file.');
  await store.write(coupling);
  await store.write(landmine);
  for (const [f, b] of [
    ['src/billing/Invoice.ts', 'Invoices are generated monthly and the currency comes from the customer record, never from the browser locale.'],
    ['src/auth/Session.ts', 'Sessions expire after twelve hours because an issued token cannot be revoked once it is out.'],
    ['src/log/Logger.ts', 'Log lines carry ids and never content, because the log ships to a third party.'],
  ]) await store.write(record('decision', f as string, b as string));
  return { coupling: coupling.id, landmine: landmine.id };
}

function transcript(lines: unknown[]): string {
  const path = join(home, 'transcript.jsonl');
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  return path;
}
const user = (text: string) => ({ type: 'user', message: { role: 'user', content: text } });
const assistant = (text: string) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'niro-memory-home-'));
  // CLAUDE_CONFIG_DIR: the CLI hook checks for an installed niro-memory plugin, and the real
  // machine's plugins must not decide what this test sees.
  env = { ...process.env, NIRO_MEMORY_HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude') };
  repo = tempRepo('tiny-java');
  store = new FileStore(repo.storeRoot);
});
afterEach(() => {
  repo.cleanup();
  rmSync(home, { recursive: true, force: true });
});

test('install: both hooks are added with a timeout, other hooks survive, and twice is a no-op (UC-39)', () => {
  // A developer who already has a colleague's hook in settings.json runs the installer twice.
  // The colleague's hook must still be there, ours must be there once, byte for byte.
  const settings = join(home, 'settings.json');
  writeFileSync(settings, JSON.stringify({ model: 'x', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo theirs' }] }] } }, null, 2), 'utf8');
  // 'linux' throughout: the expected text is the Unix quoting. Without it the test failed on
  // Windows CI, where the platform default gives Windows quoting.
  const first = installClaudeHooks(settings, '/opt/niro/dist/cli.js', 'linux');
  assert.equal(first.result, 'updated');
  const written = JSON.parse(readFileSync(settings, 'utf8')) as { model: string; hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string; timeout?: number }> }>> };
  assert.equal(written.model, 'x');
  assert.equal(written.hooks['PreToolUse']?.[0]?.hooks[0]?.command, 'echo theirs');
  const ours = written.hooks['PreToolUse']?.find((g) => g.matcher === 'Edit|Write|MultiEdit');
  assert.ok(ours, 'edit hook missing');
  // Changed 2026-12-16: the path is single-quoted for the shell (a `$` in a folder name ran as
  // code inside double quotes), and the command ends in an owner mark so a re-run can update
  // our hook without ever matching another tool's.
  assert.match(ours.hooks[0]?.command ?? '', /cli\.js' hook edit # niro-memory$/);
  assert.equal(ours.hooks[0]?.timeout, 5);
  assert.match(written.hooks['UserPromptSubmit']?.[0]?.hooks[0]?.command ?? '', /hook prompt # niro-memory$/);
  const bytes = readFileSync(settings, 'utf8');
  const second = installClaudeHooks(settings, '/opt/niro/dist/cli.js', 'linux');
  assert.equal(second.result, 'already-installed');
  assert.equal(readFileSync(settings, 'utf8'), bytes);
  // A fresh machine with no settings file at all.
  const fresh = join(home, 'fresh', 'settings.json');
  assert.equal(installClaudeHooks(fresh, '/opt/niro/dist/cli.js').result, 'installed');
});

test('transcript: the last assistant message is read from the tail; a missing file is empty', () => {
  const path = transcript([user('hello'), assistant('first answer'), user('and?'), assistant('the importer coupling question'), user('yes')]);
  assert.equal(lastAssistantText(path), 'the importer coupling question');
  assert.equal(lastAssistantText(join(home, 'missing.jsonl')), '');
  assert.equal(lastAssistantText(undefined), '');
  assert.equal(buildPromptQuery('yes', 'x'.repeat(2000)).length, 700 + 1 + 3);
});

test('prompt hook: "yes" finds the note through the assistant message, and shows it once per session (UC-28, UC-31)', async () => {
  // The user answers "yes" to an assistant message proposing co-change coupling in the
  // importer. The rejected alternative must appear, with a receipt. The same session asking
  // again gets nothing new; a different session gets it again. With no transcript the prompt
  // alone says nothing, so nothing is shown.
  const ids = await plant();
  const path = transcript([user('what next?'), assistant('I propose adding co-change coupling detection to the importer, counting files that change together in the git log.')]);
  const input = { session_id: 's1', transcript_path: path, cwd: repo.dir, prompt: 'yes' };
  const first = runPromptHook(input, env);
  assert.match(first, /\[rejected-alternative\] Co-change coupling/);
  assert.match(first, new RegExp(ids.coupling));
  assert.match(first, /\[NIRO-MEMORY\] Surfaced 1 note related to this conversation/);
  assert.equal(runPromptHook(input, env), '', 'shown twice in one session');
  assert.match(runPromptHook({ ...input, session_id: 's2' }, env), new RegExp(ids.coupling));
  assert.equal(runPromptHook({ session_id: 's3', cwd: repo.dir, prompt: 'yes' }, env), '');
  assert.equal(runPromptHook({ session_id: 's3', cwd: repo.dir, prompt: '' }, env), '');
  const reads = listReads(env);
  assert.equal(reads.length, 4, 'every hook run logs one read, an empty prompt logs none');
  assert.equal(reads[0]?.trigger, 'hook-prompt');
  assert.deepEqual(reads[0]?.shown, [ids.coupling]);
  assert.deepEqual(reads[1]?.shown, []);
});

test('prompt hook: the question is kept only when capture is switched on (UC-43)', async () => {
  // Off: the hook runs and nothing about the prompt is written anywhere under the home
  // directory. On: one capture line per run, with the question and what was shown, so a later
  // note_used can be paired with it.
  await plant();
  const path = transcript([assistant('Shall I add co-change coupling detection to the importer?')]);
  const input = { session_id: 'cap1', transcript_path: path, cwd: repo.dir, prompt: 'yes please' };
  runPromptHook(input, env);
  assert.ok(!fileExists(join(home, 'eval')), 'captured while off');
  setEvalEnabled(true, env);
  runPromptHook({ ...input, session_id: 'cap2' }, env);
  const lines = readFileText(join(home, 'eval', 'captures', 'cap2.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const capture = JSON.parse(lines[0] ?? '{}') as { query: string; shown: string[]; cwd: string };
  assert.match(capture.query, /coupling detection/);
  assert.match(capture.query, /yes please$/);
  assert.equal(capture.shown.length, 1);
  assert.equal(capture.cwd, repo.dir);
});

test('edit hook: the landmine arrives as additional context before the edit, nothing for a file without records (UC-36)', async () => {
  const ids = await plant();
  const out = await runEditHook({ session_id: 's1', cwd: repo.dir, tool_name: 'Edit', tool_input: { file_path: join(repo.dir, 'src/main/java/com/example/ParseCoordinator.java') } }, env);
  const parsed = JSON.parse(out) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  assert.equal(parsed.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.match(parsed.hookSpecificOutput.additionalContext, /\[landmine\] The second pass/);
  assert.match(parsed.hookSpecificOutput.additionalContext, new RegExp(ids.landmine));
  assert.equal(await runEditHook({ session_id: 's1', cwd: repo.dir, tool_input: { file_path: join(repo.dir, 'src/nothing/Here.java') } }, env), '');
  assert.equal(await runEditHook({ session_id: 's1', cwd: repo.dir, tool_input: {} }, env), '');
  const reads = listReads(env);
  assert.equal(reads.length, 2);
  assert.equal(reads[0]?.trigger, 'hook-edit');
  assert.deepEqual(reads[0]?.shown, [ids.landmine]);
});

test('cli hook: garbage on stdin exits 0 with no output, and a real prompt prints the note (UC-34)', async () => {
  // The client runs the hook on every prompt. Whatever happens inside, the prompt must not
  // be blocked: exit 0, and either the note or nothing.
  const ids = await plant();
  const run = (stdin: string): { out: string } => ({
    out: execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', CLI, 'hook', 'prompt'], { input: stdin, cwd: repo.dir, env, encoding: 'utf8' }),
  });
  assert.equal(run('this is not json').out, '');
  assert.equal(run('').out, '');
  const path = transcript([assistant('Shall I add co-change coupling detection to the importer?')]);
  const real = run(JSON.stringify({ session_id: 'cli1', transcript_path: path, cwd: repo.dir, prompt: 'yes please' })).out;
  assert.match(real, new RegExp(ids.coupling));
  mkdirSync(join(home, 'index'), { recursive: true });
});
