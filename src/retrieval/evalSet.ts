/**
 * The labelled set: real questions paired with the note that actually helped.
 *
 * Every `note_used` call is a free label. When the switch is on, the prompt hook keeps the
 * question it searched for; when the agent later says a note changed what it did, the two are
 * paired and appended to a local file. `niro-memory eval` replays every pair against the
 * current search and reports how often the right note came near the top. Change the matching
 * rule, or try an embedding model, run it again, compare the numbers. That is the only way to
 * answer "would a different approach be better" with a number instead of an opinion.
 *
 * Off by default, because the file holds the text of the user's own prompts. Switched on with
 * `niro-memory eval --on`, which creates a marker file; nothing here ever leaves the machine
 * and nothing is committed. Captured questions that never get a label are deleted after seven
 * days; the labelled file keeps the newest five thousand pairs.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { userDir } from '../store/userDir.ts';
import { searchByObjective, type ObjectiveOptions } from './objective.ts';

const CAPTURE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PAIR_WINDOW_MS = 30 * 60 * 1000;
const MAX_LABELLED = 5000;

export interface Capture {
  at: string;
  session: string;
  cwd: string;
  query: string;
  shown: string[];
}

export interface Labelled {
  at: string;
  cwd: string;
  /** The question as the hook searched it: assistant message tail plus the prompt tail. */
  query: string;
  /** The note the agent said changed what it did. */
  used: string;
  /** What the hook showed for that question at the time. Empty means it was silent. */
  shown_then: string[];
  /** Where the pair came from: "use" for a live note_used call, or a name for a seeded set. */
  source: string;
}

function evalDir(env: NodeJS.ProcessEnv): string {
  return join(userDir(env), 'eval');
}
function markerPath(env: NodeJS.ProcessEnv): string {
  return join(evalDir(env), 'enabled');
}
function capturesDir(env: NodeJS.ProcessEnv): string {
  return join(evalDir(env), 'captures');
}
export function labelledPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(evalDir(env), 'labelled.jsonl');
}

export function evalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return existsSync(markerPath(env));
}

export function setEvalEnabled(on: boolean, env: NodeJS.ProcessEnv = process.env): string {
  const path = markerPath(env);
  if (on) {
    mkdirSync(evalDir(env), { recursive: true });
    writeFileSync(path, `switched on ${new Date().toISOString()}\n`, 'utf8');
  } else {
    rmSync(path, { force: true });
  }
  return path;
}

function safe(id: string): string {
  const cleaned = id.replace(/[^A-Za-z0-9_-]/g, '_');
  return cleaned.length === 0 ? 'unknown' : cleaned.slice(0, 120);
}

/** Called by the prompt hook after every search, when the switch is on. */
export function captureQuery(capture: Capture, env: NodeJS.ProcessEnv = process.env): void {
  if (!evalEnabled(env)) return;
  try {
    const dir = capturesDir(env);
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, `${safe(capture.session)}.jsonl`), `${JSON.stringify(capture)}\n`, 'utf8');
  } catch {
    // Measurement, never a reason for a prompt to fail.
  }
}

function readCaptures(env: NodeJS.ProcessEnv): Capture[] {
  const dir = capturesDir(env);
  if (!existsSync(dir)) return [];
  const out: Capture[] = [];
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith('.jsonl')) continue;
    for (const line of readFileSync(join(dir, entry), 'utf8').split('\n')) {
      if (line.trim().length === 0) continue;
      try {
        out.push(JSON.parse(line) as Capture);
      } catch {
        // torn line
      }
    }
  }
  return out;
}

/**
 * Pairs a use with the most recent question the hook searched in the same folder within the
 * last thirty minutes. The server does not know the client's session id, so the folder and
 * the clock are the join. Returns the pair, or null when no question was captured.
 *
 * Folders are compared after following links: the hook gets the folder as the client names it
 * (`/var/...` on macOS, a symlinked projects folder), the server its own resolved one
 * (`/private/var/...`). Compared as text they never matched there. Found by CI on macOS.
 */
export function labelUse(cwd: string, usedId: string, env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): Labelled | null {
  if (!evalEnabled(env)) return null;
  const candidates = readCaptures(env)
    .filter((c) => sameFolder(c.cwd, cwd))
    .map((c) => ({ c, t: Date.parse(c.at) }))
    .filter(({ t }) => Number.isFinite(t) && t <= now && now - t < PAIR_WINDOW_MS)
    .sort((a, b) => b.t - a.t);
  const latest = candidates[0]?.c;
  if (latest === undefined) return null;
  const pair: Labelled = { at: new Date(now).toISOString(), cwd, query: latest.query, used: usedId, shown_then: latest.shown, source: 'use' };
  appendLabelled([pair], env);
  return pair;
}

