/**
 * Tests for: reads (the read log)
 * Type: Unit and integration (real files, isolated home)
 * Covers:
 *   - UC-38 every logged read is one line, parsed back, with ids and counts only
 *   - rotation once the file passes its size cap, keeping one previous file
 *   - the summary counts by tool and trigger and estimates follow-ups
 *   - a torn line does not break the listing
 * Known gaps:
 *   - concurrent appends from two processes are relied on to be atomic below the pipe buffer
 *     size, which is a platform property, not something this test can prove
 * Added: 2026-09-08
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listReads, logRead, readsPath, summariseReads, type ReadEntry } from '../src/reads.ts';

let home: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'niro-memory-home-'));
  env = { ...process.env, NIRO_MEMORY_HOME: home };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function entry(over: Partial<ReadEntry> = {}): ReadEntry {
  return { at: '2026-09-08T10:00:00.000Z', tool: 'recall', trigger: 'tool', cwd: '/w', stores: 1, matched: 2, shown: ['01A'], ...over };
}

test('reads: each read is one JSON line that lists back, ids and counts only', () => {
  // A recall by tool and a hook show. Later, "is anyone reading the store" is answered from
  // this file rather than from one client's transcripts.
  logRead(entry(), env);
  logRead(entry({ trigger: 'hook-prompt', tool: 'topic', shown: [], query_chars: 812 }), env);
  const lines = readFileSync(readsPath(env), 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  const parsed = listReads(env);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0]?.shown, ['01A']);
  assert.equal(parsed[1]?.query_chars, 812);
  for (const line of lines) assert.doesNotMatch(line, /body|prompt text/);
});

test('reads: a torn line is skipped, not fatal', () => {
  mkdirSync(home, { recursive: true });
  writeFileSync(readsPath(env), `${JSON.stringify(entry())}\n{"at":"2026-09-08T1`, 'utf8');
  assert.equal(listReads(env).length, 1);
});

test('reads: the file rotates past its cap and one previous file is kept', () => {
  // A log that only grows is a leak. Past five megabytes the current file becomes the
  // previous one and a fresh file starts; a second rotation overwrites the previous one.
  mkdirSync(home, { recursive: true });
  const path = readsPath(env);
  const big = `${JSON.stringify(entry())}\n`.repeat(60000); // about 7 MB, past the 5 MB cap
  writeFileSync(path, big, 'utf8');
  logRead(entry({ shown: ['01NEW'] }), env);
  const rotated = path.replace(/\.jsonl$/, '.1.jsonl');
  assert.ok(existsSync(rotated), 'previous file missing');
  const current = readFileSync(path, 'utf8');
  assert.equal(current.trim().split('\n').length, 1);
  assert.match(current, /01NEW/);
  appendFileSync(path, big, 'utf8');
  logRead(entry({ shown: ['01NEWER'] }), env);
  assert.match(readFileSync(rotated, 'utf8'), /01NEW\b/);
  assert.match(readFileSync(path, 'utf8'), /01NEWER/);
});

test('reads: the summary counts by tool and trigger and spots a follow-up', () => {
  // A hook showed 01A at 10:00; a tool recall from the same directory showed 01A again at
  // 10:05. That is what "the agent asked for more about it" looks like from the log.
  const entries: ReadEntry[] = [
    entry({ at: '2026-09-08T10:00:00.000Z', trigger: 'hook-prompt', tool: 'topic', shown: ['01A'] }),
    entry({ at: '2026-09-08T10:05:00.000Z', trigger: 'tool', tool: 'recall', shown: ['01A'] }),
    entry({ at: '2026-09-08T11:00:00.000Z', trigger: 'hook-prompt', tool: 'topic', shown: ['01B'] }),
    entry({ at: '2026-09-08T11:01:00.000Z', trigger: 'hook-prompt', tool: 'topic', shown: [] }),
    entry({ at: '2026-09-08T12:00:00.000Z', trigger: 'tool', tool: 'why', shown: ['01C'] }),
    // The agent says 01B, shown by the hook at 11:00, changed what it did; 01C was looked up
    // directly, not shown by a hook.
    entry({ at: '2026-09-08T11:10:00.000Z', trigger: 'tool', tool: 'used', shown: ['01B'] }),
    entry({ at: '2026-09-08T12:05:00.000Z', trigger: 'tool', tool: 'used', shown: ['01C'] }),
    // The silent hook run at 11:01 is followed at 11:04 by a read by file that found notes:
    // the first miss signal. The one at 13:00 is followed by nothing.
    entry({ at: '2026-09-08T11:04:00.000Z', trigger: 'hook-edit', tool: 'recall', shown: ['01D'] }),
    entry({ at: '2026-09-08T13:00:00.000Z', trigger: 'hook-prompt', tool: 'topic', shown: [] }),
  ];
  const text = summariseReads(entries);
  assert.match(text, /9 read\(s\)/);
  // 01C was used but no prompt-hook ever showed it: the second miss signal.
  assert.match(text, /notes the prompt hook had NOT shown in that folder in the previous day: 1 of 2/);
  assert.match(text, /silent prompt-hook runs followed within 10 minutes by a read that found notes in the same folder: 1 of 2/);
  assert.match(text, /uses the agent reported \(a note changed what it did\): 2 on 2 distinct note\(s\), of which 1 had been shown by the prompt hook/);
  assert.match(text, /4  topic/);
  // Four prompt-hook runs in the set, two of which showed something.
  assert.match(text, /hook-prompt  showed 2 \(50%\)/);
  assert.match(text, /followed up by a tool read within 30 minutes: 1 of 2/);
  // None of these uses carries a kind, as in every log written before kinds existed, so the
  // summary must not grow a line about them.
  assert.doesNotMatch(text, /by kind of help/);
  assert.equal(summariseReads([]), 'no reads logged yet');
});

test('reads: uses are broken down by kind of help once any use is labelled', () => {
  // Part 2 asks how often memory stopped a mistake, as opposed to pointing at existing code or
  // confirming a decision. Three uses: two labelled "avoided-mistake", one from an agent that
  // gave no kind, which must still be counted rather than dropped.
  const entries: ReadEntry[] = [
    entry({ at: '2026-10-20T10:00:00.000Z', trigger: 'tool', tool: 'used', shown: ['01A'], kind: 'avoided-mistake' }),
    entry({ at: '2026-10-20T11:00:00.000Z', trigger: 'tool', tool: 'used', shown: ['01B'], kind: 'avoided-mistake' }),
    entry({ at: '2026-10-20T12:00:00.000Z', trigger: 'tool', tool: 'used', shown: ['01C'] }),
  ];
  assert.match(summariseReads(entries), /by kind of help: avoided-mistake 2, not labelled 1$/m);
});
