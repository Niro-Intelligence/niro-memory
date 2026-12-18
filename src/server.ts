/**
 * The MCP server.
 *
 * Tool descriptions are load-bearing. They are the one channel every client puts in front
 * of the model, so the rules about what is worth recording live here rather than relying on
 * a rules file the client may or may not read. See docs/design.md 12.2.
 */
import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { FileStore } from './store/fileStore.ts';
import { candidateStores, resolveHome } from './store/home.ts';
import { registerStore } from './store/registry.ts';
import { renderObjectiveHits, searchByObjective } from './retrieval/objective.ts';
import { logRead, type ReadTool } from './reads.ts';
import { recordDecision } from './tools/recordDecision.ts';
import { updateDecision, type UpdateAction } from './tools/updateDecision.ts';
import { recall } from './tools/recall.ts';
import { recordMisstep } from './tools/recordMisstep.ts';
import { why } from './tools/why.ts';
import { history } from './tools/history.ts';
import { getNote } from './tools/getNote.ts';
import { NOTE_USE_KINDS, noteUsed, type NoteUseKind } from './tools/noteUsed.ts';
import { labelUse } from './retrieval/evalSet.ts';
import { MisstepStore, misstepDir } from './misstep/store.ts';
import { commitForMisstep } from './misstep/commit.ts';
import { COSTS, GRAPH_CONSULTED, MISSTEP_CATEGORIES, PATTERNS, SURFACED_BY } from './misstep/types.ts';
import { Session } from './session.ts';
import { ANCHOR_KINDS, KNOWN_RECORD_TYPES, PROVENANCES, SCOPES, STATUSES } from './record/types.ts';

export const SERVER_NAME = 'com.niro.memory';
/**
 * The version is written once, in package.json. The build (scripts/build.mjs) puts it into the
 * bundled file as __NIRO_MEMORY_VERSION__; running from src/ (the tests) reads package.json.
 */
declare const __NIRO_MEMORY_VERSION__: string | undefined;
export const SERVER_VERSION: string =
  typeof __NIRO_MEMORY_VERSION__ === 'string' ? __NIRO_MEMORY_VERSION__ : versionFromPackageJson();

