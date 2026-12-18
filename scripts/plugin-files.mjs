// The Claude Code plugin's two files, which scripts/build.mjs writes into dist/. Kept apart from
// the build so the tests can compare them with src/ on every commit, while the copy in dist/
// changes only at a release (scripts/check-release.mjs).

/** dist/.claude-plugin/plugin.json, from package.json. */
export function pluginManifest(pkg) {
  return {
    name: 'niro-memory',
    version: pkg.version,
    description: pkg.description,
    author: { name: 'Niro', url: 'https://github.com/Niro-Intelligence' },
    homepage: 'https://github.com/Niro-Intelligence/niro-memory',
    repository: 'https://github.com/Niro-Intelligence/niro-memory',
    license: pkg.license,
    keywords: pkg.keywords,
    mcpServers: { 'niro-memory': { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/cli.js'] } },
    // No "hooks" key: Claude Code loads hooks/hooks.json from the plugin folder by itself, and some
    // versions refuse a manifest that names that same file again.
  };
}

/**
 * dist/hooks/hooks.json. The hooks are the two the wizard writes into settings.json
 * (src/cli/claudeHooks.ts, installClaudeHooks); test/cli/plugin.test.ts keeps them the same.
 * --plugin tells the CLI the hook came from here, so a hook the wizard wrote earlier stays quiet.
 */
export function pluginHooks() {
  const hook = (verb) => ({ type: 'command', command: `node "\${CLAUDE_PLUGIN_ROOT}/cli.js" hook ${verb} --plugin`, timeout: 5 });
  return {
    hooks: {
      UserPromptSubmit: [{ hooks: [hook('prompt')] }],
      PreToolUse: [{ matcher: 'Edit|Write|MultiEdit', hooks: [hook('edit')] }],
    },
  };
}
