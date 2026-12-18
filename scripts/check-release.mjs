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
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Compares two versions x.y.z[-pre]; a pre-release sorts before its release. */
export function compareVersions(a, b) {
  const [coreA, preA] = String(a).split('-', 2);
  const [coreB, preB] = String(b).split('-', 2);
  const nums = (core) => core.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [nums(coreA), nums(coreB)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  }
  if (preA === preB) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  return preA < preB ? -1 : 1;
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
 * The rule. 'version': a release did not raise the version. 'dist': dist/ differs from the last
 * release's. 'compare': this commit is a release, or no release has had a bundle yet, so dist/
 * must match a fresh build. 'nothing': dist/ is the last release's.
 */
export function decide({ releases, releaseIsHead, distAtHead, distAtRelease }) {
  for (let i = 1; i < releases.length; i++) {
    if (compareVersions(releases[i - 1].version, releases[i].version) >= 0) return 'version';
  }
  if (releaseIsHead || distAtRelease === null) return 'compare';
  if (distAtHead !== distAtRelease) return 'dist';
  return 'nothing';
}

function main() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const state = releaseState(root);
  const node = (script) => execFileSync(process.execPath, [join(root, 'scripts', script), '--check'], { cwd: root, stdio: 'inherit' });
  // The manifests outside dist/ carry package.json's version and description at every commit.
  node('sync-version.mjs');
  const short = (state.lastRelease ?? '').slice(0, 7);
  const versions = state.releases.map((r) => r.version);
  switch (decide(state)) {
    case 'version':
      process.stderr.write(`each release needs a higher version than the one before; releases so far: ${versions.join(', ')}\n`);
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
      process.stdout.write(`dist/ is the last release's (${versions.at(-1)}, ${short}); it changes only in a release\n`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