function versionFromPackageJson(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const INSTRUCTIONS = `Decision memory for this codebase.

Record WHY, at the moment you decide it, not at the end of the task. By then the reasoning
is the first thing your context loses.

Worth recording: a guard that looks redundant but is not; a constraint someone stated; an
approach that was tried and abandoned; two files that must change together.

Not worth recording: anything a reader could work out by reading the code. "Refactored for
clarity" makes every future search worse.

When you have to take back something you stated confidently, record that with
record_misstep. It is data collection, not confession, and it is how the checks that would
have caught it get built.

If the user tells you a reason in conversation, record it with provenance "stated" and quote
their words verbatim. That is the most valuable thing this server ever stores, and it costs
them nothing.

When a note you were shown or looked up changed what you did, call note_used with its id and
one clause saying what it changed, before you answer. That is how "does anybody use these"
gets a count, and the receipt it returns tells the developer which note earned its place.

SHOW THE RECEIPT: when a result ends with a line starting "[NIRO-MEMORY]", reproduce that line as
the very last line of your reply to the user, on its own line, wrapped in single backticks.
Reproduce it exactly. Do not reword it, expand it, or add your own commentary about how
useful the memory was. If there is no such line, print nothing.`;

export function createServer(startDir: string = process.cwd()): McpServer {
  const session = new Session();

  /**
   * Every store beneath the working directory, so a lookup with no file to go on still
   * finds records in whichever repository holds them. Working from a folder that CONTAINS
   * repositories is normal, and used to file everything in the wrong place.
   */
  const allContexts = (): Array<{ store: FileStore; repoRoot: string }> =>
    candidateStores(startDir).map((storeRoot) => ({
      store: new FileStore(storeRoot),
      repoRoot: storeRoot.slice(0, storeRoot.lastIndexOf('/')),
    }));

  /**
   * Every tool result carries any outstanding reminder at the top.
   *
   * This is the portable capture path. Most agents have no end-of-task hook, but every
   * client puts tool results in front of the model, so a reminder here reaches all of them.
   */
  const withReminder = (text: string): string => {
    const reminder = session.reminderFor();
    return reminder === null ? text : `! ${reminder}\n\n${text}`;
  };

  /** Every read is logged: ids and counts only. See docs/design.md 12.9. */
  const noteRead = (tool: ReadTool, stores: number, matched: number, shown: string[], queryChars?: number, kind?: NoteUseKind): void => {
    logRead({
      at: new Date().toISOString(),
      tool,
      trigger: 'tool',
      cwd: startDir,
      stores,
      matched,
      shown,
      ...(queryChars === undefined ? {} : { query_chars: queryChars }),
      ...(kind === undefined ? {} : { kind }),
      session: String(process.pid),
    });
  };

  // Every tool invocation advances the session clock (see session.beginCall below). A file
  // noticed during this call cannot produce a reminder within the same call, which would be
  // nagging before the agent had any chance to act.

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    'record_decision',
    {
      title: 'Record a decision',
      description:
        'Record why something in the code is the way it is, at the moment you decide it. ' +
        'Use for a guard that looks redundant but is not, a constraint that must hold, an ' +
        'approach that was tried and rejected, or files that must change together. Do not ' +
        'use for anything readable off the code. If the user stated the reason, set ' +
        'provenance to "stated" and quote them verbatim. If the result ends with a line ' +
        'starting "[NIRO-MEMORY]", reproduce it verbatim as the last line of your reply, in backticks.',
      inputSchema: {
        type: z
          .string()
          .describe(`One of: ${KNOWN_RECORD_TYPES.join(', ')}. "landmine" for something that looks removable but is not.`),
        body: z
          .string()
          .describe('Why, in plain prose. Include what was rejected and why. At least 20 words.'),
        provenance: z
          .enum(PROVENANCES)
          .describe(
            '"stated" when the user said it (quote required), "derived" when you concluded it from a commit or test, "inferred" when you read it off the code.',
          ),
        quote: z.string().optional().describe('Required for "stated": the user\'s own words, verbatim.'),
        anchors: z
          .array(
            z.object({
              repo: z.string(),
              file: z.string().describe('Path relative to the repository root. Always required.'),
              symbol: z
                .string()
                .optional()
                .describe('Canonical name with parameter list, e.g. com.foo.Order.retry(String).'),
              kind: z.enum(ANCHOR_KINDS).optional(),
              excerpt: z.string().optional().describe('A short verbatim quote from the anchored region.'),
            }),
          )
          .min(1)
          .describe('Where this applies. One decision may point at several places.'),
        evidence: z
          .array(z.object({ kind: z.string(), ref: z.string() }))
          .optional()
          .describe('commit, test, incident, pr, adr, doc. Verified on write; unverifiable evidence cannot promote a record.'),
        scope: z.enum(SCOPES).optional(),
        flows: z.array(z.object({ flow: z.string(), role: z.string() })).optional(),
      },
    },
    async (args) => {
      session.beginCall();

      // The record belongs to the repository that owns the code it points at, not to
      // wherever this server happened to be started. Paths are rewritten to suit that home.
      const home = resolveHome(startDir, args.anchors.map((a) => a.file));
      const store = new FileStore(home.storeRoot);

      const result = await recordDecision(
        store,
        {
          type: args.type,
          body: args.body,
          provenance: args.provenance,
          ...(args.quote === undefined ? {} : { quote: args.quote }),
          anchors: args.anchors.map((a, index) => ({
            repo: a.repo,
            file: home.paths[index]?.relative ?? a.file,
            ...(a.symbol === undefined ? {} : { symbol: a.symbol }),
            ...(a.kind === undefined ? {} : { kind: a.kind }),
            ...(a.excerpt === undefined ? {} : { excerpt: a.excerpt }),
          })),
          ...(args.evidence === undefined
            ? {}
            : { evidence: args.evidence.map((e) => ({ kind: e.kind as never, ref: e.ref })) }),
          ...(args.scope === undefined ? {} : { scope: args.scope }),
          ...(args.flows === undefined ? {} : { flows: args.flows }),
        },
        { repoRoot: home.repoRoot },
      );
      if (result.ok) {
        session.noteRecord(home.repoRoot, home.paths.map((p) => p.relative));
        // Findable from any folder on this machine from now on. See store/registry.ts.
        registerStore(home.storeRoot);
      }
      return { content: [{ type: 'text' as const, text: withReminder(result.text) }], isError: !result.ok };
    },
  );

  server.registerTool(
    'recall',
    {
      title: 'Recall what is known',
      description:
        'What has already been decided about this code, or about a topic. Call it BEFORE ' +
        'editing a file, and when a design question or a plan comes up in conversation: pass ' +
        'the topic in a sentence and it searches every record and misstep by what they are ' +
        'about, not only by file. Pass an id to get one note in full: the one-line hints the ' +
        'prompt hook shows carry ids for exactly this. It returns landmines and constraints first, because those ' +
        'are the ones that cost something if you do not know them. An empty answer means ' +
        'nothing was recorded, which is not the same as there being nothing to know. ' +
        'If the result ends with a line starting "[NIRO-MEMORY]", reproduce it verbatim as the ' +
        'last line of your reply, in backticks.',
      inputSchema: {
        file: z.string().optional().describe('Path relative to the repository root.'),
        symbol: z
          .string()
          .optional()
          .describe('Canonical name, e.g. com.foo.Order.retry(String). A changed signature still matches.'),
        topic: z
          .string()
          .optional()
          .describe('What is being discussed or attempted, in a sentence or two. Searches by meaning of the words, across every store and the missteps.'),
        id: z.string().optional().describe('The id from a one-line hint. Returns that one note, record or misstep, in full.'),
        limit: z.number().int().positive().max(50).optional(),
      },
    },
    async (args) => {
      session.beginCall();
      if (args.id !== undefined) {
        const note = await getNote(allContexts(), new MisstepStore(), args.id);
        noteRead('recall', candidateStores(startDir).length, note.matched ?? 0, note.shown ?? []);
        return { content: [{ type: 'text' as const, text: withReminder(note.text) }], isError: !note.ok };
      }
      if (args.file === undefined && args.symbol === undefined && args.topic === undefined) {
        return { content: [{ type: 'text' as const, text: withReminder('recall needs a file, a symbol, a topic, an id, or a combination.') }], isError: true };
      }
      const parts: string[] = [];
      const shownIds: string[] = [];
      let matched = 0;
      let stores = 0;
      let ok = true;

      if (args.file !== undefined || args.symbol !== undefined) {
        // With a file to go on, look only in the repository that owns it. Without one, look
        // everywhere beneath the working directory and in every registered store.
        const routed = contextsFor(args.file);
        const result = await recall(
          routed.contexts,
          {
            ...(routed.file === undefined ? {} : { file: routed.file }),
            ...(args.symbol === undefined ? {} : { symbol: args.symbol }),
            ...(args.limit === undefined ? {} : { limit: args.limit }),
          },
          { session },
        );
        ok = result.ok;
        parts.push(result.text);
        shownIds.push(...(result.shown ?? []));
        matched += result.matched ?? 0;
        stores = routed.contexts.length;
      }

      if (args.topic !== undefined && args.topic.trim().length > 0) {
        const storeRoots = candidateStores(startDir);
        const objective = searchByObjective({
          query: args.topic,
          storeRoots,
          misstepDir: misstepDir(),
          exclude: (id) => shownIds.includes(id) || session.alreadyShown(id),
          ...(args.limit === undefined ? {} : { limit: args.limit }),
        });
        stores = Math.max(stores, objective.storesSearched);
        matched += objective.candidates;
        if (objective.hits.length > 0) {
          parts.push(`Related by topic (${objective.hits.length} that stand out, of ${objective.candidates} with any overlap; pull one in full with recall(id)):\n\n${renderObjectiveHits(objective.hits)}`);
          const ids = objective.hits.map((h) => h.doc.id);
          shownIds.push(...ids);
          session.markShown(ids);
        } else if (parts.length === 0) {
          parts.push(`Nothing recorded stands out for that topic (${objective.candidates} document(s) share a word or two, none clearly about it). That is not the same as there being nothing to know.`);
        }
      }

      noteRead(args.topic !== undefined && args.file === undefined && args.symbol === undefined ? 'topic' : 'recall', stores, matched, shownIds, args.topic?.length);
      return { content: [{ type: 'text' as const, text: withReminder(parts.join('\n\n')) }], isError: !ok };
    },
  );

  /** `why` and `history` route the same way `recall` does: by the file when there is one. */
  const contextsFor = (file: string | undefined): { contexts: Array<{ store: FileStore; repoRoot: string }>; file: string | undefined } => {
    if (file === undefined) return { contexts: allContexts(), file };
    const home = resolveHome(startDir, [file]);
    // If the file could not be located on disk there is nothing to route on, so search
    // everywhere rather than guessing one store and reporting nothing found. Records are
    // matched by their own anchor paths, so a wider search cannot give a wrong answer.
    if (home.paths[0]?.repoRoot == null) return { contexts: allContexts(), file };
    return {
      contexts: [{ store: new FileStore(home.storeRoot), repoRoot: home.repoRoot }],
      file: home.paths[0]?.relative ?? file,
    };
  };

  server.registerTool(
    'why',
    {
      title: 'Why is this code like this',
      description:
        'Answer why a piece of code is the way it is. Returns what is recorded as true now, ' +
        'what it replaced, the git history around the same files, and an explicit list of ' +
        'what is NOT recorded. Write your answer from what comes back and cite it. If it ' +
        'says nothing is recorded, say that plainly: do not construct a plausible reason ' +
        'from reading the code, because a confident invented rationale is worse than an ' +
        'honest "nobody wrote this down".',
      inputSchema: {
        file: z.string().optional().describe('Path relative to the repository root.'),
        symbol: z.string().optional().describe('Canonical name. A changed signature still matches.'),
        question: z.string().optional().describe('The question as it was asked, for context.'),
        limit: z.number().int().positive().max(50).optional().describe('How many records to return in full. Defaults to 5.'),
      },
    },
    async (args) => {
      session.beginCall();
      const routed = contextsFor(args.file);
      const result = await why(routed.contexts, {
        ...(routed.file === undefined ? {} : { file: routed.file }),
        ...(args.symbol === undefined ? {} : { symbol: args.symbol }),
        ...(args.question === undefined ? {} : { question: args.question }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
      });
      noteRead('why', routed.contexts.length, result.matched ?? 0, result.shown ?? [], args.question?.length);
      return { content: [{ type: 'text' as const, text: withReminder(result.text) }], isError: !result.ok };
    },
  );

  server.registerTool(
    'history',
    {
      title: 'How the thinking changed',
      description:
        'The full history of decisions about a piece of code, superseded ones included. ' +
        'Use when somebody asks how things got this way, or before reversing a decision, ' +
        'since a record that was replaced often explains why the obvious approach was ' +
        'abandoned the first time.',
      inputSchema: {
        file: z.string().optional(),
        symbol: z.string().optional(),
      },
    },
    async (args) => {
      session.beginCall();
      const routed = contextsFor(args.file);
      const result = await history(routed.contexts, {
        ...(routed.file === undefined ? {} : { file: routed.file }),
        ...(args.symbol === undefined ? {} : { symbol: args.symbol }),
      });
      noteRead('history', routed.contexts.length, result.matched ?? 0, result.shown ?? []);
      return { content: [{ type: 'text' as const, text: withReminder(result.text) }], isError: !result.ok };
    },
  );

  server.registerTool(
    'record_misstep',
    {
      title: 'Record a misstep',
      description:
        'Record a moment where you stated something confidently and then had to take it ' +
        'back because something else surfaced. Call it at the moment you correct yourself, ' +
        'including when the user corrects you. This is data collection, not confession: the ' +
        'entries are used to work out which checks and tools would catch these earlier, so ' +
        'a specific entry is worth far more than a diplomatic one. Do not use it for ' +
        'ordinary uncertainty you flagged at the time, only for things asserted as true. ' +
        'These are stored outside the repository and are never committed to it.',
      inputSchema: {
        category: z
          .string()
          .describe(`The shape of the mistake. Known shapes: ${MISSTEP_CATEGORIES.join(', ')}. A new one is allowed.`),
        context: z
          .string()
          .describe(
            'What was being built, for somebody who was not there. Name the project, the file and the goal. An entry that says "the detector" or "the design" is unreadable a day later.',
          ),
        claim: z.string().describe('What you asserted, in your own words, as close to verbatim as you can.'),
        basis: z.string().describe('What made it look true at the time. Without this the entry teaches nothing.'),
        reality: z.string().describe('What turned out to be the case, and how that was established.'),
        surfaced_by: z.enum(SURFACED_BY).describe('What actually corrected it.'),
        cost: z.enum(COSTS).describe('Roughly how much work was built on the claim before it was caught.'),
        would_have_caught_it: z
          .string()
          .describe(
            'The check, question or tool that would have surfaced this before you asserted it. Be concrete. "Nothing" is almost never true.',
          ),
        evidence: z
          .array(z.string())
          .min(1)
          .describe(
            'Concrete things anyone can go and check: real counts, actual output, file paths, commit ids. At least one must contain a number, a path or a commit id.',
          ),
        repo: z.string().optional(),
        files: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        pattern: z
          .enum(PATTERNS)
          .optional()
          .describe(
            'How the wrong claim got through, if one of these fits: an explanation stated as fact, a partial view taken as complete, an old source taken as current, one example taken as a rule, a wrong measurement, a check that could not fail, a fix that missed related code, a relayed claim that lost its uncertainty, a correction that overshot, a recorded lesson not reapplied, a side effect missed. Leave out if none fits.',
          ),
        graph_consulted: z
          .enum(GRAPH_CONSULTED)
          .optional()
          .describe(
            'Did you ask a code graph tool before making the claim? "unavailable" when no code graph was connected.',
          ),
      },
    },
    async (args) => {
      session.beginCall();
      const result = await recordMisstep(new MisstepStore(), {
        category: args.category,
        context: args.context,
        claim: args.claim,
        basis: args.basis,
        reality: args.reality,
        surfaced_by: args.surfaced_by,
        cost: args.cost,
        would_have_caught_it: args.would_have_caught_it,
        evidence: args.evidence,
        ...(args.repo === undefined ? {} : { repo: args.repo }),
        ...(args.files === undefined ? {} : { files: args.files }),
        ...(args.tags === undefined ? {} : { tags: args.tags }),
        ...(args.pattern === undefined ? {} : { pattern: args.pattern }),
        ...(args.graph_consulted === undefined ? {} : { graph_consulted: args.graph_consulted }),
      }, { commit: () => commitForMisstep(startDir, args.repo) });
      return { content: [{ type: 'text' as const, text: withReminder(result.text) }], isError: !result.ok };
    },
  );

  server.registerTool(
    'note_used',
    {
      title: 'A note changed what you did',
      description:
        'Say that a note you were shown or looked up changed what you did: kept code you would ' +
        'have removed, dropped an approach that was already tried, answered a question. Pass ' +
        'the id and one clause saying what changed. Nothing is written into the note; the use ' +
        'is counted, and the result ends with a line starting "[NIRO-MEMORY]" that you ' +
        'reproduce verbatim as the last line of your reply, in backticks, so the developer sees ' +
        'which note earned its place. Do not call it for a note you read and set aside.',
      inputSchema: {
        id: z.string().describe('The id of the note, from a hint line or a recall result.'),
        how: z.string().describe('One clause: what the note changed about what you did.'),
        kind: z
          .enum(NOTE_USE_KINDS)
          .optional()
          .describe(
            'What kind of help it was: "avoided-mistake" when it stopped you repeating a wrong claim or a risky action, "reused-code" when it pointed you to existing code, "confirmed-decision" when it told you something was already decided.',
          ),
      },
    },
    async (args) => {
      session.beginCall();
      const result = await noteUsed(allContexts(), new MisstepStore(), { id: args.id, how: args.how });
      if (result.ok) {
        noteRead('used', candidateStores(startDir).length, 1, result.shown ?? [], undefined, args.kind);
        // A free label for the eval set, when capture is switched on.
        labelUse(startDir, args.id.trim());
      }
      return { content: [{ type: 'text' as const, text: withReminder(result.text) }], isError: !result.ok };
    },
  );

  server.registerTool(
    'update_decision',
    {
      title: 'Update a decision',
      description:
        'Change an existing record. Use "repair-anchor" when a record points at a symbol ' +
        'that has been renamed and you can see the new name in the file. Use "supersede" ' +
        'when the reason has stopped being true. Nothing is ever edited in place or deleted. ' +
        'If the result ends with a line starting "[NIRO-MEMORY]", reproduce it verbatim as the ' +
        'last line of your reply, in backticks.',
      inputSchema: {
        id: z.string().describe('The record id.'),
        action: z.enum(['repair-anchor', 'set-status', 'corroborate', 'supersede']),
        file: z.string().optional().describe('repair-anchor: the file holding the anchor.'),
        from_symbol: z.string().optional().describe('repair-anchor: the old name, if known.'),
        to_symbol: z.string().optional().describe('repair-anchor: the name as it is now.'),
        status: z.enum(STATUSES).optional(),
        superseded_by: z.string().optional().describe('supersede: the id of the record that replaces this one.'),
        note: z.string().optional(),
      },
    },
    async (args) => {
      session.beginCall();
      let update: UpdateAction;
      switch (args.action) {
        case 'repair-anchor':
          if (args.file === undefined || args.to_symbol === undefined) {
            return {
              content: [{ type: 'text' as const, text: withReminder('repair-anchor needs both file and to_symbol.') }],
              isError: true,
            };
          }
          update = {
            action: 'repair-anchor',
            file: args.file,
            to_symbol: args.to_symbol,
            ...(args.from_symbol === undefined ? {} : { from_symbol: args.from_symbol }),
            ...(args.note === undefined ? {} : { note: args.note }),
          };
          break;
        case 'set-status':
          if (args.status === undefined) {
            return { content: [{ type: 'text' as const, text: 'set-status needs status.' }], isError: true };
          }
          update = { action: 'set-status', status: args.status, ...(args.note === undefined ? {} : { note: args.note }) };
          break;
        case 'supersede':
          if (args.superseded_by === undefined) {
            return {
              content: [{ type: 'text' as const, text: 'supersede needs superseded_by.' }],
              isError: true,
            };
          }
          update = {
            action: 'supersede',
            superseded_by: args.superseded_by,
            ...(args.note === undefined ? {} : { note: args.note }),
          };
          break;
        case 'corroborate':
          update = { action: 'corroborate', ...(args.note === undefined ? {} : { note: args.note }) };
          break;
      }
      // The record could be in any repository beneath here, so find the one holding it.
      let target: FileStore | null = null;
      for (const context of allContexts()) {
        if (await context.store.has(args.id)) {
          target = context.store;
          break;
        }
      }
      if (target === null) {
        return {
          content: [{ type: 'text' as const, text: withReminder(`No record with id ${args.id} in any repository here. Nothing was changed.`) }],
          isError: true,
        };
      }
      const result = await updateDecision(target, args.id, update);
      return { content: [{ type: 'text' as const, text: withReminder(result.text) }], isError: !result.ok };
    },
  );

  return server;
}

export async function startServer(startDir: string = process.cwd()): Promise<void> {
  const server = createServer(startDir);
  await server.connect(new StdioServerTransport());
}
