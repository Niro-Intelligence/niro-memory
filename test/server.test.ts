/**
 * Tests for: the MCP surface
 * Type: Integration (a real MCP client over a real stdio process)
 * Covers:
 *   - handshake, server identity, tool discovery
 *   - a record written through the protocol
 *   - a rejection arriving as a structured error rather than a thrown exception
 *   - an update applied through the protocol
 * Known gaps:
 *   - only exercises this SDK's client. Cross-client conformance against Cursor, Cline and
 *     the rest is a separate suite that does not exist yet (design 12.8)
 * Added: 2026-08-15
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { tempRepo, type TempRepo } from './helpers/tempRepo.ts';
import { listReads } from '../src/reads.ts';
import { MisstepStore } from '../src/misstep/store.ts';
import { captureQuery, listLabelled, setEvalEnabled } from '../src/retrieval/evalSet.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'src', 'cli.ts');
const FILE = 'src/main/java/com/example/ParseCoordinator.java';

let repo: TempRepo;
let client: Client;
let head: string;

/** callTool returns a union that includes a legacy shape, so narrow rather than assume. */
function text(result: unknown): string {
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  const first = content[0] as { text?: string } | undefined;
  return first?.text ?? '';
}

function isError(result: unknown): boolean {
  return (result as { isError?: boolean }).isError === true;
}

before(async () => {
  repo = tempRepo('tiny-java');
  head = repo.commit('add parse coordinator');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--experimental-strip-types', '--no-warnings', CLI],
    // The SDK hands the child a fixed safe list of variables and drops the rest, so the
    // isolation variable must be passed by hand or the server reads the real home directory.
    env: { ...getDefaultEnvironment(), NIRO_MEMORY_HOME: process.env['NIRO_MEMORY_HOME'] ?? '' },
    cwd: repo.dir,
  });
  client = new Client({ name: 'niro-memory-test', version: '0.0.1' });
  await client.connect(transport);
});

after(async () => {
  await client.close();
  repo.cleanup();
});

test('mcp: an agent client can connect and discover every tool', async () => {
  // The whole product promise is that any MCP client can use this. If the handshake or tool
  // discovery breaks, nothing else about the design matters.
  //
  // The expected list changed three times as tools were added: `recall` in M2, then
  // `record_misstep`, then `note_used` on 2026-09-08 (the agent saying a note changed what it
  // did). Each change is a real change to the surface an agent sees, so the list is asserted
  // exactly rather than loosened to a subset.
  // The version the server reports is package.json's, so it moves with every release (a fixed
  // '0.0.1' here would turn every release commit red).
  const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')) as { version: string };
  assert.deepEqual(client.getServerVersion(), { name: 'com.niro.memory', version: pkg.version });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'history',
    'note_used',
    'recall',
    'record_decision',
    'record_misstep',
    'update_decision',
    'why',
  ]);
});

test('mcp: recall returns what was recorded earlier in the same session', async () => {
  // The loop that makes the whole thing worth having. One call writes the reasoning down,
  // a later call in a different context gets it back without anybody having to remember it
  // exists. Before M2 the store could only be written to.
  const body =
    'The retry is not a bug. The gateway drops the first call after a cold start, so ' +
    'removing it loses real payments during a deploy.';
  await client.callTool({
    name: 'record_decision',
    arguments: {
      type: 'landmine',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)', kind: 'method' }],
      evidence: [{ kind: 'commit', ref: head }],
      body,
    },
  });

  const result = await client.callTool({
    name: 'recall',
    arguments: { file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)' },
  });
  assert.equal(isError(result), false, text(result));
  assert.match(text(result), /\[landmine\]/);
  assert.match(text(result), /gateway drops the first call/);
});

test('mcp: recall on code with no records says so plainly', async () => {
  // An agent reading an empty answer as "there are no constraints here" is exactly the
  // failure this tool exists to prevent, so the absence is stated rather than implied.
  const result = await client.callTool({ name: 'recall', arguments: { file: 'src/NothingKnown.java' } });
  assert.equal(isError(result), false);
  assert.match(text(result), /Nothing has been recorded/);
  assert.match(text(result), /not the same as there being nothing to know/);
});

test('mcp: the tool description tells the model what is worth recording', async () => {
  // Tool descriptions are the only channel every client puts in front of the model. If the
  // bar for what to record is not stated here, it is not stated anywhere the agent will read.
  const { tools } = await client.listTools();
  const record = tools.find((t) => t.name === 'record_decision');
  assert.match(record?.description ?? '', /rejected/i);
  assert.match(record?.description ?? '', /stated/i);
  assert.deepEqual((record?.inputSchema as { required?: string[] }).required?.sort(), [
    'anchors', 'body', 'provenance', 'type',
  ]);
});