function realFolder(path: string): string {
  try {
    // .native: on Windows it also expands short names (RUNNER~1 to runneradmin).
    return realpathSync.native(path);
  } catch {
    return path; // gone since: compare as written
  }
}

function sameFolder(a: string, b: string): boolean {
  return a === b || realFolder(a) === realFolder(b);
}

export function appendLabelled(pairs: Labelled[], env: NodeJS.ProcessEnv = process.env): void {
  const path = labelledPath(env);
  mkdirSync(evalDir(env), { recursive: true });
  appendFileSync(path, pairs.map((p) => `${JSON.stringify(p)}\n`).join(''), 'utf8');
  const all = listLabelled(env);
  if (all.length > MAX_LABELLED) {
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, all.slice(-MAX_LABELLED).map((p) => `${JSON.stringify(p)}\n`).join(''), 'utf8');
    renameSync(temporary, path);
  }
}

export function listLabelled(env: NodeJS.ProcessEnv = process.env): Labelled[] {
  const path = labelledPath(env);
  if (!existsSync(path)) return [];
  const out: Labelled[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim().length === 0) continue;
    try {
      out.push(JSON.parse(line) as Labelled);
    } catch {
      // torn line
    }
  }
  return out;
}

/** Deletes capture files older than seven days. Returns how many were removed. */
export function pruneCaptures(env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): number {
  const dir = capturesDir(env);
  if (!existsSync(dir)) return 0;
  let removed = 0;
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    try {
      if (now - statSync(path).mtimeMs > CAPTURE_MAX_AGE_MS) {
        rmSync(path, { force: true });
        removed++;
      }
    } catch {
      // already gone
    }
  }
  return removed;
}

export interface EvalRow {
  query: string;
  used: string;
  /** 1-based rank of the used note with no silence rule applied; 0 when not in the top ten. */
  rank: number;
  /** Whether the rule as shipped would have shown it. */
  shownByRule: boolean;
  source: string;
}

export interface EvalReport {
  pairs: number;
  top1: number;
  top3: number;
  top10: number;
  shownByRule: number;
  rows: EvalRow[];
}

/** Replays every labelled pair against the current search. */
export function runEval(pairs: Labelled[], options: Omit<ObjectiveOptions, 'query'>): EvalReport {
  const report: EvalReport = { pairs: pairs.length, top1: 0, top3: 0, top10: 0, shownByRule: 0, rows: [] };
  for (const pair of pairs) {
    const ranked = searchByObjective({ ...options, query: pair.query, limit: 10, spikeZ: 0, absMin: 0 });
    const index = ranked.hits.findIndex((h) => h.doc.id === pair.used);
    const rank = index < 0 ? 0 : index + 1;
    const ruled = searchByObjective({ ...options, query: pair.query });
    const shownByRule = ruled.hits.some((h) => h.doc.id === pair.used);
    if (rank === 1) report.top1++;
    if (rank >= 1 && rank <= 3) report.top3++;
    if (rank >= 1) report.top10++;
    if (shownByRule) report.shownByRule++;
    report.rows.push({ query: pair.query, used: pair.used, rank, shownByRule, source: pair.source });
  }
  return report;
}

export function formatEval(report: EvalReport): string {
  if (report.pairs === 0) return 'no labelled pairs yet. Switch capture on with `niro-memory eval --on`; every note_used call then adds one.';
  const pct = (n: number): string => `${n} (${Math.round((100 * n) / report.pairs)}%)`;
  const lines = [
    `${report.pairs} labelled pair(s): a real question, and the note the agent said changed what it did`,
    '',
    `  right note ranked first, no silence rule:   ${pct(report.top1)}`,
    `  right note in the top three, no rule:       ${pct(report.top3)}`,
    `  right note in the top ten, no rule:         ${pct(report.top10)}`,
    `  right note shown by the rule as shipped:    ${pct(report.shownByRule)}`,
    '',
    'Compare these four numbers before and after any change to the matching. A row below is a',
    'miss: the question, and the note that helped but was not found near the top.',
    '',
  ];
  const misses = report.rows.filter((r) => r.rank === 0 || r.rank > 3);
  for (const row of misses.slice(0, 20)) {
    const q = row.query.replace(/\s+/g, ' ').trim();
    lines.push(`  rank ${row.rank === 0 ? '>10' : String(row.rank).padStart(2)}  ${row.used}  ${q.length > 90 ? `${q.slice(-87)}...` : q}`);
  }
  if (misses.length > 20) lines.push(`  ... and ${misses.length - 20} more misses`);
  if (misses.length === 0) lines.push('  no misses.');
  return lines.join('\n');
}
