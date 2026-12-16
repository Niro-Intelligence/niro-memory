/**
 * Which repository a record belongs to.
 *
 * The store used to be chosen from wherever the server happened to be started. That is
 * wrong whenever you work from a folder that CONTAINS repositories rather than being one:
 * a note about ai-orchestrator ended up filed next to the working directory instead of with
 * the code it explains, losing its commit stamp and never being found again by anyone
 * working in that repository.
 *
 * A record belongs to the repository that owns the code it points at. So the home is
 * resolved from the anchors, not from the working directory.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { findRepoRoot, STORE_DIRNAME } from './paths.ts';
import { registeredStores } from './registry.ts';

const MAX_SIBLING_SCAN = 200;

/** Immediate subdirectories of `dir` that are themselves git repositories. */
export function childRepos(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir).slice(0, MAX_SIBLING_SCAN);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith('.')) continue;
    const full = join(dir, entry);
    try {
      if (statSync(full).isDirectory() && existsSync(join(full, '.git'))) out.push(full);
    } catch {
      // unreadable entry, skip
    }
  }
  return out;
}

/**
 * Repositories sitting alongside the one you are standing in.
 *
 * Added after the first version handled only two of the three positions a developer can be
 * in. Being inside a repository worked, and being in the parent of several worked, but
 * being in a SIBLING did not: an agent running from one service and asking about another
 * found nothing at all, because the other service is neither above nor below it.
 */
export function siblingRepos(startDir: string): string[] {
  const own = findRepoRoot(startDir) ?? resolve(startDir);
  const parent = dirname(own);
  if (parent === own) return [];
  return childRepos(parent).filter((repo) => repo !== own);
}

/**
 * Turns whatever path the agent wrote into an absolute one.
 *
 * An agent working from a parent folder may write the path relative to the repository
 * (`src/main/...`) or relative to where it is standing (`ai-orchestrator/src/main/...`).
 * Both are reasonable, so both are accepted.
 */
export function locateFile(startDir: string, file: string): string | null {
  if (isAbsolute(file)) return existsSync(file) ? file : null;

  const direct = join(startDir, file);
  if (existsSync(direct)) return direct;

  const owningRepo = findRepoRoot(startDir);
  if (owningRepo !== null) {
    const fromRepo = join(owningRepo, file);
    if (existsSync(fromRepo)) return fromRepo;
  }

  for (const child of childRepos(startDir)) {
    const candidate = join(child, file);
    if (existsSync(candidate)) return candidate;
  }
  // A sibling service. Common the moment somebody works in one repository and refers to
  // another, which in a projects folder is most of the time.
  for (const sibling of siblingRepos(startDir)) {
    const candidate = join(sibling, file);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export interface PlacedPath {
  /** The path as the agent wrote it. */
  original: string;
  /** Relative to the home repository, or unchanged when it could not be located. */
  relative: string;
  /** The repository that owns the file, if any. */
  repoRoot: string | null;
  /** True when the file belongs to a different repository than the record's home. */
  foreign: boolean;
}

export interface Home {
  /** Where verification runs and what paths are relative to. */
  repoRoot: string;
  /** Where records for this home are written. */
  storeRoot: string;
  hasGit: boolean;
  paths: PlacedPath[];
}

/**
 * Picks the home repository for a set of files, and rewrites the paths to suit it.
 *
 * The winner is the repository owning the most of them. A record spanning two repositories
 * gets one home and keeps the others as foreign anchors, which is what the design says for
 * cross-repository decisions.
 */
export function resolveHome(startDir: string, files: string[]): Home {
  const located = files.map((file) => {
    const absolute = locateFile(startDir, file);
    const repoRoot = absolute === null ? null : findRepoRoot(absolute.slice(0, absolute.lastIndexOf(sep)));
    return { file, absolute, repoRoot };
  });

  const votes = new Map<string, number>();
  for (const entry of located) {
    if (entry.repoRoot === null) continue;
    votes.set(entry.repoRoot, (votes.get(entry.repoRoot) ?? 0) + 1);
  }

  let winner: string | null = null;
  let best = 0;
  for (const [root, count] of votes) {
    if (count > best) {
      winner = root;
      best = count;
    }
  }

  const fallback = findRepoRoot(startDir);
  const repoRoot = winner ?? fallback ?? resolve(startDir);
  const hasGit = winner !== null || fallback !== null;

  const paths: PlacedPath[] = located.map((entry) => {
    if (entry.absolute === null) {
      return { original: entry.file, relative: entry.file, repoRoot: null, foreign: false };
    }
    const foreign = entry.repoRoot !== null && entry.repoRoot !== repoRoot;
    const base = foreign ? entry.repoRoot : repoRoot;
    return {
      original: entry.file,
      relative: relative(base ?? repoRoot, entry.absolute).split(sep).join('/'),
      repoRoot: entry.repoRoot,
      foreign,
    };
  });

  return { repoRoot, storeRoot: join(repoRoot, STORE_DIRNAME), hasGit, paths };
}

/**
 * Every store a lookup should consider: this repository, any beneath it, any alongside it,
 * and every store this machine has registered (see registry.ts). Records are matched by
 * their own anchor paths, so searching more places cannot produce a wrong answer, only a
 * slower one.
 */
export function candidateStores(startDir: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = new Set<string>();
  const own = findRepoRoot(startDir);
  if (own !== null) roots.add(own);
  for (const child of childRepos(startDir)) roots.add(child);
  for (const sibling of siblingRepos(startDir)) roots.add(sibling);
  if (roots.size === 0) roots.add(resolve(startDir));
  const stores = new Set([...roots].map((root) => join(root, STORE_DIRNAME)));
  for (const registered of registeredStores(env)) stores.add(registered);
  return [...stores];
}
