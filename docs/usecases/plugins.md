# Use cases: installing niro-memory as a plugin

**Status:** Implemented on branch feat/plugins, 2026-12-18.
**Covers:** design section 12.6 (installation).

The goal: someone who already installs agent tools as plugins can install niro-memory the same
way, in as many agents as possible, without a download when a session starts, and without the
project having to keep several builds in step.

## What every route runs

One file, `dist/cli.js`, built by `scripts/build.mjs` from `src/` with the libraries bundled in
(9 packages end up inside it; 1.8 MB). The npm package, the wizard's copy in
`~/.niro-memory/app` and every plugin start that same file with `node`. `dist/` is committed,
because the plugins install from the git repository. It changes only in a release. CI fails a
commit whose `dist/` differs from the last release's, a release that does not raise the version,
and a release whose `dist/` does not match a fresh build (`scripts/check-release.mjs`).

## UC-P1. A Claude Code user installs the plugin

`/plugin install niro-memory --marketplace Niro-Intelligence/niro-memory`.

- Claude Code copies `dist/` only: four files, 1.8 MB. It runs no `npm install`, because `dist/`
  has no package.json. (With the repository root as the plugin folder it installed 97 packages,
  70 MB, development tools included. Measured with Claude Code 2.1.352 in a scratch home.)
- `claude mcp list` shows `plugin:niro-memory:niro-memory` as connected.
- Both hooks are registered (`claude plugin details`; the manifest does not name the hooks file,
  which Claude Code loads by itself): UserPromptSubmit, and PreToolUse on
  Edit, Write and MultiEdit, with the same matcher and the 5 second timeout the wizard writes.
  test/cli/plugin.test.ts keeps the two definitions the same.
- Run as Claude Code runs them, the hooks printed the expected note (prompt hook, 317 ms) and gave
  the same 636 characters as the current build before an edit to a file with notes.

## UC-P2. A new release reaches plugin users

`npm version <new>` sets package.json, copies the version into the Gemini and Cursor manifests,
and rebuilds `dist/` (whose plugin manifest carries the version). After the commit is pushed,
`claude plugin update niro-memory@niro-memory` moves the user to it; tested from 0.0.1 to 0.0.2
in a scratch home. Automatic updates are off for third-party marketplaces in Claude Code.

## UC-P3. Someone has both the wizard's setup and the plugin

- Running the wizard with the plugin on: Claude Code is left alone ("left alone: the niro-memory
  plugin is installed"), the other clients are registered as usual.
- Wizard hooks written before the plugin: they exit without output wherever the plugin is
  active, that is installed for the user or for that project (`projectPath`), and switched on by
  the deciding setting (`.claude/settings.local.json`, then `.claude/settings.json`, then the user
  settings). Without this both hooks run at the same moment, and the reviewer reproduced the note
  printing twice in 2 of 3 runs. In a project that switches the plugin off, the wizard's hooks
  keep working.
- The wizard's MCP entry stays until the user removes it (`claude mcp remove niro-memory
  --scope user`); the README says so. With the plugin installed for one project only, that
  project sees the tools twice until one is removed.

## UC-P4. Gemini CLI and Cursor users

`gemini-extension.json` and `.cursor-plugin/plugin.json` start `dist/cli.js` from the
extension or plugin folder. Tools only. Neither client is installed on the machine this was
built on, so these two manifests are checked against their documentation and by
test/cli/plugin.test.ts, not by a real install; the README says they are untested.

## UC-P5. Codex and other clients

The wizard, unchanged. A Codex plugin waits for openai/codex issue 19582 (the plugin folder is
not expanded in MCP settings).

## Must not change

- A wizard user without the plugin sees exactly what they saw before: same hooks, same output
  (all 282 earlier tests still pass).
- `npx @niroai/memory install` still works on Node 18 (CI package job), now downloading one
  package instead of 92.
- Between releases, plugin users keep the last release's `dist/`: an ordinary merge to main
  leaves `dist/` as it was (test `releaseRule_distChangesOnlyTogetherWithANewVersion`).
- Drift marking still needs the git hook; plugin users add it with
  `npx @niroai/memory install-hooks`, because a plugin does not write into repositories.
