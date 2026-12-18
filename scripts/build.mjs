// Builds the one file every install route runs: dist/cli.js, with the three libraries the server
// needs bundled inside it, plus dist/THIRD-PARTY-NOTICES.txt with those libraries' licences.
//
// Why one file: the Claude Code, Gemini CLI and Cursor plugins install straight from this git
// repository and run `node <plugin folder>/dist/cli.js`, so nothing is downloaded when a session
// starts and the hooks pay no npx start-up cost (measured 2026-12-17: about 0.5 s per run through
// npx, and a 70 s hang then failure with no network). The npm package ships the same file.
// Both files are committed; `node scripts/build.mjs --check` fails when they differ from a fresh
// build, so the committed copy cannot drift from src/.
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const check = process.argv.includes('--check');
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const outDir = check ? mkdtempSync(join(tmpdir(), 'niro-memory-build-')) : join(root, 'dist');
if (!check) rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const result = await build({
  absWorkingDir: root,
  entryPoints: ['src/cli.ts'],
  outfile: join(outDir, 'cli.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  // Some bundled libraries are CommonJS and call require() for Node's own modules, which an ES
  // module does not have.
  banner: { js: "import { createRequire as __niroCreateRequire } from 'node:module';\nconst require = __niroCreateRequire(import.meta.url);" },
  define: { __NIRO_MEMORY_VERSION__: JSON.stringify(version) },
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
});

// One entry per bundled package, with its licence text, for the notices file.
const packages = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  const parts = input.split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at === -1) continue;
  const nameParts = parts[at + 1]?.startsWith('@') ? parts.slice(at + 1, at + 3) : parts.slice(at + 1, at + 2);
  const dir = join(root, ...parts.slice(0, at + 1), ...nameParts);
  if (packages.has(dir)) continue;
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const licenceFile = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
  packages.set(dir, {
    name: pkg.name,
    version: pkg.version,
    license: typeof pkg.license === 'string' ? pkg.license : 'see text',
    text: licenceFile === undefined ? '(no licence file in the package)' : readFileSync(join(dir, licenceFile), 'utf8').trim(),
  });
}
const notices = [
  'dist/cli.js bundles the following packages. Their licences follow.',
  '',
  ...[...packages.values()]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((p) => [`${'='.repeat(72)}`, `${p.name} ${p.version} (${p.license})`, `${'='.repeat(72)}`, p.text, '']),
].join('\n');
writeFileSync(join(outDir, 'THIRD-PARTY-NOTICES.txt'), notices);

if (check) {
  const stale = ['cli.js', 'THIRD-PARTY-NOTICES.txt'].filter((name) => {
    const committed = join(root, 'dist', name);
    return !existsSync(committed) || readFileSync(committed, 'utf8').replace(/\r\n/g, '\n') !== readFileSync(join(outDir, name), 'utf8');
  });
  rmSync(outDir, { recursive: true, force: true });
  if (stale.length > 0) {
    process.stderr.write(`dist${sep}${stale.join(` and dist${sep}`)} differ from a fresh build of src/. Run npm run build and commit dist/.\n`);
    process.exit(1);
  }
  process.stdout.write(`dist/ matches a fresh build (${packages.size} bundled packages)\n`);
} else {
  process.stdout.write(`built dist/cli.js ${version} (${packages.size} bundled packages)\n`);
}
