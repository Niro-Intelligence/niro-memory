/**
 * The read log: one line per recall, why or history, by tool or by hook.
 *
 * Before this existed the only way to learn whether anybody read the store was to parse one
 * client's transcripts, which found 11 reads against 200 writes over four weeks and nothing
 * about whether any read was useful. This file answers "how much, from where, and did it
 * show anything" for every client. It holds ids and counts only: never a prompt, a record
 * body or a file's contents. See docs/design.md 12.9.
 *
 * Bounded: rotated when it passes five megabytes, one previous file kept.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { userDir } from './store/userDir.ts';

const ROTATE_BYTES = 5 * 1024 * 1024;

/** `used` is not a read: it is the agent saying a note it had read changed what it did. */
export type ReadTool = 'recall' | 'why' | 'history' | 'topic' | 'used';
export type ReadTrigger = 'tool' | 'hook-prompt' | 'hook-edit';

export interface ReadEntry {
  at: string;
  tool: ReadTool;
  trigger: ReadTrigger;
  /** Where the read was made from. A path, not content. */
  cwd: string;
  stores: number;
  matched: number;
  /** Ids shown to the model. Ids only. */
  shown: string[];
  /** Length of the query in characters, for the query-shape question in design 20.8. */
  query_chars?: number;
  session?: string;
  ms?: number;
  /** On a `used` entry only: the kind of help, from a fixed list (tools/noteUsed.ts). */
  kind?: string;
}

export function readsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(userDir(env), 'reads.jsonl');
}

export function logRead(entry: ReadEntry, env: NodeJS.ProcessEnv = process.env): void {
  const path = readsPath(env);
  try {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path) && statSync(path).size > ROTATE_BYTES) renameSync(path, `${path.slice(0, -6)}.1.jsonl`);
    // One short line per call. Appends below the pipe buffer size do not interleave.
    appendFileSync(path, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // The log is a measurement, never a reason for a read to fail.
  }
}

export function listReads(env: NodeJS.ProcessEnv = process.env): ReadEntry[] {
  const path = readsPath(env);
  if (!existsSync(path)) return [];
  const out: ReadEntry[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim().length === 0) continue;
    try {
      out.push(JSON.parse(line) as ReadEntry);
    } catch {
      // A torn line from a crash mid-write. Skip it.
    }
  }
  return out;
}

/**
 * The summary the `reads` command prints. "Followed up" is a heuristic: a hook showed an id
 * and within thirty minutes a tool call from the same directory showed the same id again,
 * which is what an agent asking for more about it looks like from here.
 */
