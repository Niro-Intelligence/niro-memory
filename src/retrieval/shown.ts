/**
 * What a session has already been shown.
 *
 * A record shown once per session is a nudge. The same record on every turn is noise, and
 * noise is how a tool gets switched off. The MCP server keeps this in memory because one
 * client is one process. A hook is a new process on every prompt, so its copy lives on disk
 * under the user directory, keyed by the session id the hook is handed, and is deleted after
 * seven days so the directory stays bounded.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { userDir } from '../store/userDir.ts';

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function sessionsDir(env: NodeJS.ProcessEnv): string {
  return join(userDir(env), 'sessions');
}

function safeId(sessionId: string): string {
  const cleaned = sessionId.replace(/[^A-Za-z0-9_-]/g, '_');
  return cleaned.length === 0 ? 'unknown' : cleaned.slice(0, 120);
}

export function loadShown(sessionId: string, env: NodeJS.ProcessEnv = process.env): Set<string> {
  const path = join(sessionsDir(env), `${safeId(sessionId)}.json`);
  if (!existsSync(path)) return new Set();
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveShown(sessionId: string, shown: Set<string>, env: NodeJS.ProcessEnv = process.env): void {
  const dir = sessionsDir(env);
  try {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${safeId(sessionId)}.json`);
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify([...shown]), 'utf8');
    renameSync(temporary, path);
  } catch {
    // Losing the shown set repeats a nudge once. Not worth failing a prompt over.
  }
}

/** Removes session files older than seven days. Returns how many were removed. */
export function pruneSessions(env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): number {
  const dir = sessionsDir(env);
  if (!existsSync(dir)) return 0;
  let removed = 0;
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    try {
      if (now - statSync(path).mtimeMs > MAX_AGE_MS) {
        rmSync(path, { force: true });
        removed++;
      }
    } catch {
      // Already gone.
    }
  }
  return removed;
}
