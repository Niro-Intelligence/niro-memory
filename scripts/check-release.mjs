// dist/ is what plugin users install: the Claude Code marketplace serves it straight from the
// default branch. So it changes only in a release, the commit where package.json gets a new
// version, and there it must be exactly what a fresh build of src/ gives. Between releases src/
// moves on and dist/ stays as the release left it, and contributors never commit dist/.
//
// Usage: node scripts/check-release.mjs
// It needs no base commit: it finds the last release in HEAD's own history (following first
// parents, which on main is main itself) and compares with that. So a broken commit is reported by
// every later commit too, not only by the push that brought it.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Compares two versions by semver precedence: x.y.z numerically, then a pre-release comes before
 * its release, and pre-release parts compare one by one (numbers as numbers, below words).
 * Build metadata after "+" is ignored.
 */
export function compareVersions(a, b) {
  const parse = (v) => {
    const text = String(v).split('+')[0];
    const dash = text.indexOf('-');
    const core = (dash === -1 ? text : text.slice(0, dash)).split('.').map((n) => Number.parseInt(n, 10) || 0);
    return { core, pre: dash === -1 ? [] : text.slice(dash + 1).split('.') };
  };
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) {
    const [p, q] = [x.core[i] ?? 0, y.core[i] ?? 0];
    if (p !== q) return p < q ? -1 : 1;
  }
  if (x.pre.length === 0 || y.pre.length === 0) return Math.sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    if (p === q) continue;
    const [pn, qn] = [/^\d+$/.test(p), /^\d+$/.test(q)];
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * Reads HEAD's history: every commit that changed package.json's version (a release), oldest
 * first, and the dist/ folder at HEAD and at the last release, as git tree ids (null when absent).
 */
export function releaseState(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const quiet = (...args) => {
    try {
      return git(...args);
    } catch {
      return null;
    }
  };
  const version = (rev) => {
    const text = quiet('show', `${rev}:package.json`);
    return text === null ? null : (JSON.parse(text).version ?? null);
  };
  // In a shallow clone the oldest commit fetched looks like the first commit of all, so it would
  // count as a release, and every answer would be wrong.
  if (git('rev-parse', '--is-shallow-repository') === 'true') {
    throw new Error('the clone is shallow; the release check needs the whole history (git fetch --unshallow, or fetch-depth: 0)');
  }
  const head = git('rev-parse', 'HEAD');
  const releases = [];
  for (const line of git('log', '--first-parent', '--format=%H %P', '--', 'package.json').split('\n').filter(Boolean)) {
    const [sha, parent] = line.split(' ');
    const v = version(sha);
    if (v !== null && (parent === undefined || version(parent) !== v)) releases.push({ sha, version: v });
  }
  releases.reverse();
  const last = releases.at(-1);
  return {
    releases,
    lastRelease: last?.sha ?? null,
    releaseIsHead: last?.sha === head,
    distAtHead: quiet('rev-parse', 'HEAD:dist'),
    distAtRelease: last === undefined ? null : quiet('rev-parse', `${last.sha}:dist`),
  };
}

/**
 * The rule. 'version': the last release is not higher than every earlier one. 'dist': dist/ differs from the last
 * release's. 'compare': this commit is a release, or no release has had a bundle yet, so dist/
 * must match a fresh build. 'nothing': dist/ is the last release's.
 */
export function decide({ releases, releaseIsHead, distAtHead, distAtRelease }) {
  // Only the last release is judged, against every earlier one: a release that went down (a
  // revert, say) is reported until a later release raises the version again.
  const last = releases.at(-1);
  if (last !== undefined && releases.slice(0, -1).some((r) => compareVersions(r.version, last.version) >= 0)) return 'version';
  if (releaseIsHead || distAtRelease === null) return 'compare';
  if (distAtHead !== distAtRelease) return 'dist';
  return 'nothing';
}

