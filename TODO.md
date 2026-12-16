# TODO: parked and contested decisions

Newest first. Date every entry. Never delete one: when it is done or overtaken, mark it and say
what happened. Each entry must stand alone for somebody with none of the conversation.

## 2026-12-16 The install wizard's client list is a copy of niro-cli's

**What it is.** `niro-memory install` registers this server with 14 AI clients (Cursor, Codex,
VS Code and others). The list of clients, where each keeps its config file, and the shape of
each entry were copied from niro-cli's installer (`niro-cli/src/mcp/setup.js`, `CLIENTS`). The
arrow-key list was copied from `niro-cli/src/lib/choose.js` into `src/cli/choose.ts`.

**The example.** If Cursor moves its config from `~/.cursor/mcp.json`, both copies must change.
If only niro-cli is fixed, `niro-memory install` keeps writing to the old place.

**What was decided, and by whom.** Niraj Aswani, 2026-12-16, choosing the copy over a shared
package ("yes for your recommendation"), because niro-memory is TypeScript with almost no
dependencies and niro-cli is JavaScript. Shared record 01M9ZZH5KM7DNY75NBAJ112KYY.

**What it would cost.** A small shared package of client paths and entry shapes, used by both:
about a day, plus publishing it.

**What would change our minds.** The two lists drift apart once, or a third tool needs the same list.

## 2026-10-14 Part 2: the simulation check reminds, it does not block

**What it is.** Part 2 of the "Confident and Wrong" white paper deploys checks against eleven
patterns of agent mistakes (the measurement plan is kept outside this repository). One is the
simulation rule: after writing logic, run it on a few values, with an independent agent checking the result.

**The example.** Asked for a calculator with addition and subtraction, the agent writes the cases
"2 + 3 = 5", "5 − 7 = −2" and "an existing feature still gives its old answer", and a small
separate agent runs them and reports under `SIMULATION:`. Nothing stops the agent from finishing
a turn without doing this.

**What was decided, and by whom.** Niraj Aswani, 2026-10-14: a full extra agent run on every
code-changing turn "may feel heavy", so the lighter version (writer lists cases, a small fast
agent runs them) was chosen, as a reminder. This matches the 2026-09-05 decision that the Niro
impact hook stays advisory (shared record 01M1SDAFVG9KDRCXFQ88Y6Z4VH), after a blocking version
forced tool calls and blocked edits wrongly.

**What it would cost.** A Stop hook that blocks once when the turn changed source and no
`SIMULATION:` report exists: about two hours.

**What would change our minds.** The weekly transcript audit shows most code-changing turns
still have no `SIMULATION:` report after two weeks of the part 2 window.

## 2026-10-14 Part 2: marking or ranking down unused notes waits until after the window

**What it is.** The memory slides ("From Blank Slates to Code Maps") suggest dropping memories
nobody uses, as GitHub Copilot does after 28 days. niro-memory has three stores: missteps, local
notes and shared notes.

**The example.** `~/.niro-memory/reads.jsonl` shows notes shown by the prompt hook many times
and never reported as used through `note_used` (17 uses in total by 2026-10-12).

**What was decided, and by whom.** Niraj Aswani, 2026-10-14: shared notes are code decisions and
are never deleted or expired (shared record 01M4X5TT0TC19T6ZW5TXAN9H8V). For local notes and
missteps, Claude proposed and the user accepted with the part 2 plan: nothing changes in ranking
during the five-week window, so the window measures one set of changes. Even later, the design is
append only, so the most allowed is marking stale or ranking lower, never deleting.

**What it would cost.** A ranking change in the store's recall order using shown-versus-used
counts from the read log: about a day, plus a replay with `niro-memory eval`.

**What would change our minds.** Part 2 shows hints are mostly ignored because stale notes crowd
out useful ones.

## 2026-10-14 Part 2: root-cause compliance is audited weekly, not checked on every turn

**What it is.** Part 2 measures whether stated root causes cite the line doing the work and a
reproduction run. Telling whether a message states a root cause is a question of meaning.

**The example.** "The re-parse never happens because the version check is combined with
forceFullRebuild" is a root-cause claim; "I renamed the variable" is not. A keyword list cannot
tell these apart reliably, which this project's rule against keyword matching for meaning forbids anyway.

**What was decided, and by whom.** Claude proposed, Niraj Aswani approved with the part 2 plan on
2026-10-14: a weekly script reads transcripts and asks a small model, instead of a model call in a
hook on every turn, which would slow every session for the same compliance rate.

**What it would cost.** A Stop hook that calls a small model per turn: about half a day, plus a
few seconds on every turn.

**What would change our minds.** A need to stop an uncited root cause before the user reads it,
not just to count it afterwards.

## 2026-09-09 The labelled set is joined by folder and clock, not by session

**What it is.** With `niro-memory eval --on`, the prompt hook keeps each question it searched
and `note_used` pairs a use with the latest question in the same folder within thirty minutes,
producing the labelled set that `niro-memory eval` replays.