test('mcp: a decision recorded through the protocol lands on disk', async () => {
  // The end-to-end path an agent actually takes: the user says something in conversation,
  // the agent quotes it verbatim and records it, and it becomes the most trusted kind of
  // record in the store without the user being asked to do anything.
  const result = await client.callTool({
    name: 'record_decision',
    arguments: {
      type: 'constraint',
      provenance: 'stated',
      quote: 'Do not just widen the timestamp window, it re-parses everything on a big repo.',
      anchors: [{ repo: 'fx', file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)', kind: 'method' }],
      body: 'The parse stage must stay under twenty milliseconds per file. Widening the window re-parses the whole repository on a large checkout.',
    },
  });
  assert.equal(isError(result), false, text(result));
  assert.match(text(result), /shared tier/);
  assert.match(text(result), /provenance stated/);
});

test('mcp: a thin record comes back as a structured error, not a crash', async () => {
  // An agent tries to record "cleaned this up". The call must return an explanation the
  // model can act on. A thrown exception would look like a broken server and the agent
  // would stop calling the tool at all.
  const result = await client.callTool({
    name: 'record_decision',
    arguments: {
      type: 'decision',
      provenance: 'inferred',
      anchors: [{ repo: 'fx', file: FILE }],
      body: 'Cleaned this up.',
    },
  });
  assert.equal(isError(result), true);
  assert.match(text(result), /Nothing was written/);
  assert.match(text(result), /body/);
});

test('mcp: an anchor can be repaired through the protocol', async () => {
  // Months later, a different session finds the record drifted and fixes it in one call.
  // This is the loop that keeps records alive as code moves, so it has to work over the wire
  // and not only in-process.
  const written = await client.callTool({
    name: 'record_decision',
    arguments: {
      type: 'landmine',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)', kind: 'method' }],
      evidence: [{ kind: 'commit', ref: head }],
      body: 'The second pass is not redundant. A checkout of an older commit restores the original timestamp so the gate misses the file.',
    },
  });
  const id = /Recorded (\w{26})/.exec(text(written))?.[1];
  assert.ok(id, text(written));

  const repaired = await client.callTool({
    name: 'update_decision',
    arguments: {
      id,
      action: 'repair-anchor',
      file: FILE,
      from_symbol: 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)',
      to_symbol: 'com.example.ParseCoordinator.parseImpactedFiles(BuildContext, java.util.Set)',
    },
  });
  assert.equal(isError(repaired), false, text(repaired));
  assert.match(text(repaired), /parseImpactedFiles\(BuildContext,Set\)/);
  assert.match(text(repaired), /Provenance and tier unchanged/);
});

test('mcp: an incomplete update is refused with a message, not a stack trace', async () => {
  // Missing arguments must never leak internals to the caller. A structured refusal keeps
  // the agent able to correct itself.
  const result = await client.callTool({
    name: 'update_decision',
    arguments: { id: '01JQ4F8ZK3RXQ2M7VYB1TNCEDA', action: 'repair-anchor' },
  });
  assert.equal(isError(result), true);
  assert.match(text(result), /needs both file and to_symbol/);
});

test('mcp: recall by topic finds a record from what is being discussed, with no file at all (UC-37)', async () => {
  // An agent with no hooks is discussing a deploy that drops early calls. It passes the
  // topic in a sentence. The landmine written earlier about the gateway dropping the first
  // call after a cold start must come back, labelled, with its id for follow-up, even though
  // no file or symbol was named.
  const result = await client.callTool({
    name: 'recall',
    arguments: { topic: 'during a deploy the gateway drops the first call after a cold start, so should we remove the retry' },
  });
  assert.equal(isError(result), false, text(result));
  assert.match(text(result), /Related by topic/);
  assert.match(text(result), /\[landmine\] The retry is not a bug/);
});

