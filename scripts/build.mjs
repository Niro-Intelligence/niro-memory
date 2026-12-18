// Builds the one file every install route runs: dist/cli.js, with the three libraries the server
// needs bundled inside it, plus dist/THIRD-PARTY-NOTICES.txt with those libraries' licences.
//
// dist/ is also the Claude Code plugin (.claude-plugin/marketplace.json points at it), so this
// writes the plugin's manifest and hooks file there too. A plugin folder holding a package.json
// and a lock file gets `npm install` run on it by Claude Code: with the whole repository as the
// plugin that was 97 packages and 70 MB, compilers included (measured 2026-12-18). dist/ holds
// four files.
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
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = pkg.version;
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

// The Claude Code plugin. The hooks are the two the wizard writes into settings.json
// (src/cli/claudeHooks.ts, installClaudeHooks); test/cli/plugin.test.ts keeps them the same.
// --plugin tells the CLI the hook came from here, so a hook the wizard wrote earlier stays quiet.
const hook = (verb) => ({ type: 'command', command: `node "\${CLAUDE_PLUGIN_ROOT}/cli.js" hook ${verb} --plugin`, timeout: 5 });
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
mkdirSync(join(outDir, '.claude-plugin'), { recursive: true });
mkdirSync(join(outDir, 'hooks'), { recursive: true });
writeFileSync(join(outDir, '.claude-plugin', 'plugin.json'), json({
  name: 'niro-memory',
  version,
  description: pkg.description,
  author: { name: 'Niro', url: 'https://github.com/Niro-Intelligence' },
  homepage: 'https://github.com/Niro-Intelligence/niro-memory',
  repository: 'https://github.com/Niro-Intelligence/niro-memory',
  license: pkg.license,
  keywords: pkg.keywords,
  mcpServers: { 'niro-memory': { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/cli.js'] } },
  // No "hooks" key: Claude Code loads hooks/hooks.json from the plugin folder by itself, and some
  // versions refuse a manifest that names that same file again.
}));
writeFileSync(join(outDir, 'hooks', 'hooks.json'), json({
  hooks: {
    UserPromptSubmit: [{ hooks: [hook('prompt')] }],
    PreToolUse: [{ matcher: 'Edit|Write|MultiEdit', hooks: [hook('edit')] }],
  },
}));
const FILES = ['cli.js', 'THIRD-PARTY-NOTICES.txt', join('.claude-plugin', 'plugin.json'), join('hooks', 'hooks.json')];

if (check) {
  const stale = FILES.filter((name) => {
    const committed = join(root, 'dist', name);
    return !existsSync(committed) || readFileSync(committed, 'utf8').replace(/\r\n/g, '\n') !== readFileSync(join(outDir, name), 'utf8');
  });
  rmSync(outDir, { recursive: true, force: true });
  if (stale.length > 0) {
    process.stderr.write(`${stale.map((n) => `dist${sep}${n}`).join(', ')} differ from a fresh build. Run npm run build and commit dist/.\n`);
    process.exit(1);
  }
  process.stdout.write(`dist/ matches a fresh build (${packages.size} bundled packages)\n`);
} else {
  process.stdout.write(`built dist/cli.js ${version} (${packages.size} bundled packages)\n`);
}
