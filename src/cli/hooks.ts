/**
 * Installs the git hook that marks drift.
 *
 * Git hooks are the one capture-adjacent mechanism that works in every agent, because they
 * are nothing to do with the agent. See docs/design.md 12.2.
 *
 * The hook goes in the repository's own hooks folder, asked of git (`--git-common-dir`)
 * because in a git worktree `.git` is a file. When `core.hooksPath` points git elsewhere,
 * nothing is written: that folder is often shared by every repository on the machine, or
 * tracked in the repository (`.husky`), where an absolute path into one person's home would
 * be committed. The lines to add are returned instead.
 * When our block is already there but runs a different CLI path (an old npx cache, a moved
 * install), the block is replaced, so a hook never keeps calling a file that is gone.
 */
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

const MARKER = '# niro-memory';
const LAST_LINE = / index >\/dev\/null 2>&1 \|\| true$/;

export type HookResult = 'installed' | 'already-installed' | 'appended' | 'updated' | 'no-git' | 'custom-hooks-path';

/** One argument for /bin/sh, in single quotes, so `$`, backticks and quotes stay literal. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function git(repoRoot: string, args: string[]): string | null {
  try {
    const out = execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out.length > 0 ? out : null;
  } catch {
    return null; // git not on PATH, or the setting is not there
  }
}

function hooksDirectory(repoRoot: string): string {
  const common = git(repoRoot, ['rev-parse', '--git-common-dir']);
  if (common === null) return join(repoRoot, '.git', 'hooks');
  return join(isAbsolute(common) ? common : join(repoRoot, common), 'hooks');
}

export function installPostCommitHook(repoRoot: string, cliPath: string): { result: HookResult; path: string; lines?: string } {
  if (!existsSync(join(repoRoot, '.git'))) return { result: 'no-git', path: join(repoRoot, '.git', 'hooks', 'post-commit') };
  const cli = shellQuote(cliPath);
  const block = [
    MARKER,
    '# Marks records whose anchors no longer resolve. Never repairs, never prompts.',
    `node ${cli} drift >/dev/null 2>&1 || true`,
    `node ${cli} index >/dev/null 2>&1 || true`,
    '',
  ].join('\n');

  const custom = git(repoRoot, ['config', '--get', 'core.hooksPath']);
  if (custom !== null) return { result: 'custom-hooks-path', path: custom, lines: block };

  const hooksDir = hooksDirectory(repoRoot);
  const path = join(hooksDir, 'post-commit');
  mkdirSync(hooksDir, { recursive: true });

  if (existsSync(path)) {
    const current = readFileSync(path, 'utf8');
    if (current.includes(MARKER)) {
      // A hook saved with Windows line endings is compared and rewritten with them.
      const eol = current.includes('\r\n') ? '\r\n' : '\n';
      if (current.replace(/\r\n/g, '\n').includes(block)) return { result: 'already-installed', path };
      // Ours, with another path. Replace exactly our lines, from the marker to our last line.
      const lines = current.split(eol);
      const start = lines.indexOf(MARKER);
      const end = lines.findIndex((line, i) => i > start && LAST_LINE.test(line));
      if (start < 0 || end < 0) return { result: 'already-installed', path };
      const next = [...lines.slice(0, start), ...block.trimEnd().split('\n'), ...lines.slice(end + 1)].join(eol);
      writeFileSync(path, next, 'utf8');
      chmodSync(path, 0o755);
      return { result: 'updated', path };
    }
    // Somebody else's hook is already here. Append rather than replace: silently destroying
    // a colleague's hook would be a far worse bug than not installing.
    writeFileSync(path, `${current.trimEnd()}\n\n${block}`, 'utf8');
    chmodSync(path, 0o755);
    return { result: 'appended', path };
  }

  writeFileSync(path, `#!/bin/sh\n\n${block}`, 'utf8');
  chmodSync(path, 0o755);
  return { result: 'installed', path };
}