export function summariseReads(entries: ReadEntry[]): string {
  if (entries.length === 0) return 'no reads logged yet';
  const byTool = new Map<string, number>();
  const byTrigger = new Map<string, { calls: number; showed: number }>();
  for (const e of entries) {
    byTool.set(e.tool, (byTool.get(e.tool) ?? 0) + 1);
    const t = byTrigger.get(e.trigger) ?? { calls: 0, showed: 0 };
    t.calls++;
    if (e.shown.length > 0) t.showed++;
    byTrigger.set(e.trigger, t);
  }
  const hookShows = entries.filter((e) => e.trigger === 'hook-prompt' && e.shown.length > 0);
  let followed = 0;
  for (const h of hookShows) {
    const t0 = Date.parse(h.at);
    // A use is its own signal (below), so it does not also count as a follow-up read.
    const later = entries.some(
      (e) =>
        e.trigger === 'tool' &&
        e.tool !== 'used' &&
        e.cwd === h.cwd &&
        Date.parse(e.at) > t0 &&
        Date.parse(e.at) - t0 < 30 * 60 * 1000 &&
        e.shown.some((id) => h.shown.includes(id)),
    );
    if (later) followed++;
  }
  // A use is attributed to the prompt hook when that hook showed the same id from the same
  // directory within the previous thirty minutes. Heuristic, like the follow-up count.
  const uses = entries.filter((e) => e.tool === 'used');
  let usesFromHook = 0;
  for (const u of uses) {
    const t1 = Date.parse(u.at);
    const shownByHook = entries.some(
      (e) =>
        e.trigger === 'hook-prompt' &&
        e.cwd === u.cwd &&
        Date.parse(e.at) < t1 &&
        t1 - Date.parse(e.at) < 30 * 60 * 1000 &&
        e.shown.some((id) => u.shown.includes(id)),
    );
    if (shownByHook) usesFromHook++;
  }
  const lines = [`${entries.length} read(s), ${entries[0]?.at.slice(0, 10) ?? ''} to ${entries[entries.length - 1]?.at.slice(0, 10) ?? ''}`, '', 'by tool:'];
  for (const [k, v] of [...byTool].sort((a, b) => b[1] - a[1])) lines.push(`  ${String(v).padStart(4)}  ${k}`);
  lines.push('', 'by trigger (calls, of which showed something):');
  for (const [k, v] of byTrigger) lines.push(`  ${String(v.calls).padStart(4)}  ${k}  showed ${v.showed} (${Math.round((100 * v.showed) / v.calls)}%)`);
  if (hookShows.length > 0) {
    lines.push('', `prompt-hook shows followed up by a tool read within 30 minutes: ${followed} of ${hookShows.length} (heuristic)`);
  }
  if (uses.length > 0) {
    // Uses, not notes: the same note used twice is two uses. The verifier caught the wording.
    const distinct = new Set(uses.flatMap((u) => u.shown)).size;
    lines.push('', `uses the agent reported (a note changed what it did): ${uses.length} on ${distinct} distinct note(s), of which ${usesFromHook} had been shown by the prompt hook within the previous 30 minutes (heuristic)`);
    // The first miss signal: the note mattered, and the hook never offered it in that folder
    // in the previous day. Like being thanked for a book you never recommended.
    const DAY = 24 * 60 * 60 * 1000;
    const neverShown = uses.filter((u) => {
      const t1 = Date.parse(u.at);
      return !entries.some(
        (e) => e.trigger === 'hook-prompt' && e.cwd === u.cwd && Date.parse(e.at) < t1 && t1 - Date.parse(e.at) < DAY && e.shown.some((id) => u.shown.includes(id)),
      );
    }).length;
    lines.push(`  of those, notes the prompt hook had NOT shown in that folder in the previous day: ${neverShown} of ${uses.length}. Above a third, the matching is missing what matters.`);
    // Only printed once at least one use is labelled, so a log from before the label existed
    // reads exactly as it did.
    const byKind = new Map<string, number>();
    for (const u of uses) {
      const k = u.kind ?? 'not labelled';
      byKind.set(k, (byKind.get(k) ?? 0) + 1);
    }
    if (uses.some((u) => u.kind !== undefined)) {
      lines.push(`  by kind of help: ${[...byKind].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    }
  }
  // The second miss signal: the hook said nothing, and within ten minutes a read by file
  // found notes in the same folder. Like "no messages for you" followed by three on the desk.
  const silent = entries.filter((e) => e.trigger === 'hook-prompt' && e.shown.length === 0);
  if (silent.length > 0) {
    const TEN_MIN = 10 * 60 * 1000;
    const found = silent.filter((h) => {
      const t0 = Date.parse(h.at);
      return entries.some(
        (e) => e.trigger !== 'hook-prompt' && e.tool !== 'used' && e.cwd === h.cwd && e.shown.length > 0 && Date.parse(e.at) > t0 && Date.parse(e.at) - t0 < TEN_MIN,
      );
    }).length;
    lines.push('', `silent prompt-hook runs followed within 10 minutes by a read that found notes in the same folder: ${found} of ${silent.length} (heuristic). Above a fifth, the rule is too strict.`);
  }
  return lines.join('\n');
}