/** scripts/build.mjs --check exits with this when dist/ differs from a fresh build. */
const DIST_DIFFERS = 3;

/**
 * Whether the last release's dist/ is what a fresh build of that release's own source gives,
 * checked in a temporary worktree at the release. Run from every later commit too, so a release
 * that went out wrong stays reported, not only on the push that made it. Returns 'match',
 * 'differs', or the reason the check itself could not run (no network for npm ci, say), which is
 * not the release's fault and is reported as such.
 */
function lastReleaseBuildsAsCommitted(root, sha) {
  let dir;
  let added = false;
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    dir = mkdtempSync(join(tmpdir(), 'niro-memory-release-'));
    git('worktree', 'add', '--detach', dir, sha);
    added = true;
    const lock = (rev) => execFileSync('git', ['show', `${rev}:package-lock.json`], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (lock(sha) === lock('HEAD') && existsSync(join(root, 'node_modules'))) {
      symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'junction');
    } else {
      // Its own dependencies, as locked at the release; no install scripts run.
      execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
        cwd: dir, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32',
      });
    }
    try {
      execFileSync(process.execPath, [join(dir, 'scripts', 'build.mjs'), '--check'], { cwd: dir, stdio: 'inherit' });
      return 'match';
    } catch (error) {
      if (error?.status === DIST_DIFFERS) return 'differs';
      throw error;
    }
  } catch (error) {
    return `could not rebuild it: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
  } finally {
    if (dir !== undefined) {
      try {
        // The link goes first, so nothing that removes the worktree can follow it into the real
        // node_modules (a junction on Windows).
        rmSync(join(dir, 'node_modules'), { force: true });
      } catch {
        // a real node_modules from npm ci: removed with the folder below
      }
      try {
        if (added) git('worktree', 'remove', '--force', dir);
      } catch {
        // the folder is removed below; git forgets the worktree at its next prune
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

function main() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  let state;
  try {
    state = releaseState(root);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
  // Each check prints its own reason; a failure ends here with exit 1, not a stack trace.
  const node = (script) => {
    try {
      execFileSync(process.execPath, [join(root, 'scripts', script), '--check'], { cwd: root, stdio: 'inherit' });
    } catch {
      process.exit(1);
    }
  };
  // The manifests outside dist/ carry package.json's version and description at every commit.
  node('sync-version.mjs');
  const short = (state.lastRelease ?? '').slice(0, 7);
  const versions = state.releases.map((r) => r.version);
  switch (decide(state)) {
    case 'version':
      process.stderr.write(`the last release (${versions.at(-1)}) is not higher than an earlier one; releases so far: ${versions.join(', ')}.\nMake a new release with a higher version: npm version <new>.\n`);
      process.exit(1);
      break;
    case 'dist':
      process.stderr.write(
        `dist/ differs from the last release (${versions.at(-1)}, ${short}), and the version has not changed.\n` +
          `dist/ changes only in a release. Put it back (git checkout ${short} -- dist), or make a release with npm version <new>.\n`,
      );
      process.exit(1);
      break;
    case 'compare':
      process.stdout.write(state.releaseIsHead ? `release ${versions.at(-1)}\n` : 'no release has a bundle yet, so dist/ follows src/\n');
      node('build.mjs');
      break;
    default:
      process.stdout.write(`dist/ is the last release's (${versions.at(-1)}, ${short}); checking that release builds as committed\n`);
      {
        const result = lastReleaseBuildsAsCommitted(root, state.lastRelease);
        if (result === 'differs') {
          process.stderr.write(`the last release (${versions.at(-1)}, ${short}) has a dist/ that its own source does not build. Make a new release.\n`);
          process.exit(1);
        }
        if (result !== 'match') {
          process.stderr.write(`could not check the last release (${versions.at(-1)}, ${short}); this says nothing about the release itself: ${result}\n`);
          process.exit(1);
        }
      }
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
