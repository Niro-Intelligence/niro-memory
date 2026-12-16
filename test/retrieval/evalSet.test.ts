/**
 * Tests for: retrieval/evalSet (the labelled set and the replayable evaluation)
 * Type: Integration (real files, real store, isolated home)
 * Covers:
 *   - UC-43 nothing is captured until the switch is on; the switch is a marker file
 *   - a use is paired with the latest captured question in the same folder within 30 minutes,
 *     and with nothing otherwise
 *   - the replay ranks the right note and says whether the shipped rule would have shown it
 *   - captures older than seven days are pruned; the labelled file keeps the newest 5,000
 * Known gaps:
 *   - the clock join (folder plus thirty minutes) can pair a use with the wrong question when
 *     two sessions work in one folder at once; stated in the module comment, not tested
 * Added: 2026-09-09
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore } from '../../src/store/fileStore.ts';
import { MisstepStore } from '../../src/misstep/store.ts';
import { emptySignals, type MemoryRecord } from '../../src/record/types.ts';
import { ulid } from '../../src/store/ulid.ts';
import {
  appendLabelled, captureQuery, evalEnabled, formatEval, labelUse, labelledPath, listLabelled, pruneCaptures, runEval, setEvalEnabled,
} from '../../src/retrieval/evalSet.ts';
import { tempRepo, type TempRepo } from '../helpers/tempRepo.ts';

let home: string;
let env: NodeJS.ProcessEnv;
let repo: TempRepo;
let store: FileStore;

function record(type: string, file: string, body: string): MemoryRecord {
  return { id: ulid(), type, scope: 'file', status: 'active', tier: 'shared', provenance: 'derived', anchors: [{ repo: 'fx', file, kind: 'file' }], signals: emptySignals(), created: new Date().toISOString(), body };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'niro-memory-home-'));
  env = { ...process.env, NIRO_MEMORY_HOME: home };
  repo = tempRepo('tiny-java');
  store = new FileStore(repo.storeRoot);
});
afterEach(() => {
  repo.cleanup();
  rmSync(home, { recursive: true, force: true });
});

const T0 = Date.parse('2026-09-09T10:00:00.000Z');
const cap = (minutesBefore: number, cwd: string, query: string, shown: string[] = []) =>
  ({ at: new Date(T0 - minutesBefore * 60000).toISOString(), session: 's1', cwd, query, shown });

test('eval set: off by default, nothing is written; on, the question is kept (UC-43)', () => {
  // A developer who never switched capture on must never find their prompts on disk. After
  // `eval --on`, the prompt hook's question is kept, keyed by session.
  assert.equal(evalEnabled(env), false);
  captureQuery(cap(0, '/w', 'should we add coupling back'), env);
  assert.ok(!existsSync(join(home, 'eval')), 'wrote something while off');
  setEvalEnabled(true, env);
  assert.equal(evalEnabled(env), true);
  captureQuery(cap(0, '/w', 'should we add coupling back', ['01A']), env);
  assert.deepEqual(readdirSync(join(home, 'eval', 'captures')), ['s1.jsonl']);
  setEvalEnabled(false, env);
  assert.equal(evalEnabled(env), false);
});

test('eval set: a use pairs with the latest question in the same folder within thirty minutes', () => {
  // Three questions were captured: one in another folder, one an hour ago, one five minutes
  // ago. The agent says note 01B helped. The pair must use the five-minute-old question, and
  // must record that the hook had been silent for it.
  setEvalEnabled(true, env);
  captureQuery(cap(5, '/elsewhere', 'a question in another folder', ['01B']), env);
  captureQuery(cap(60, '/w', 'an hour-old question', ['01B']), env);
  captureQuery(cap(5, '/w', 'the right question', []), env);
  const pair = labelUse('/w', '01B', env, T0);
  assert.equal(pair?.query, 'the right question');
  assert.deepEqual(pair?.shown_then, []);
  assert.equal(pair?.source, 'use');
  assert.equal(listLabelled(env).length, 1);
  assert.equal(labelUse('/nowhere', '01B', env, T0), null, 'paired with a question from another folder');
  assert.equal(listLabelled(env).length, 1);
  setEvalEnabled(false, env);
  assert.equal(labelUse('/w', '01B', env, T0), null, 'labelled while off');
});

test('eval set: a use pairs with a question captured under a linked name for the same folder', { skip: process.platform === 'win32' && 'symlinks need admin rights on Windows' }, () => {
  // On macOS the prompt hook gets /var/... from the client while the server's own folder is
  // /private/var/..., and anyone can open a project through a symlink. Same folder, two
  // spellings: the use must still pair. Failed on macOS CI before the fix, 2026-12-16.
  const real = join(home, 'project');
  mkdirSync(real, { recursive: true });
  const link = join(home, 'linked-project');
  symlinkSync(real, link);
  setEvalEnabled(true, env);
  captureQuery(cap(5, link, 'asked through the link', ['01B']), env);
  assert.equal(labelUse(real, '01B', env, T0)?.query, 'asked through the link');
  setEvalEnabled(false, env);
});

test('eval set: the replay ranks the right note and says whether the rule would have shown it', async () => {
  // Two labelled pairs: a question the store answers well, and one it cannot. The report must
  // count the first near the top and shown by the rule, and list the second as a miss.
  const coupling = record('rejected-alternative', 'src/import/signals.ts', 'Co-change coupling was built into the importer, measured, shipped, and then removed. Do not add it back without a new argument.');
  await store.write(coupling);
  for (const [f, b] of [['src/billing/Invoice.ts', 'Invoices are generated monthly and the currency comes from the customer record, never from the browser locale.'], ['src/auth/Session.ts', 'Sessions expire after twelve hours because an issued token cannot be revoked once it is out.'], ['src/log/Logger.ts', 'Log lines carry ids and never content, because the log ships to a third party.']]) await store.write(record('decision', f as string, b as string));
  const pairs = [
    { at: '2026-09-09T10:00:00.000Z', cwd: repo.dir, query: 'I propose adding co-change coupling detection to the importer, counting files that change together', used: coupling.id, shown_then: [coupling.id], source: 'test' },
    // No word in common with the coupling note, not even "the": in a four-note store a shared
    // stop word alone would put the note in the top three.
    { at: '2026-09-09T10:01:00.000Z', cwd: repo.dir, query: 'rotate TLS certificate expiry friday', used: coupling.id, shown_then: [], source: 'test' },
  ];
  const report = runEval(pairs, { storeRoots: [repo.storeRoot], misstepDir: new MisstepStore(join(home, 'missteps')).root, env });
  assert.equal(report.pairs, 2);
  assert.equal(report.top1, 1);
  assert.equal(report.top3, 1);
  assert.equal(report.shownByRule, 1);
  assert.equal(report.rows[1]?.rank === 0 || (report.rows[1]?.rank ?? 0) > 3, true, JSON.stringify(report.rows[1]));
  const text = formatEval(report);
  assert.match(text, /2 labelled pair\(s\)/);
  assert.match(text, /right note ranked first, no silence rule:\s+1 \(50%\)/);
  assert.match(text, /rotate TLS certificate/);
  assert.match(formatEval(runEval([], { storeRoots: [repo.storeRoot], misstepDir: join(home, 'missteps'), env })), /no labelled pairs yet/);
});

test('eval set: old captures are pruned and the labelled file keeps the newest five thousand', () => {
  // Captures that never got a label are deleted after seven days, so the folder stays
  // bounded. The labelled file is the dataset and keeps only the newest 5,000 pairs.
  setEvalEnabled(true, env);
  captureQuery(cap(0, '/w', 'fresh'), env);
  const old = join(home, 'eval', 'captures', 'ancient.jsonl');
  writeFileSync(old, `${JSON.stringify(cap(0, '/w', 'ancient'))}\n`, 'utf8');
  const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  utimesSync(old, eightDaysAgo, eightDaysAgo);
  assert.equal(pruneCaptures(env), 1);
  assert.ok(!existsSync(old));
  const many = Array.from({ length: 5002 }, (_, i) => ({ at: '2026-09-09T10:00:00.000Z', cwd: '/w', query: `q${i}`, used: '01A', shown_then: [], source: 'test' }));
  appendLabelled(many, env);
  const kept = listLabelled(env);
  assert.equal(kept.length, 5000);
  assert.equal(kept[0]?.query, 'q2');
  assert.ok(existsSync(labelledPath(env)));
});
