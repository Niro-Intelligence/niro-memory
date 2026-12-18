// dist/ is what plugin users install: the Claude Code marketplace serves it straight from the
// default branch. So it changes only in a release, together with a new version in package.json,
// and then it must be exactly what a fresh build of src/ gives. Between releases src/ moves on and
// dist/ stays at the last release, which means two people on the same version always run the same
// code, and contributors never commit dist/.
//
// Usage: node scripts/check-release.mjs <base commit>
// The base is what the change is measured against: a pull request's base, the commit main was at
// before a push, or the point a branch left main. CI works it out (.github/workflows/test.yml).
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * What changed between the point `base` and HEAD share, and HEAD: the dist/ files, the version in
 * package.json, and whether that point had a bundle at all (the first one is not a version change).
 */
export function changesSince(root, base) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const from = git('merge-base', base, 'HEAD');
  const version = (rev) => JSON.parse(git('show', `${rev}:package.json`)).version;
  let baseHadDist = true;
  try {
    git('cat-file', '-e', `${from}:dist/cli.js`);
  } catch {
    baseHadDist = false;
  }
  return {
    from,
    distFiles: git('diff', '--name-only', from, 'HEAD', '--', 'dist').split('\n').filter(Boolean),
    baseVersion: version(from),
    headVersion: version('HEAD'),
    baseHadDist,
  };
}

/**
 * The rule. 'fail': dist/ changed without a new version. 'compare': a release (or the first
 * bundle), so dist/ must match a fresh build. 'nothing': neither changed.
 */
export function decide({ distFiles, baseVersion, headVersion, baseHadDist }) {
  const versionChanged = baseVersion !== headVersion;
  if (distFiles.length > 0 && !versionChanged && baseHadDist) return 'fail';
  if (distFiles.length > 0 || versionChanged) return 'compare';
  return 'nothing';
}

function main() {
  const base = process.argv[2];
  if (base === undefined || base === '') {
    process.stderr.write('usage: node scripts/check-release.mjs <base commit>\n');
    process.exit(2);
  }
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const changes = changesSince(root, base);
  const node = (script) => execFileSync(process.execPath, [join(root, 'scripts', script), '--check'], { cwd: root, stdio: 'inherit' });
  // The manifests outside dist/ carry package.json's version and description at every commit.
  node('sync-version.mjs');
  const short = changes.from.slice(0, 7);
  switch (decide(changes)) {
    case 'fail':
      process.stderr.write(
        `dist/ changed since ${short} but the version is still ${changes.headVersion}: ${changes.distFiles.join(', ')}.\n` +
          `dist/ changes only in a release. Leave it out of your commit (git checkout ${short} -- dist),\n` +
          'or make a release with npm version <new>.\n',
      );
      process.exit(1);
      break;
    case 'compare':
      process.stdout.write(`release: ${changes.baseVersion} to ${changes.headVersion}${changes.baseHadDist ? '' : ' (first bundle)'}\n`);
      node('build.mjs');
      break;
    default:
      process.stdout.write(`dist/ unchanged since ${short} and still at ${changes.headVersion}; it changes only in a release\n`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