**The example.** Two Claude Code sessions open in `~/projects/github/niro-mvp/ai-orchestrator`
at once. Session A's hook keeps "why are outbound HTTP calls never resolved" at 10:00; session
B's hook keeps "should we raise the doc thread pool" at 10:02; session A calls `note_used` at
10:05. The pair is written with session B's question, because the server only knows the
folder and the time.

**What was decided, and by whom.** Claude, on 2026-09-09: accept the join as is. The MCP
server is started by the client without the client's session id, so there is no shared key;
adding one would need every client to pass it, which the universal path cannot assume.

**What it would cost.** A `session` parameter on `note_used` that the Claude Code hook could
tell the agent about, an hour, and it would still be blank for clients without hooks.

**What would change our minds.** Pairs in `~/.niro-memory/eval/labelled.jsonl` whose question
plainly does not match the used note, in numbers that move the `eval` result.

## 2026-09-08 The clause an agent gives to note_used is shown to the developer and not logged

**What it is.** `note_used` takes a note id and one clause saying what the note changed about
what the agent did. The clause goes into the receipt the developer reads. The read log under
`~/.niro-memory/reads.jsonl` records the use with the id only.

**The example.** The call `note_used(id: 01M0WQPTHD6AMSHZKVWRAPBS2E, how: "kept the second pass
after reading why it exists")` produces the receipt `[NIRO-MEMORY] Used landmine on
Neo4jService.java: kept the second pass after reading why it exists` and the log line
`{"tool":"used","shown":["01M0WQPTHD6AMSHZKVWRAPBS2E"],...}` with no clause in it.

**What was decided, and by whom.** Claude, while building it on 2026-09-08: the log holds ids
and counts only (design 12.9, section 4 "not an analytics product"), and the clause is free
text about the task that could carry a file name or a customer's word. The qualitative signal
is lost from the log as a result.

**What it would cost.** One field on the log entry and a line in the summary, an hour, plus a
redaction pass over the clause like the one on record bodies.

**What would change our minds.** Wanting to read, in bulk, WHAT the notes changed rather than
how often they did, for instance to judge which record types earn their place. If that comes,
log the clause through the existing redaction pass and say so in 12.9.

## 2026-09-08 The spike rule silences a topic that has several near-equal notes

**What it is.** Recall by objective shows a note only when its score stands four standard
deviations above the mean for the query (`SPIKE_Z` in `src/retrieval/objective.ts`). The
statistic looks at the top hit alone.

**The example.** Right after the merge, from ai-orchestrator, the prompt hook was given "why
are some outbound HTTP calls to llm-gateway never resolved in the graph?" and printed nothing.
`niro-memory search ... --all` shows why:

```
score 14.5  z 3.3  misstep 01M0X0HT5WTJA6M08V62FSJ1M4  The problem is that the URL is passed as a PARAMETER...
score 14.0  z 3.2  misstep 01M0X0HH4QBV64P9407GBSZH10  The three commits that touched OutgoingHttpCallDetectionService...
score 13.5  z 3.0  record  01M0WW4TS9427TADR8QVT0E8F0  findUnresolvedHttpCalls ends its Cypher with a bare LIMIT 200...
```

Four notes about that exact work within two points of each other, all above the raw floor of
12.0, none above z 4. The pre-edit hook on `Neo4jService.java` showed the landmine with five
other records, so by place it worked.

**What was decided, and by whom.** Claude, on 2026-09-08: ship the rule as measured and record
the limit rather than tune on one example. The sweep that set z 4 gave 91% precision; the
nearest looser row (z 3 with three rare words) gave 61% of prompts showing something at 82%
precision. Recorded in the store as open-question `01M2154N8CH1GGJ3252KNFQ6EK`.

**What it would cost.** Judging the spike on the summed score of the top three instead of the
top one is a ten-line change in `bm25.ts` plus a rerun of the sweep script, about an hour.

**What would change our minds.** The read log showing hook reads that showed nothing followed
within minutes by tool reads on the same files, which is what a wrongly silenced prompt looks
like from the outside.

## 2026-09-08 The retrieval counter on records stays at zero; reads are counted in the read log

**What it is.** Every record carries `signals.retrieval`, meant to count how often it was
shown (design 6.1, 9.3). Recall by objective now shows records on most prompts, so the counter
could finally be fed.

**The example.** `niro-memory/shared/01M0X7QHM4S0BY6RJB6GWQR9E8.md` was shown by the hook 4
times during the simulation on 2026-09-08. Its frontmatter still says `retrieval: 0`.

**What was decided, and by whom.** Claude, while building recall during discussion: leave the
counter alone and count reads in `~/.niro-memory/reads.jsonl` instead. Bumping a number inside
a committed record file on every read would dirty the working tree on every prompt, produce
commits that change nothing but counters, and make two agents on one branch conflict on the
one thing that should never conflict.

