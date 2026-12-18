// The version and the description are written once, in package.json. This copies them into the
// Gemini CLI and Cursor manifests and the Claude Code marketplace entry (which has no version: the
// plugin's own manifest in dist/ carries it). `npm version <new>` runs it (the "version" script in package.json).
// With --check it changes nothing and fails when any manifest disagrees, which CI runs.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const check = process.argv.includes('--check');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = pkg.version;
// The Claude Code plugin's manifest is written by scripts/build.mjs into dist/, with the version.
const manifests = ['gemini-extension.json', '.cursor-plugin/plugin.json', '.claude-plugin/marketplace.json'];

const wrong = [];
for (const file of manifests) {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  const manifest = JSON.parse(text);
  const isMarketplace = file.endsWith('marketplace.json');
  const entry = isMarketplace ? manifest.plugins?.[0] : manifest;
  if (entry === undefined) throw new Error(`${file} lists no plugin`);
  const versionWrong = !isMarketplace && entry.version !== version;
  if (!versionWrong && entry.description === pkg.description) continue;
  wrong.push(`${file} has ${versionWrong ? `version ${entry.version ?? '(none)'}` : 'another description'}`);
  if (!check) {
    if (!isMarketplace) entry.version = version;
    entry.description = pkg.description;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

if (check && wrong.length > 0) {
  process.stderr.write(`package.json disagrees: ${wrong.join(', ')}. Run node scripts/sync-version.mjs.\n`);
  process.exit(1);
}
process.stdout.write(check ? `all ${manifests.length} manifests carry ${version} and the package description\n` : `manifests set to ${version}${wrong.length === 0 ? ' (no change)' : ''}\n`);
