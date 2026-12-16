/**
 * Where records live.
 *
 * Git is optional throughout. Without a repository the store simply roots itself at the
 * working directory, and the features that genuinely need git switch off elsewhere.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Tier } from '../record/types.ts';

export const STORE_DIRNAME = 'niro-memory';

/** Walks up looking for a `.git`. Returns null outside a repository, which is not an error. */
export function findRepoRoot(startDir: string = process.cwd()): string | null {
  let current = resolve(startDir);
  for (;;) {
    if (existsSync(join(current, '.git'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function findStoreRoot(startDir: string = process.cwd()): string {
  return join(findRepoRoot(startDir) ?? resolve(startDir), STORE_DIRNAME);
}

export function tierDir(storeRoot: string, tier: Tier): string {
  return join(storeRoot, tier);
}

export function recordPath(storeRoot: string, tier: Tier, id: string): string {
  return join(tierDir(storeRoot, tier), `${id}.md`);
}
