/**
 * The machine-local store registry.
 *
 * A lookup used to search the repository you are in, the ones inside it and the ones beside
 * it, and nothing else. On 2026-09-07 a session under one parent folder asked about a file in
 * a repository under another and was told nothing was recorded, while a record anchored to
 * that exact file had existed for four days. So every store this machine writes to is listed
 * here, and lookups search the union. See docs/design.md 10.4.
 *
 * Paths that no longer exist are dropped when read. The file is never committed.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { userDir } from './userDir.ts';

export function registryPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(userDir(env), 'stores.json');
}

function readList(path: string): string[] {
  if (!existsSync(path)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    // A corrupt registry costs one re-registration per store, not a crash on every lookup.
    return [];
  }
}

/** Stores this machine has written to or visited, minus any that no longer exist. */
export function registeredStores(env: NodeJS.ProcessEnv = process.env): string[] {
  return readList(registryPath(env)).filter((p) => existsSync(p));
}

/** Adds a store. Returns true when it was new. */
export function registerStore(storeRoot: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const path = registryPath(env);
  const current = readList(path);
  if (current.includes(storeRoot)) return false;
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify([...current, storeRoot], null, 2)}\n`, 'utf8');
  renameSync(temporary, path);
  return true;
}
