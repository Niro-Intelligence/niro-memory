/**
 * Thin git helpers.
 *
 * Every function here answers "I do not know" rather than throwing when git is missing or
 * the directory is not a repository. Nothing in the core may require git.
 */
import { execFileSync } from 'node:child_process';
import { basename, dirname } from 'node:path';

function gitRaw(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
    });
  } catch {
    return null;
  }
}

function git(cwd: string, args: string[]): string | null {
  return gitRaw(cwd, args)?.trim() ?? null;
}

export function isGitRepo(cwd: string): boolean {
  return git(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true';
}

/** Used to verify evidence before a record may be promoted. See docs/design.md 9.2. */
export function commitExists(cwd: string, sha: string): boolean {
  if (!/^[0-9a-fA-F]{4,40}$/.test(sha)) return false;
  return git(cwd, ['cat-file', '-e', `${sha}^{commit}`]) !== null;
}

export function currentCommit(cwd: string): string | null {
  return git(cwd, ['rev-parse', 'HEAD']);
}

export interface RepoIdentity {
  /** Top folder of this checkout. A worktree has its own. */
  root: string;
  /**
   * The repository's own name: the folder of its main checkout. For a worktree in
   * `temp-worktrees/svc-a-feat` it is still `svc-a`, which is what a misstep's `repo` names.
   */
  name: string;
  commit: string;
  /** The git folder every checkout of this repository shares. Same value means same repository. */
  commonDir: string;
}

/**
 * Which repository `dir` belongs to, by its real name, or null outside one or when the
 * layout leaves the name in doubt.
 *
 * Runs git with every GIT_* variable removed. GIT_DIR, GIT_WORK_TREE and GIT_COMMON_DIR each
 * make git answer for a repository other than the folder it is asked about, which made a plain
 * folder report another repository's commit (found in review on 2026-10-14). None of the
 * others matter to `rev-parse`, so removing them all is simpler than keeping a list.
 */
export function repoIdentity(dir: string): RepoIdentity | null {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_')) env[key] = value;
  }
  let out: string;
  try {
    out = execFileSync('git', ['rev-parse', '--show-toplevel', '--path-format=absolute', '--git-dir', '--git-common-dir', 'HEAD'], {
      cwd: dir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
    });
  } catch {
    return null;
  }
  const [root, gitDir, commonDir, commit] = out.trim().split('\n').map((l) => l.trim());
  if (root === undefined || gitDir === undefined || commonDir === undefined || commit === undefined) return null;
  if (!/^[0-9a-f]{40}$/.test(commit)) return null;
  const name = nameFromGitFolder(commonDir, root);
  if (name === null) return null;
  // A main checkout (its own git folder is the shared one) must sit in a folder of that name.
  // When it does not, as with `git init --separate-git-dir`, the folder and the git folder
  // disagree about the name, and neither is safe to use.
  if (gitDir === commonDir && basename(root) !== name) return null;
  return { root, name, commit, commonDir };
}

/**
 * The repository name a shared git folder implies, or null for a layout this cannot name.
 *
 *   `<svc-a>/.git`                     svc-a, a normal checkout and its worktrees
 *   `<parent>/svc-a.git`               svc-a, a bare repository and its worktrees
 *   `<super>/.git/modules/<path>`      the checkout's own folder, a submodule
 *
 * Anything else (for example worktrees around a `.bare` folder) answers null: guessing would
 * name a repository after one of its worktrees.
 */
function nameFromGitFolder(commonDir: string, root: string): string | null {
  const last = basename(commonDir);
  if (last === '.git') return basename(dirname(commonDir));
  if (last.endsWith('.git')) return last.slice(0, -4);
  if (/[\\/]\.git[\\/]modules[\\/]/.test(commonDir)) return basename(root);
  return null;
}

/**
 * Which of the given repo-relative paths have uncommitted changes.
 *
 * This is what stops the obligation reminder claiming an edit it cannot see: an MCP server
 * observes its own tool calls and nothing else. See docs/design.md 12.3.
 */
export function modifiedFiles(cwd: string, paths: string[]): string[] {
  if (paths.length === 0) return [];
  // Deliberately NOT the trimming helper. Porcelain output is fixed width: two status
  // characters then a space then the path, and the first status character is a space for an
  // unstaged change. Trimming the whole output ate that space and every path came back
  // missing its first character, so the reminder silently never matched anything.
  const out = gitRaw(cwd, ['status', '--porcelain', '--', ...paths]);
  if (out === null) return [];
  return out
    .split('\n')
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3))
    .map((path) => {
      // Renames are reported as `old -> new`; the file that exists now is the one we want.
      const arrow = path.indexOf(' -> ');
      return arrow === -1 ? path : path.slice(arrow + 4);
    })
    .map((path) => path.replace(/^"(.*)"$/, '$1'))
    .filter((path) => path.length > 0);
}

export interface CommitSummary {
  sha: string;
  date: string;
  subject: string;
}

/**
 * Recent commits touching the given paths.
 *
 * Used by `why` so an answer can mix what was recorded with what git already knows. Git
 * history is offered as context, never as the reason: it says what changed and when, which
 * is exactly the half that was never the missing piece.
 */
export function commitsTouching(cwd: string, paths: string[], limit = 10): CommitSummary[] {
  if (paths.length === 0) return [];
  const out = git(cwd, [
    'log',
    `-n${limit}`,
    '--format=%h%x1f%ad%x1f%s',
    '--date=short',
    '--',
    ...paths,
  ]);
  if (out === null || out.length === 0) return [];
  return out
    .split('\n')
    .map((line) => line.split('\x1f'))
    .filter((parts) => parts.length === 3)
    .map((parts) => ({ sha: parts[0] ?? '', date: parts[1] ?? '', subject: parts[2] ?? '' }));
}

/** How many commits have touched these paths in total. The denominator for a coverage gap. */
export function commitCountTouching(cwd: string, paths: string[]): number {
  if (paths.length === 0) return 0;
  const out = git(cwd, ['rev-list', '--count', 'HEAD', '--', ...paths]);
  const parsed = out === null ? Number.NaN : Number.parseInt(out, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}
