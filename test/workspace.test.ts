/**
 * Tests for: working from a folder that contains repositories
 * Type: Regression (a real MCP client over a real stdio process)
 * Covers:
 *   - a record made from the parent folder lands in the repository it is about
 *   - the parent folder never gets a store of its own
 *   - recall from the parent finds it
 *   - the record is anchored and verified against the right repository
 *
 * This locks the failure found in real use: working in a parent folder, a decision about
 * one service was written into a completely unrelated repository, with no commit stamp and
 * invisible to anyone working in the service it described.
 * Added: 2026-08-25
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'src', 'cli.ts');

// Same isolation as test/helpers/tempRepo.ts, which this file does not import.
if (process.env['NIRO_MEMORY_HOME'] === undefined) {
  process.env['NIRO_MEMORY_HOME'] = mkdtempSync(join(tmpdir(), 'niro-memory-home-'));
}

let workspaceDir: string;
let serviceRoot: string;
let otherRoot: string;
let client: Client;

function text(result: unknown): string {
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  return (content[0] as { text?: string } | undefined)?.text ?? '';
}

function makeRepo(parent: string, name: string, file: string, contents: string): string {
  const root = join(parent, name);
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), contents, 'utf8');
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, stdio: ['ignore', 'ignore', 'ignore'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');
  return root;
}

before(async () => {
  // A parent folder that is NOT a repository, holding two that are. Exactly the shape of a
  // developer's projects folder.
  workspaceDir = mkdtempSync(join(tmpdir(), 'niro-memory-ws-'));
  serviceRoot = makeRepo(
    workspaceDir,
    'ai-orchestrator',
    'src/main/java/Neo4jService.java',
    'class Neo4jService {\n    void resolveHttpCall() {}\n}\n',
  );
  otherRoot = makeRepo(workspaceDir, 'niro-cli', 'src/release.ts', 'export function release() {}\n');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--experimental-strip-types', '--no-warnings', CLI],
    // The SDK hands the child a fixed safe list of variables and drops the rest, so the
    // isolation variable must be passed by hand or the server reads the real home directory.
    env: { ...getDefaultEnvironment(), NIRO_MEMORY_HOME: process.env['NIRO_MEMORY_HOME'] ?? '' },
    cwd: workspaceDir,
  });
  client = new Client({ name: 'workspace-test', version: '0.0.1' });
  await client.connect(transport);
});

after(async () => {
  await client.close();
  rmSync(workspaceDir, { recursive: true, force: true });
});

test('workspace: a decision made from the parent is filed with the service it is about', async () => {
  const result = await client.callTool({
    name: 'record_decision',
    arguments: {
      type: 'landmine',
      provenance: 'stated',
      quote: 'A cached failure means the model could not ground the base, do not call it again.',
      anchors: [
        {
          repo: 'ai-orchestrator',
          file: 'src/main/java/Neo4jService.java',
          symbol: 'Neo4jService.resolveHttpCall()',
          kind: 'method',
        },
      ],
      body:
        'A cached failure is deliberate. Re-calling the model on every build multiplied the ' +
        'cost with no new information, because the result cannot change without the source changing.',
    },
  });
  assert.notEqual((result as { isError?: boolean }).isError, true, text(result));

  const serviceStore = join(serviceRoot, 'niro-memory', 'shared');
  assert.ok(existsSync(serviceStore), 'the service should have a store');
  assert.equal(readdirSync(serviceStore).filter((f) => f.endsWith('.md')).length, 1);
});

test('workspace: the parent folder never gets a store of its own', async () => {
  // This is the symptom. In real use the parent happened to be another project's source
  // folder, so one service's notes were written into an unrelated repository.
  assert.ok(!existsSync(join(workspaceDir, 'niro-memory')), 'no store should exist beside the working directory');
});

test('workspace: the unrelated repository is left alone', async () => {
  assert.ok(!existsSync(join(otherRoot, 'niro-memory')));
});

test('workspace: a lookup from inside a sibling repository finds it', async () => {
  // The failure found in real use. The user's client runs with the working directory set to
  // one repository while the conversation is about another, so the other one is a sibling.
  // Searching up and down the tree misses it entirely, and `why` answered "nothing is
  // recorded" for a file that had three records.
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--experimental-strip-types', '--no-warnings', CLI],
    // The SDK hands the child a fixed safe list of variables and drops the rest, so the
    // isolation variable must be passed by hand or the server reads the real home directory.
    env: { ...getDefaultEnvironment(), NIRO_MEMORY_HOME: process.env['NIRO_MEMORY_HOME'] ?? '' },
    cwd: otherRoot,
  });
  const sibling = new Client({ name: 'sibling-test', version: '0.0.1' });
  await sibling.connect(transport);
  try {
    const result = await sibling.callTool({
      name: 'why',
      arguments: { file: 'src/main/java/Neo4jService.java' },
    });
    const body = text(result);
    assert.ok(!/NOTHING IS RECORDED/.test(body), body);
    assert.match(body, /WHY IT IS THIS WAY NOW/, body);
  } finally {
    await sibling.close();
  }
});

test('workspace: recall from the parent finds the record and the anchor verified', async () => {
  // Filing it correctly is only half of it. It has to be findable from where the agent is
  // actually standing, and the symbol has to have been checked against the right repository.
  const result = await client.callTool({
    name: 'recall',
    arguments: { file: 'src/main/java/Neo4jService.java' },
  });
  const body = text(result);
  assert.match(body, /\[landmine\]/, body);
  assert.match(body, /Neo4jService\.resolveHttpCall/, body);
  assert.ok(!/no longer in/.test(body), `the anchor should have verified: ${body}`);
});