**What it would cost.** A rewrite of the record on read, plus a rule for when to flush. Small
in code, large in noise.

**What would change our minds.** Ranking needing the count per record (design 11.5 says usage
signals feed ranking). The read log holds the same information keyed by id, so it can be
folded in at ranking time without touching the file.

## 2026-09-08 The installer prints the MCP registration command instead of writing the client's config

**What it is.** `niro-memory install` writes the two Claude Code hooks into the user's settings
file. Registering the MCP server itself lives in a different file that the client owns.

**The example.** On the first machine that file is `~/.claude.json`, over six thousand lines,
rewritten by the client on every session, holding per-project state for 44 projects.

**What was decided, and by whom.** Claude: read that file to check whether the server is
registered, never write it, and print `claude mcp add --scope user niro-memory -- node <cli>`
when it is not. UC-39 was amended to match. The client has a supported command for this, and a
rewrite by us that races the client's own rewrite risks the user's whole project state.

**What it would cost.** A guarded JSON merge with a backup, an hour, and a risk nobody needs.

**What would change our minds.** The client documenting its file as safe for third parties to
edit, or users reporting the extra command as the reason they did not finish installing.

## 2026-09-08 Hooks are installed at user level, not per project

**What it is.** The prompt-submit and pre-edit hooks can live in the user's settings, where
they run in every project, or in a project's settings, where they run only there.

**What was decided, and by whom.** Niraj, accepting the recommendation on 2026-09-08 ("go"):
user level. The hook costs about 200ms per prompt everywhere, exits with nothing where there is
no store, and the MCP server on that machine is registered at user level too.

**What would change our minds.** Prompts in unrelated projects slowed or cluttered by notes
from the registered stores, which the read log would show as hook reads with a `cwd` outside
any registered store that still showed something.

## 2026-09-08 Embedding provider for recall by objective, deferred behind the keyword floor

**What it is.** Recall by objective (design 12.9) matches the current conversation against the
text of every record and misstep and puts the closest few in front of the agent on each prompt.
The question was whether that matching needs an embedding model from day one.

**The example.** Keyword retrieval (BM25, no model) was run over the real store on the first
machine: 66 records under `~/projects/github/niro-mvp/*/niro-memory` and 129 missteps under
`~/.niro-memory/missteps`, with four real queries.

```
Q: add co-change coupling detection to the importer
   19.9  record   niro-memory/niro-memory/shared/01M0X7QHM4S0BY6RJB6GWQR9E8.md   <- expected, rank 1
Q: merge the fix to main across four repos and push so the user can deploy
   21.8  misstep  01M1Y4YB42FR7CW5RHQRWKK3R5.md                                  <- expected, rank 1
Q: why are outbound HTTP calls sometimes never resolved
   14.7  misstep  01M0X0HT5WTJA6M08V62FSJ1M4.md   (about the same Neo4jService work; the
                  expected landmine 01M0WQPTHD6AMSHZKVWRAPBS2E was not in the top three)
```

**What was decided, and by whom.** Claude, on the strength of that run, with the user having
asked for embeddings and not yet having seen these numbers: ship keyword retrieval as the
always-on floor, put the embedding provider in "Later" (design 21), and judge it by whether it
moves the numbers above on a store written by somebody else. Recorded as a misstep at the time
(`01M20NAZM6MD2DJDEGKGYY2FCR`) because the earlier answer had asserted a model was needed
without measuring.

**What it would cost.** A second provider interface next to the LLM seam in 13.3, vectors
cached under `~/.niro-memory`, a fake provider for tests, and one measured run with a local
embedding model. Roughly two days. No local embedding model is installed on the first machine
(`which ollama` finds nothing), so the measurement needs one installed first.

**What would change our minds.** A store where the four-query check drops below three of four
with keyword retrieval alone, or a real query that a record answers in different words and
keyword retrieval misses. The read log in 12.9 is the place to find such queries.

**Update, later on 2026-09-08.** The four-query check was withdrawn as flattering. A run over
174 real prompts (the user's own prompt before each entry was written) gave keyword retrieval
48% of targets in the top three from the prompt alone and 58% with the assistant message added;
a small local embedding model (all-MiniLM-L6-v2) scored 35% and 44% on the same shapes, and
merging the two did not raise the target rate. So the deferral stands for a different reason
than before: the cheap model lost, and a stronger one has not been measured. Full tables in
`docs/usecases/recall-during-discussion.md`. What would change our minds now: a stronger
embedding model, local or hosted, beating 58% on the same 174 cases.

**Update, same day, second model.** bge-base-en-v1.5 (mid-size, 768 dimensions) scored 36%
prompt-only and 43% with the assistant message, level with the small model and twelve to
fifteen points behind keyword; merged with keyword it scored 44% and 55%, below keyword alone.
Two models at the same place makes a third unlikely to change the outcome. The bar to reopen
this is unchanged: beat 58% on the same 174 cases, with the query instruction prefix the model
documents, and report the memory it needs.
