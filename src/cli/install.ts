/**
 * `niro-memory install`: register this server with one or more AI clients, and add the
 * Claude Code hooks when Claude Code is one of them.
 *
 * The client is chosen in a list (src/cli/choose.ts), or named with --client. Which client
 * gets what:
 *   - every client: the MCP tools, registered in that client's own config
 *   - Claude Code only: the two hooks that show notes without being asked, because it is the
 *     only client with an adapter (design 12.7); the summary says so for the others
 *   - inside a git repository, whatever was chosen: the post-commit hook for drift marking,
 *     which is the same for every client (the caller does that part)
 */
import { CLIENTS, CLIENTS_WITH_HINTS, findClient, genericSnippet, register, serverCommand, type Environment, type Result } from './clients.ts';
import { installClaudeHooks } from './claudeHooks.ts';

/** The list's last row: an MCP client that is not on the list. */
export const OTHER = 'other';

export interface ClientList {
  ids: string[];
  unknown: string[];
}

/** `cursor,codex` or `cursor codex`, in the order given, without repeats. */
export function parseClientList(text: string): ClientList {
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const raw of text.split(/[\s,]+/)) {
    const id = raw.trim().toLowerCase();
    if (id.length === 0 || ids.includes(id) || unknown.includes(id)) continue;
    if (id === OTHER || findClient(id) !== undefined) ids.push(id);
    else unknown.push(id);
  }
  return { ids, unknown };
}

export function clientListText(): string {
  const width = Math.max(...CLIENTS.map((c) => c.id.length));
  return CLIENTS.map((c) => `  ${c.id.padEnd(width)}  ${c.name}`).join('\n');
}

export interface InstallInput {
  ids: string[];
  cliPath: string;
  claudeSettingsPath: string;
  env: Environment;
  write: (text: string) => void;
  /** The niro-memory Claude Code plugin is installed for the user and on (claudePlugin().userWide). */
  claudePlugin?: boolean;
}

/** Registers each chosen client and prints one line per client. Returns how many succeeded. */
export function installClients(input: InstallInput): { results: Result[]; succeeded: number; hooksInstalled: boolean } {
  const { ids, cliPath, claudeSettingsPath, env, write, claudePlugin = false } = input;
  const server = serverCommand(cliPath);
  const results: Result[] = [];
  let hooksInstalled = false;
  const width = Math.max(...ids.map((id) => (findClient(id)?.name ?? id).length));

  for (const id of ids) {
    if (id === OTHER) {
      write(`\nAny other MCP client: add this to its MCP settings.\n${genericSnippet(server)}\n`);
      continue;
    }
    const client = findClient(id);
    if (client === undefined) continue;
    if (id === 'claude-code' && claudePlugin) {
      // Registering again would give Claude Code a second server and every hook twice.
      write(`  ${client.name.padEnd(width)}  left alone: the niro-memory plugin is installed and brings the tools and hooks\n`);
      continue;
    }
    const result = register(client, server, env);
    results.push(result);
    const name = client.name.padEnd(width);
    const where = result.path !== undefined ? `  (${result.path})` : '';
    if (result.outcome === 'manual') {
      write(`  ${name}  NOT DONE: ${result.message ?? 'unknown reason'}\n`);
    } else {
      const said = { registered: 'registered', updated: 'updated', already: 'already registered' }[result.outcome];
      write(`  ${name}  ${said}${where}\n`);
    }
    // The hooks run this CLI directly, not through the MCP registration, so they go in even
    // when registering had to be left to the user. That is what `install` always did.
    if (id === 'claude-code') {
      try {
        const hooks = installClaudeHooks(claudeSettingsPath, cliPath);
        hooksInstalled = true;
        const hooksSaid = { installed: 'hooks installed', updated: 'hooks added', 'already-installed': 'hooks already installed' }[hooks.result];
        write(`  ${''.padEnd(width)}  ${hooksSaid}  (${hooks.path})\n`);
      } catch (error) {
        write(`  ${''.padEnd(width)}  hooks NOT DONE: could not update ${claudeSettingsPath}: ${(error as Error).message}\n`);
      }
    }
  }

  const done = results.filter((r) => r.outcome !== 'manual');
  const toolsOnly = done.filter((r) => !CLIENTS_WITH_HINTS.has(r.client)).map((r) => findClient(r.client)?.name ?? r.client);
  if (toolsOnly.length > 0) {
    write(
      `\n${toolsOnly.join(', ')}: the tools are there, and the agent uses them when it decides to.` +
        ' Notes shown automatically, without the agent asking, need an adapter, and only Claude Code has one so far.\n',
    );
  }
  if (done.some((r) => r.outcome !== 'already')) write('\nRestart each client you chose so it loads the server.\n');
  return { results, succeeded: done.length, hooksInstalled };
}
