/**
 * Test fixtures on disk.
 *
 * Fixtures are synthetic. Never real repository data, and never anything that looks like a
 * real credential outside the deliberately invented ones in the `sensitive` fixture.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURES = join(HERE, '..', 'fixtures');

// A developer's real ~/.niro-memory (registry, missteps, sessions, reads, retrieval cache)
// must never leak into a test run, and a test run must never write into it. Child
// processes spawned by the server tests inherit this.
if (process.env['NIRO_MEMORY_HOME'] === undefined) {
  process.env['NIRO_MEMORY_HOME'] = mkdtempSync(join(tmpdir(), 'niro-memory-home-'));
}

export interface TempRepo {
  dir: string;
  storeRoot: string;
  git(...args: string[]): string;
  commit(message: string): string;
  write(relativePath: string, contents: string): void;
  cleanup(): void;
}

/**
 * Each repository gets a private parent directory. Straight under the temp directory, every
 * test's repository would be a sibling of every other test's, and a lookup that searches
 * sibling stores (which is the product's behaviour) would see stores other test files are
 * planting at the same moment.
 */
function makeDir(): string {
  const parent = mkdtempSync(join(tmpdir(), 'niro-memory-test-'));
  const dir = join(parent, 'repo');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Copies a fixture into a throwaway directory. `git: false` produces FX-7, a plain folder
 * with no repository at all, which is the case that must not crash anything.
 */
export function tempRepo(fixture: string | null, options: { git?: boolean } = {}): TempRepo {
  const dir = makeDir();
  if (fixture !== null) cpSync(join(FIXTURES, fixture), dir, { recursive: true });

  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

  if (options.git !== false) {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'Test');
  }

  const repo: TempRepo = {
    dir,
    storeRoot: join(dir, 'niro-memory'),
    git,
    commit(message: string): string {
      git('add', '-A');
      git('commit', '-q', '-m', message);
      return git('rev-parse', 'HEAD');
    },
    write(relativePath: string, contents: string): void {
      const full = join(dir, relativePath);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, contents, 'utf8');
    },
    cleanup(): void {
      rmSync(dirname(dir), { recursive: true, force: true });
    },
  };
  return repo;
}
