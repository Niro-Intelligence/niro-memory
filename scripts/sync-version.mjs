// The version is written once, in package.json. This copies it into every plugin manifest, which
// each client reads on its own: Claude Code (and Copilot CLI and VS Code, which read the same
// file), Gemini CLI and Cursor. `npm version <new>` runs it (the "version" script in package.json).
// With --check it changes nothing and fails when any manifest disagrees, which CI runs.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const check = process.argv.includes('--check');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const manifests = ['.claude-plugin/plugin.json', 'gemini-extension.json', '.cursor-plugin/plugin.json'];

const wrong = [];
for (const file of manifests) {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  const manifest = JSON.parse(text);
  if (manifest.version === version) continue;
  wrong.push(`${file} has ${manifest.version ?? '(none)'}`);
  if (!check) {
    manifest.version = version;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

if (check && wrong.length > 0) {
  process.stderr.write(`package.json has ${version}, but ${wrong.join(', ')}. Run node scripts/sync-version.mjs.\n`);
  process.exit(1);
}
process.stdout.write(check ? `all ${manifests.length} manifests carry ${version}\n` : `manifests set to ${version}${wrong.length === 0 ? ' (no change)' : ''}\n`);