test('mcp: a one-line hint is pulled in full by its id, for a record and for a misstep', async () => {
  // The prompt hook shows one line per note with an id. The agent decides a line looks
  // relevant and asks for that one note. A record comes back with its anchors, evidence and
  // whole body; a misstep with all five of its sections; an unknown id is an error, not a
  // silent empty answer.
  // The topic hint for this note was already shown once in this session by the test above,
  // and once per session is the rule, so the id is taken from recall by file, which lists
  // ids the same way.
  const listed = await client.callTool({ name: 'recall', arguments: { file: FILE } });
  const after = text(listed).slice(text(listed).indexOf('The retry is not a bug'));
  const id = /id (01[0-9A-Z]{24})/.exec(after)?.[1];
  assert.ok(id, text(listed));
  const full = await client.callTool({ name: 'recall', arguments: { id } });
  assert.equal(isError(full), false, text(full));
  assert.match(text(full), /^\[landmine\] 01[0-9A-Z]{24}  \(derived, shared, active/);
  assert.match(text(full), /anchors:\n    src\/main\/java\/com\/example\/ParseCoordinator\.java :: com\.example\.ParseCoordinator\.parseChangedFiles\(BuildContext\)/);
  assert.match(text(full), /removing it loses real payments during a deploy/);
  const misstep = await client.callTool({
    name: 'record_misstep',
    arguments: {
      category: 'asserted-without-checking',
      context: 'In the tiny-java fixture, explaining why ParseCoordinator parses some files twice, for a reader who was not there.',
      claim: 'The second pass over unchanged files is dead code and can be removed safely.',
      basis: 'Read the loop once and saw nothing that could make the first pass miss a file.',
      reality: 'Checking out an older commit restores the old timestamp, so the first pass misses reverted files. The test ParseCoordinatorTest proves it.',
      surfaced_by: 'test-run',
      cost: 'minutes',
      would_have_caught_it: 'Running the existing test named after the bug before proposing the deletion.',
      evidence: ['ParseCoordinatorTest#revertedFileWithOlderMtime_isStillReparsed fails with the pass removed, 1 of 1'],
    },
  });
  const misstepId = /Recorded misstep (01[0-9A-Z]{24})/.exec(text(misstep))?.[1];
  assert.ok(misstepId, text(misstep));
  const fullMisstep = await client.callTool({ name: 'recall', arguments: { id: misstepId } });
  assert.equal(isError(fullMisstep), false, text(fullMisstep));
  assert.match(text(fullMisstep), /^\[misstep\] 01[0-9A-Z]{24}  \(asserted-without-checking, caught by test-run/);
  assert.match(text(fullMisstep), /What would have caught it earlier:\n  Running the existing test/);
  const missing = await client.callTool({ name: 'recall', arguments: { id: '01ZZZZZZZZZZZZZZZZZZZZZZZZ' } });
  assert.equal(isError(missing), true);
  assert.match(text(missing), /No note with id/);
});

test('mcp: the agent says a note changed what it did, and the developer gets a receipt naming it', async () => {
  // The prompt hook showed the landmine about the gateway dropping the first call. The agent
  // was about to remove the retry, read the note, and kept it. It says so with note_used. The
  // result carries a receipt naming the note and the change, the use is logged with the id
  // only (never the clause), and an unknown id is refused and logs nothing.
  const listed = await client.callTool({ name: 'recall', arguments: { file: FILE } });
  const after = text(listed).slice(text(listed).indexOf('The retry is not a bug'));
  const id = /id (01[0-9A-Z]{24})/.exec(after)?.[1];
  assert.ok(id, text(listed));
  const before = listReads().length;
  const used = await client.callTool({ name: 'note_used', arguments: { id, how: 'kept the retry after reading why it exists' } });
  assert.equal(isError(used), false, text(used));
  assert.match(text(used), /\[NIRO-MEMORY\] Used landmine on ParseCoordinator\.parseChangedFiles: kept the retry after reading why it exists$/);
  const reads = listReads();
  assert.equal(reads.length, before + 1);
  const last = reads[reads.length - 1];
  assert.equal(last?.tool, 'used');
  assert.deepEqual(last?.shown, [id]);
  assert.ok(!JSON.stringify(last).includes('kept the retry'), 'the clause must not be logged');
  const missing = await client.callTool({ name: 'note_used', arguments: { id: '01ZZZZZZZZZZZZZZZZZZZZZZZZ', how: 'nothing' } });
  assert.equal(isError(missing), true);
  assert.match(text(missing), /Nothing was logged/);
  assert.equal(listReads().length, before + 1);
  const vague = await client.callTool({ name: 'note_used', arguments: { id, how: '' } });
  assert.equal(isError(vague), true);
});

test('mcp: a use can say what kind of help it was, and the kind is logged with the id', async () => {
  // The agent read the landmine, kept the retry instead of removing it, and labels the use
  // "avoided-mistake". Part 2 counts uses by kind, so the label must reach the read log next to
  // the id; a kind outside the list is refused by the schema rather than logged.
  const listed = await client.callTool({ name: 'recall', arguments: { file: FILE } });
  const after = text(listed).slice(text(listed).indexOf('The retry is not a bug'));
  const id = /id (01[0-9A-Z]{24})/.exec(after)?.[1];
  assert.ok(id, text(listed));
  const used = await client.callTool({ name: 'note_used', arguments: { id, how: 'kept the retry', kind: 'avoided-mistake' } });
  assert.equal(isError(used), false, text(used));
  const last = listReads().at(-1);
  assert.equal(last?.tool, 'used');
  assert.equal(last?.kind, 'avoided-mistake');
  const before = listReads().length;
  const bad = await client.callTool({ name: 'note_used', arguments: { id, how: 'kept the retry', kind: 'helpful' } });
  assert.equal(isError(bad), true);
  assert.equal(listReads().length, before);
});

test('mcp: a misstep carries its pattern, whether the graph was asked, and the commit of the repo it names', async () => {
  // An agent in the session repository (folder "repo") retracts a claim and names that
  // repository. The server fills in the commit checked out there; the agent's pattern and graph
  // answer are stored as given. A second entry naming a service that is not on this machine
  // gets no commit, because any commit found would belong to the wrong repository.
  const base = {
    category: 'partial-read',
    context: 'In the tiny-java fixture, deciding whether ParseCoordinator.parseChangedFiles is called from anywhere besides the build runner.',
    claim: 'parseChangedFiles has exactly one caller, the build runner, so its signature can change freely.',
    basis: 'A text search for the method name in the main source folder found one call.',
    reality: 'A test helper calls it through a method reference that the text search did not match.',
    surfaced_by: 'test-run',
    cost: 'minutes',
    would_have_caught_it: 'Asking the code graph for every caller of parseChangedFiles, method references included.',
    evidence: ['2 callers, the second in src/test/java/com/example/ParseHelper.java'],
    pattern: 'partial-view-as-complete',
    graph_consulted: 'no',
  };
  const here = await client.callTool({ name: 'record_misstep', arguments: { ...base, repo: 'repo' } });
  const hereId = /Recorded misstep (01[0-9A-Z]{24})/.exec(text(here))?.[1];
  assert.ok(hereId, text(here));
  const stored = await new MisstepStore().read(hereId);
  assert.equal(stored?.pattern, 'partial-view-as-complete');
  assert.equal(stored?.graph_consulted, 'no');
  assert.equal(stored?.commit, head);
  const elsewhere = await client.callTool({ name: 'record_misstep', arguments: { ...base, repo: 'some-service-not-here' } });
  const elsewhereId = /Recorded misstep (01[0-9A-Z]{24})/.exec(text(elsewhere))?.[1];
  assert.ok(elsewhereId, text(elsewhere));
  assert.equal((await new MisstepStore().read(elsewhereId))?.commit, undefined);
  const bad = await client.callTool({ name: 'record_misstep', arguments: { ...base, pattern: 'misread-the-code' } });
  assert.equal(isError(bad), true);
});

test('mcp: with capture on, a use is paired with the question the hook searched, and becomes a labelled pair (UC-43)', async () => {
  // The prompt hook kept the question a minute ago in this folder. The agent now says the
  // landmine changed what it did. The pair lands in the labelled file with the question, the
  // note id, and the fact that the hook had shown it. Off, nothing is written.
  const listed = await client.callTool({ name: 'recall', arguments: { file: FILE } });
  const after = text(listed).slice(text(listed).indexOf('The retry is not a bug'));
  const id = /id (01[0-9A-Z]{24})/.exec(after)?.[1];
  assert.ok(id, text(listed));
  const before = listLabelled().length;
  await client.callTool({ name: 'note_used', arguments: { id, how: 'kept the retry, capture off' } });
  assert.equal(listLabelled().length, before, 'labelled while capture was off');
  setEvalEnabled(true);
  captureQuery({ at: new Date().toISOString(), session: 'srv', cwd: repo.dir, query: 'the gateway drops the first call after a cold start, remove the retry?', shown: [id] });
  const used = await client.callTool({ name: 'note_used', arguments: { id, how: 'kept the retry after reading why it exists' } });
  assert.equal(isError(used), false, text(used));
  const pairs = listLabelled();
  assert.equal(pairs.length, before + 1);
  const pair = pairs[pairs.length - 1];
  assert.equal(pair?.used, id);
  assert.match(pair?.query ?? '', /cold start/);
  assert.deepEqual(pair?.shown_then, [id]);
  assert.equal(pair?.source, 'use');
  setEvalEnabled(false);
});

test('mcp: recall by topic says plainly when nothing stands out, and still needs some input', async () => {
  // A topic the store knows nothing about must produce an explicit "nothing stands out",
  // never the least-bad match; and a call with no file, symbol or topic is still refused.
  const nothing = await client.callTool({ name: 'recall', arguments: { topic: 'add dark mode to the settings page of the mobile app' } });
  assert.equal(isError(nothing), false, text(nothing));
  assert.match(text(nothing), /Nothing recorded stands out/);
  const empty = await client.callTool({ name: 'recall', arguments: {} });
  assert.equal(isError(empty), true);
  assert.match(text(empty), /needs a file, a symbol, a topic, an id/);
});
