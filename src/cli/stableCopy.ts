/**
 * A copy of this package in a folder that does not go away.
 *
 * `npx @niroai/memory install` runs from npx's cache. Anything registered by that path (the
 * Claude Code hooks, the git hook, each client's entry) breaks silently the day npm cleans the
 * cache: the hint on every prompt just stops. So when install runs from that cache, it copies the
 * package and its dependencies into `<NIRO_MEMORY_HOME>/app` and registers that path instead.
 * Decision 01MA00PTVFDW6JHFKA5RDFVD7G. (Rejected: hooks that call `npx` on every prompt, because
 * npx's start-up time comes out of the hook's time limit, HOOK_TIMEOUT_SECONDS in claudeHooks.ts.)
 *
 * The copy is replaced when the version differs or a dependency is missing, and replaced whole:
 * the new tree is built beside the old one and swapped in with renames, so a half-copied tree is
 * never live. A running server keeps the files it already opened. If an update fails, a working
 * older copy stays registered rather than the cache path. Size: since the server is bundled into
 * one file (scripts/build.mjs), the package has no dependencies and the copy is 1.8 MB, where it
 * was 31 MB and 92 packages. The dependency check in isComplete stays, so a future dependency is
 * still copied and checked.
 */
import { cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

export const PACKAGE_NAME = '@niroai/memory';

interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
}

function readPackage(dir: string): PackageJson | null {
  const file = join(dir, 'package.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as PackageJson;
  } catch {
    return null;
  }
}

/** The folder holding this package's package.json, walking up from the CLI file. */
export function packageRootOf(cliPath: string): string | null {
  let dir = dirname(cliPath);
  for (let i = 0; i < 6; i++) {
    if (readPackage(dir)?.name === PACKAGE_NAME) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

export function isInNpxCache(cliPath: string): boolean {
  return cliPath.split(/[\\/]/).includes('_npx');
}

export interface StableCopyResult {
  /** The CLI path to register: inside the stable copy, or the original when no copy was needed. */
  cliPath: string;
  /** kept-old: the update failed and an older working copy is still the one registered. */
  outcome: 'not-needed' | 'copied' | 'current' | 'kept-old' | 'failed';
  message?: string;
}

/**
 * Make sure a stable copy exists when running from npx's cache, and say where its CLI is.
 * `appRoot` is the folder that will hold `node_modules` (normally `<NIRO_MEMORY_HOME>/app`).
 */
export function ensureStableCopy(cliPath: string, appRootGiven: string): StableCopyResult {
  if (!isInNpxCache(cliPath)) return { cliPath, outcome: 'not-needed' };
  // A relative NIRO_MEMORY_HOME would register a path that depends on the client's folder.
  const appRoot = resolve(appRootGiven);
  const root = packageRootOf(cliPath);
  // npx installs the package and its dependencies side by side in one node_modules folder.
  const modules = root === null ? null : dirname(dirname(root));
  if (root === null || modules === null || basename(modules) !== 'node_modules') {
    return { cliPath, outcome: 'failed', message: 'could not find the package folder inside the npx cache' };
  }
  const target = join(appRoot, 'node_modules', relative(modules, cliPath));
  const wanted = readPackage(root);
  recoverOrRemoveLeftovers(appRoot);
  if (isComplete(appRoot, wanted, target)) return { cliPath: target, outcome: 'current' };

  const fresh = `${appRoot}.new-${process.pid}`;
  const old = `${appRoot}.old-${process.pid}`;
  try {
    // Symlinks (node_modules/.bin) are copied as links; npm writes them relative.
    cpSync(modules, join(fresh, 'node_modules'), { recursive: true, verbatimSymlinks: true });
    if (existsSync(appRoot)) renameSync(appRoot, old);
    try {
      renameSync(fresh, appRoot);
    } catch (error) {
      // Another install may have put its copy in place between the two renames.
      if (!existsSync(appRoot) && existsSync(old)) renameSync(old, appRoot);
      if (!isComplete(appRoot, wanted, target)) throw error;
    }
    return { cliPath: target, outcome: 'copied' };
  } catch (error) {
    const why = (error as Error).message;
    if (existsSync(target)) {
      return { cliPath: target, outcome: 'kept-old', message: `could not update the copy in ${appRoot} (${why}), so the existing copy stays in use` };
    }
    // If the old copy could not be put back, it stays where it is; the next install moves it back.
    return { cliPath, outcome: 'failed', message: `could not copy the package to ${appRoot} (${why})` };
  } finally {
    removeQuietly(fresh);
    // Only once the live folder is back: never delete the one working copy.
    if (existsSync(appRoot)) removeQuietly(old);
  }
}

/** A failed delete must not stop the install: the leftover is removed by a later run. */
function removeQuietly(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Kept; recoverOrRemoveLeftovers clears it next time.
  }
}

/** The copy has this version, its CLI file, and every dependency the package names. */
function isComplete(appRoot: string, wanted: PackageJson | null, target: string): boolean {
  const modules = join(appRoot, 'node_modules');
  const installed = readPackage(join(modules, ...PACKAGE_NAME.split('/')));
  if (installed === null || wanted === null || installed.version !== wanted.version || !existsSync(target)) return false;
  // npm puts a dependency at the top level unless two versions clash; then it nests it here.
  const nested = join(modules, ...PACKAGE_NAME.split('/'), 'node_modules');
  return Object.keys(wanted.dependencies ?? {}).every((name) =>
    [modules, nested].some((base) => existsSync(join(base, ...name.split('/'), 'package.json'))),
  );
}

/**
 * Folders left by an install that crashed or could not finish: `app.new-<pid>` and
 * `app.old-<pid>` whose process is gone. When `app` itself is missing, an old copy is moved
 * back first, because hooks may still point at it. Anything that cannot be moved or deleted
 * is left for the next run.
 */
function recoverOrRemoveLeftovers(appRoot: string): void {
  const parent = dirname(appRoot);
  if (!existsSync(parent)) return;
  const pattern = new RegExp(`^${basename(appRoot).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(new|old)-(\\d+)$`);
  for (const name of readdirSync(parent)) {
    const match = pattern.exec(name);
    if (match === null || isRunning(Number(match[2]))) continue;
    if (match[1] === 'old' && !existsSync(appRoot)) {
      try {
        renameSync(join(parent, name), appRoot);
        continue;
      } catch {
        continue; // keep it rather than delete the only copy
      }
    }
    removeQuietly(join(parent, name));
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
