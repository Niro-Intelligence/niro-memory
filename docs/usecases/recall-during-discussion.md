# Use cases: recall during discussion

**Status:** Historical design document, begun before implementation, with later measurements of
the shipped code. The current behaviour is described in the README.
**Date:** 2026-09-08
**Covers:** design section 12.9, the 6.4 rule on brainstorms, the 10.4 store registry, the
third row of 13.1, and the read log. Extends `v1-first-release.md`; numbering continues from
UC-27 and FX-8.

This document does three things, in the order the process asks for them.

1. Lists the use cases recall during discussion has to satisfy.
2. Lists the fixtures and scenarios each one is tested against.
3. Sanity checks each use case against the planned design, before code is written.

The requirement it serves was stated by the user on 2026-09-08 and is recorded as
`01M20MXPXHAERQ27KW86T4P94H`: memories must be recalled while a discussion is happening, so
that earlier brainstorms and decisions are in context, not only when somebody is about to edit
a file.

---

## What the transcripts showed

The reason this exists. Counted over every Claude Code session on one machine, 2026-08-12 to
2026-09-07, 1,433 transcript files.

| Tool | Calls | Sessions |
|---|---|---|
| `record_decision` | 52 | 19 |
| `record_misstep` | 148 | 29 |
| `recall` | 8 | 4 |
| `why` | 2 | 1 |
| `history` | 1 | 1 |

Both `why` calls and the `history` call came from the session that built those tools, on the
day they landed. Of the eight `recall` calls, one had no file and no symbol and was rejected,
and seven returned "No records". One of those seven should have been a hit: a record anchored
to the exact file had existed for four days in a repository under a different parent folder.

The server kept no record of any of this. The `retrieval` counter in the schema is never
incremented, and the only evidence was one client's transcripts.

---

## Findings from the sanity check

Eight use cases do not pass against the design as it stood. Each changed the design before
any code.

### F1. A BM25 score has no absolute meaning, so the silence floor cannot be a number

Keyword retrieval scores depend on the corpus: the same query scores differently against 60
records and 6,000. An absolute floor tuned on one store is wrong on the next.

**First fix, withdrawn.** Normalise each score by the query's own weight. Measured, it did not
separate anything: an unrelated prompt such as "write a haiku about autumn leaves" scored a
median 0.44 against 0.50 for real prompts, because a short prompt has little weight to match.

**Fix.** Two tests, both measured on 174 real prompts and 30 unrelated ones (see the appendix).
A hit must stand four standard deviations above the mean score of every document for the
query, with the spread computed as if the store held at least two hundred documents; and its
raw score must reach twice the weight of the rarest possible word in that store, which is
about 12 on a 200-document store and about 5 on a five-record one. The first test raised
precision from 43% to 91%; the second took unrelated prompts from 22 of 30 showing something
to 2 of 30. A first cut of two and a half rarest words silenced a five-record store entirely
and was lowered.

### F2. A hook is a new process every time, so "once per session" has to live on disk

The MCP server keeps its session in memory, which works because one client is one process.
A prompt-submit hook starts fresh on every prompt and would show the same record every turn.

**Fix.** The hook input carries a session id. The set of records already shown is written
under `~/.niro-memory/sessions/<session id>.json`. Files older than seven days are deleted on
the next run, so the directory is bounded.

### F3. The transcript file lags the current turn

The client writes its transcript asynchronously. When the prompt-submit hook fires, the file
may not yet hold the current turn's most recent messages.

**Fix.** The current prompt comes from the hook input, never from the file. Earlier turns
come from the file. If the file is missing, unreadable or empty, the query is the prompt
alone. At worst the query loses the last assistant message.

### F4. Missteps can never be found by place

They have no anchors, 11 of 128 on the first real machine have no file at all, and they live
outside every repository. Recall by file will never return one.

**Fix.** Recall by objective indexes the misstep directory alongside every record store, and
shows a misstep labelled as a misstep.

### F5. A session in one parent folder cannot see a store in another

The store search set is the repository you are in, the ones inside it, and the ones beside
it. On 2026-09-07 a session in a folder outside the monorepo recalled
`McpProtocolHandler.java` and got nothing, while `ai-assistant/niro-memory/shared/`
had held a record anchored to that file since 2026-09-03.

**Fix.** A machine-local registry, `~/.niro-memory/stores.json`, appended on every write and
by every command run inside a repository. Lookups search the union of the old set and the
registry. Paths that no longer exist are dropped when read. Design 10.4 item 4.

### F6. `recall` with no file and no symbol is an error, and it happened

On 2026-09-01 an agent called `recall` with only a limit and got "recall needs a file, a
symbol, or both". It was asking what was known, with nothing to anchor the question to.

**Fix.** `recall` accepts `topic`. With a topic alone it searches by objective. With a topic
and a file it does both, by place first. The error stays only for a call with none of the
three.

### F7. A brainstorm about code that does not exist yet has nothing to anchor to

Every anchor carries a file (design 6.2). A discussion about whether to add embeddings touches
no source file.

**Fix.** Anchor at file scope to the document or module the discussion was about, for example
`docs/design.md`. The validator's rule that a shared record must be backed by evidence, a
rejected alternative or a quote is unchanged; an `open-question` is not asserting a reason and
is accepted with the options listed in its body. Verified against the code: the backing rule
applies only to `decision`, `rejected-alternative`, `constraint` and `landmine`
(`src/record/validate.ts`, the `REASON_ASSERTING` list).

### F8. Putting a model on the read path would add a network call to every prompt

The design allowed a model in exactly two places, both on write paths. Recall by objective is a
read path that runs on every prompt.

**Fix.** Keyword retrieval (BM25) is the floor and runs with nothing configured. Measured on
174 real prompts (see "Evaluation on real prompts" below): with the assistant message and the
prompt as the query it puts the target entry in the top three 58% of the time and an entry
from the same piece of work 78% of the time. Two local embedding models, small and
mid-size, scored below that on every query shape, so neither is the floor. A stronger embedding provider stays an optional
upgrade through the existing seam, judged by whether it moves those numbers. Design 13.1 names
this third place.

---

## Fixtures

All fixtures are synthetic. No real repositories, no customer data. FX-1 to FX-7 are defined
in `v1-first-release.md`.

| Id | Fixture | What it contains | Used by |
|---|---|---|---|
| FX-8 | `discussion-store` | One repository with a store of twelve records and a home directory of six missteps, passed to the misstep store as its directory, which its constructor already accepts. Planted: a `rejected-alternative` about co-change coupling anchored to `src/import/signals.ts` and `src/import/run.ts`; a `landmine` on `src/parse/Coordinator.ts`; a `decision` with a quote; a misstep about comparing against a stale remote branch; five filler records on billing, authentication and logging that share no vocabulary with the planted ones. | UC-27, UC-29, UC-30, UC-33, UC-36, UC-37 |
| FX-9 | `two-parents` | Two repositories under different parent directories. Repository A holds a record anchored to one of its own files. The session runs in repository B. | UC-32 |
| FX-10 | `hook-io` | Canned hook inputs as JSON: a prompt-submit input whose prompt is `yes` with a transcript of three earlier turns about coupling; the same with no transcript file; a pre-edit input for an `Edit` on the landmine file; a session id shared by two inputs. | UC-28, UC-31, UC-34, UC-36, UC-39 |
| FX-11 | `big-store` | A generated store of 10,000 records with random bodies, for the time limit. Generated by a script at test time, never committed. | UC-34 |

---

## A. Retrieval by objective

### UC-27 A record anchored elsewhere comes back during a discussion

**Trigger.** A user message about a topic, in a session that has not opened any related file.

**Scenario.** The message is "add co-change coupling detection to the importer". The store
holds a `rejected-alternative` saying coupling was built, measured and removed, anchored to two
importer files the session has never touched.

**Accepted when**
- The rejected alternative is among the matches shown, as one line carrying its id.
- No filler record is shown.
- At most three items are shown.
- The output ends with a receipt line.
- The read log gains one line with the ids shown.

**Fixture.** FX-8

**Sanity check.** The same query against the real store ranked the real record first by
keyword retrieval alone (design 12.9). Retrieval is candidate finding, which section 17 allows
by keyword; judgement stays with the agent, which keeps 13.1 honest.
**PASS.**

### UC-28 A prompt of "yes" still asks the right question

**Trigger.** The prompt-submit hook fires on a one-word prompt.

**Scenario.** The prompt is `yes`. The transcript holds three earlier turns about coupling in
the importer.

**Accepted when**
- The result equals UC-27.
- With the transcript file absent, nothing is shown and the hook exits 0.
- The current prompt is taken from the hook input, not read from the file.

**Fixture.** FX-10

**Sanity check.** Finding F3. The client documents that the transcript may lag the current
turn, so reading it for earlier turns is safe and reading it for the current one is not.
**PASS**, with the last assistant message as the accepted loss.

### UC-29 A misstep comes back, labelled as one

**Trigger.** A user message about a task somebody once got wrong.

**Scenario.** The message is "merge the fix to main across the repos and push". A misstep
records that an agent reported every branch level with its remote without fetching first.

**Accepted when**
- The misstep is shown, marked `misstep`, with its "what would have caught it" line.
- It is never rendered as a decision or a constraint.
- A record and a misstep on the same topic are both shown, the record first when scores tie.

**Fixture.** FX-8

**Sanity check.** Finding F4. The same query against the real machine ranked the real misstep
first. The misstep store already lists entries; the index reads them like records.
**PASS.**

### UC-30 Silence when nothing is relevant

**Trigger.** A user message on a topic the store knows nothing about.

**Scenario.** The message is "add dark mode to the settings page".

**Accepted when**
- Nothing is printed. No "no records" line, no receipt.
- The hook exits 0.
- The read log gains one line showing zero shown.
- The two thresholds (spike and raw floor) are the ones the appendix measured, and on the
  real store no more than a handful of 30 unrelated prompts show anything.

**Fixture.** FX-8, plus the measurement on the real store.

**Sanity check.** Finding F1. Measured: 3 of 30 unrelated prompts show an item on the real
store with the shipped thresholds.
**PASS.**

### UC-31 Each record is shown once per session

**Trigger.** Two prompts in the same session on the same topic.

**Scenario.** UC-27's message, then "and what did we decide about the importer?" with the same
session id. Then the first message again under a new session id.

**Accepted when**
- The second prompt shows nothing already shown in the first.
- The new session shows the record again.
- Session files older than seven days are removed on the next run.

**Fixture.** FX-10

**Sanity check.** Finding F2. The hook input carries a session id, which is documented. The
set lives on disk and is bounded by age, per the rule that anything allocated is released.
**PASS.**

### UC-32 A store in another parent folder is found

**Trigger.** A lookup from a repository that is neither above, below nor beside the store.

**Scenario.** FX-9. A record in repository A. The session runs in repository B under a
different parent. A `recall` by A's file path, and a message about A's topic.

**Accepted when**
- Both lookups find the record.
- A registry entry whose path no longer exists is dropped without an error.
- Stores beneath and beside the working directory are still found with an empty registry.

**Fixture.** FX-9

**Sanity check.** Finding F5, with the real miss of 2026-09-07 as the reference case. The
registry only fills as stores are written or visited, so a store nobody has touched since the
change is invisible until then. Accepted and stated.
**PASS.**

### UC-33 Works with no model, and a model can only improve it

**Trigger.** No embedding provider configured. Then a provider that fails.

**Scenario.** UC-27, UC-29 and UC-30 run with nothing configured. Then with a fake provider
that throws, and one that never answers.

**Accepted when**
- All three pass identically with nothing configured.
- With a failing or hanging provider, the results equal the no-provider results and the hook
  still finishes inside its time limit.
- With a fake provider that returns vectors, a record whose body shares no words with the
  query but whose vector is close is shown.

**Fixture.** FX-8

**Sanity check.** Finding F8. Keyword rank and vector rank are merged so that either half can
be absent. Design 13.2 lists this among the features that degrade rather than break.
**PASS.**

### UC-34 Never in the way

**Trigger.** The hook runs against a very large store, or something goes wrong.

**Scenario.** FX-11 with 10,000 records. Then an index file that is corrupt. Then a registry
entry pointing at a directory with no read permission.

**Accepted when**
- The hook returns inside its own limit on the large store, measured and written into the
  change message alongside node's startup time.
- On a corrupt index it rebuilds silently or prints nothing; it never prints an error into
  the conversation.
- On any thrown error it exits 0 with no output.
- The hook entry written by the installer carries an explicit timeout.

**Fixture.** FX-11, FX-10

**Sanity check.** Design 11.4 already sets this rule for riding along. Measured on the shipped
code: search over the real 201-document store 125ms cold and 13ms warm; the hook end to end,
node startup included, 293ms cold and 208ms warm; a generated store of 2,008 records 436ms
cold and 31ms warm in the test suite. The internal limit is two seconds and the timeout the
installer writes is five.
**PASS.**

---

## B. Capture

### UC-35 A brainstorm is recorded by its outcome

**Trigger.** A discussion weighs options and stops, with or without a change.

**Scenario.** Three retrieval approaches are discussed. One is ruled out. No decision is
taken between the other two.

**Accepted when**
- A `rejected-alternative` with the reason is accepted, anchored to `docs/design.md` at file
  scope.
- An `open-question` listing the two remaining options is accepted at shared tier.
- A record saying only "we discussed retrieval options" is rejected as thin.
- Recall by objective in a later session on "which retrieval approach" returns both.

**Fixture.** FX-8, FX-1

**Sanity check.** Finding F7. The document anchor satisfies 6.2. The validator's backing rule
names four types and `open-question` is not one of them, so a shared `open-question` with no
evidence is accepted today.
**PASS.**

---

## C. Retrieval by place

### UC-36 The landmine arrives before the edit, through the hook

**Trigger.** The pre-edit hook fires on an `Edit` or `Write`.

**Scenario.** The edit targets the file holding the landmine. Then a file with no records.

**Accepted when**
- The landmine is added to the model's context before the edit is applied, and the edit is
  not blocked.
- The file with no records adds nothing.
- The output equals what `recall` by file returns for the same file.

**Fixture.** FX-8, FX-10

**Sanity check.** The client documents that a pre-edit hook may add context without blocking.
The existing `recall` code is reused unchanged, so parity with the tool is by construction.
**PASS.**

### UC-40 A hint is one line, and the full note is one call away

**Trigger.** The prompt hook or `recall` by topic has something to show.

**Scenario.** Three notes stand out: two records and a misstep. The agent finds the second
line relevant and wants the whole note.

**Accepted when**
- Each note is exactly one line: kind, first sentence cut at 110 characters, file name and
  short symbol for a record or category for a misstep, and the id. No body text.
- `recall` with that id returns the record in full: anchors, quote, evidence, revisions and
  the whole body; or the misstep with all five sections.
- An unknown id is an error saying so, never an empty success.
- A misstep, which has no file, is reachable this way and no other.

**Fixture.** FX-8, FX-1

**Sanity check.** Measured on the real store on 2026-09-08: the one-line hint averages 174
characters (about 44 tokens, maximum 193) against 365 for the two-line form it replaced, and a
full note averages about 270 words. Asked for by the user: "a very short summary, a hint about
each relevant memory, and let the agent pull the full memory if it finds it relevant". The
first release of the hook told the agent to pull by id while no tool accepted one; found by
checking that sentence against the tool schema.
**PASS.**

### UC-41 The agent says a note changed what it did, and the developer sees which

**Trigger.** A note the agent was shown or looked up changed what it did.

**Scenario.** The prompt hook showed the landmine about the gateway dropping the first call.
The agent was about to remove the retry, read the note, and kept it.

**Accepted when**
- `note_used` with the id and one clause returns a receipt naming the note and the change,
  which the agent reproduces as the last line of its reply.
- The use is logged with the id only. The clause never reaches the log.
- An unknown id is refused and logs nothing; an empty clause is refused.
- `reads` reports how many uses were reported, on how many distinct notes, and how many of
  those the prompt hook had shown within the previous thirty minutes.
- Nothing is written into the note.

**Fixture.** FX-1 through the MCP server, and the read log summary on canned entries.

**Sanity check.** Asked for by the user on 2026-09-08: "when a niro memory is used and it
contributes to the task, is it possible to emit it as part of the [NIRO-MEMORY] usage
message?" The server cannot know a note contributed, only that it was shown, so the agent
says so through a call rather than by typing the line: a call is counted and can only name a
note that exists. The count is a lower bound, stated as such in design 12.9.
**PASS.**

### UC-42 The read log says when the matching is missing what matters

**Trigger.** `niro-memory reads`, after some days of use.

**Scenario.** An agent used a note the prompt hook never offered in that folder. Elsewhere,
the hook stayed silent and the agent found notes by file a few minutes later.

**Accepted when**
- The summary reports uses of notes the hook had not shown in that folder in the previous
  day, as a count out of all uses, with the threshold that means trouble.
- It reports silent hook runs followed within ten minutes by a read that found notes in the
  same folder, as a count out of all silent runs, with its threshold.
- Both come from the log as it is; nothing new is captured.

**Fixture.** Canned log entries.

**Sanity check.** Asked for by the user on 2026-09-09: "how would I know if we need to change
anything in the keyword matching approach?" Both signals were computed by hand on the real
log first: 5 of 64 silent runs followed by a read that found notes, 0 uses yet.
**PASS.**

### UC-43 A labelled set grows on its own, and one command replays it

**Trigger.** `niro-memory eval --on`, then ordinary use, then `niro-memory eval`.

**Scenario.** Capture is on. The prompt hook searches a question and keeps it. Minutes later
the agent says a note changed what it did. A week later somebody changes the matching rule.

**Accepted when**
- With capture off, nothing about any prompt is written under the home directory.
- With capture on, each hook run keeps the question and what was shown, keyed by session.
- `note_used` pairs the latest question in the same folder within thirty minutes with the
  note, records whether the hook had shown it, and appends the pair. No question, no pair.
- `eval` reports, over all pairs: right note ranked first, in the top three, in the top ten
  with no silence rule, and shown by the rule as shipped; and lists the misses.
- Unlabelled questions are deleted after seven days; the labelled file keeps the newest
  five thousand pairs.

**Fixture.** FX-8 for the replay, canned captures for the pairing, FX-1 through the server.

**Sanity check.** The join is the folder and the clock, because the server does not know the
client's session id; two sessions in one folder at once can pair a use with the wrong
question. Accepted and stated in the module comment. The earlier one-off evaluation over
174 transcript cases becomes the seed of this set on the first machine, so the command has a
baseline on day one.
**PASS.**

### UC-37 The universal path

**Trigger.** An agent with no hooks asks what is known.

**Scenario.** `recall` is called with `topic` only. Then with `topic` and `file`. Then with
none of the three.

**Accepted when**
- Topic alone searches by objective and returns the same items the hook would.
- Topic plus file returns the by-place matches first, then the by-objective ones, with no
  duplicates.
- None of the three is still rejected with the existing message.
- The tool description tells the agent to pass a topic when a design question or a plan comes
  up.

**Fixture.** FX-8

**Sanity check.** Finding F6, with the real rejected call of 2026-09-01 as the reference.
**PASS.**

---

## D. Measuring it

### UC-38 Every read is logged locally

**Trigger.** Any `recall`, `why` or `history`, by hook or by tool.

**Scenario.** UC-27, UC-30 and UC-36 run in sequence.

**Accepted when**
- Three lines are appended to `~/.niro-memory/reads.jsonl`, each with time, tool, trigger,
  stores searched, records matched and ids shown.
- Two hooks appending at the same moment do not corrupt each other's lines.
- The file is rotated when it passes a fixed size and one previous file is kept.
- `niro-memory reads` prints calls per tool, per trigger, and the share that showed anything.
- No prompt text, record body or file content is logged, only ids and counts.

**Fixture.** FX-8, FX-10

**Sanity check.** Single-line appends below the pipe buffer size are atomic on the platforms
supported. Rotation bounds the file, per the rule that anything allocated is released. Design
section 4 says signals measure the tool, not people; ids and counts satisfy that.
**PASS.**

---

## E. Setup

### UC-39 The installer writes the hooks, and running it twice changes nothing

**Trigger.** `niro-memory install --agent claude-code`.

**Scenario.** A settings file that already holds somebody else's hooks. Then the same command
again.

**Accepted when**
- A prompt-submit hook and a pre-edit hook are added, each with an explicit timeout.
- Existing hooks are untouched.
- The second run reports nothing to do and the file is byte-identical.
- When the MCP server is not registered, the exact client command to register it is printed.
  The client's own configuration file is not written: it is that client's state file, the
  client rewrites it constantly, and it has a supported command for this. Amended from the
  first draft, which had the installer write it.

**Fixture.** FX-10

**Sanity check.** Design 12.6 and UC-18 already require idempotence, and the git hook installer
appends rather than replaces for the same reason.
**PASS.**

---

## Simulation before switching on

A change should be run on real shapes, not only fixtures. The real store on the first machine
is the dataset: 66 records across eight repositories and 129 missteps at the time of writing.

| Measurement | Before | Accepted when |
|---|---|---|
| Stores found from a session in a folder outside the monorepo | 0 | every registered store |
| Target in the top three over the 174 real cases, assistant message + prompt, keyword | 101 of 174 | not below that after any change to indexing or the floor |
| Same-work entry in the top three, same run | 136 of 174 | not below that |
| Four irrelevant queries showing anything | not measured | 0 of 4 |
| Hook wall time on the real store, and on FX-11 | not measured | inside the chosen limit |
| Lines in `reads.jsonl` after a day's use | 0, the file does not exist | one per read, and the summary command agrees with a hand count |

**Result, 2026-09-08, shipped code against the real stores (201 documents: 67 records across
8 stores and 134 missteps), scratch home directory, nothing real written. The sweep above was
run on 197 documents, which is why its unrelated-prompt figure (2 of 30) and this one (3 of
30) differ; the shipped thresholds are the sweep's:**

| Measurement | Result |
|---|---|
| `recall` of `McpProtocolHandler.java` from a folder outside niro-mvp, empty registry | "No records" (the 2026-09-07 miss, reproduced) |
| The same, with the registry | 1 record |
| 174 real prompts, assistant message + prompt, with the shipped thresholds | something shown on 99 (57%); 134 items, 0.77 per prompt; 104 of 134 items (78%) from the same piece of work; exact target shown on 63 (36%); same work shown on 82 (47%) |
| 30 unrelated prompts | 3 show an item ("add dark mode to the settings page", "why is my docker build so slow", "the login page flashes white before the dark theme loads") |
| Search on the real store | 125ms cold, 13ms warm |
| Hook end to end on a real transcript | 293ms cold, 208ms warm, nothing on the same session's next prompt |
| Test suite | 215 tests, 215 pass, up from 186 |

The "same piece of work" label counts only the exact target and entries written in the same
session, so it understates precision: an entry from a different session about the same code
counts as a miss here.

Numbers go in the change message. Adjectives do not.

---

## Evaluation on real prompts

Added later on 2026-09-08, after the four hand-written queries above were shown to flatter
keyword retrieval. This run uses queries nobody wrote with the answer in front of them.

**Method.** For every record and misstep that a Claude Code session on the first machine wrote
(174 entries matched to files on disk, out of 216 write calls in 1,433 transcripts), the query is
taken from that session: the user prompt immediately before the write, optionally with the
assistant message it was replying to, or with the previous prompt. The corpus is the whole
store on that machine, 197 documents. Keyword retrieval is BM25 with camel-case splitting and a
light suffix strip. The embedding model is all-MiniLM-L6-v2 run locally through transformers.js,
384 dimensions, 26ms per document on this CPU. "Both" merges the two rankings by reciprocal
rank fusion. "Same work" counts a hit when any entry written in the same session is in the top
three, which is closer to what a reader experiences. Chance of a top-three hit is 1.5%.

| Query shape | Method | Target rank 1 | Target top 3 | Same work top 3 | Target top 10 |
|---|---|---|---|---|---|
| prompt only | keyword | 53 (30%) | 84 (48%) | 119 (68%) | 104 (59%) |
| prompt only | embedding | 39 (22%) | 61 (35%) | 100 (57%) | 83 (47%) |
| prompt only | both | 52 (29%) | 79 (45%) | 125 (71%) | 101 (58%) |
| previous prompt + prompt | keyword | 49 (28%) | 79 (45%) | 119 (68%) | 115 (66%) |
| previous prompt + prompt | embedding | 42 (24%) | 64 (36%) | 113 (64%) | 91 (52%) |
| previous prompt + prompt | both | 54 (31%) | 86 (49%) | 127 (72%) | 109 (62%) |
| assistant message + prompt | keyword | 85 (48%) | 101 (58%) | 136 (78%) | 122 (70%) |
| assistant message + prompt | embedding | 49 (28%) | 77 (44%) | 118 (67%) | 103 (59%) |
| assistant message + prompt | both | 75 (43%) | 101 (58%) | 143 (82%) | 119 (68%) |

**By prompt type**, assistant message + prompt, target in the top three:

| Prompt type | Cases | Keyword | Embedding | Both |
|---|---|---|---|---|
| discussion | 19 | 11 | 7 | 11 |
| question | 36 | 18 | 15 | 18 |
| short | 23 | 14 | 7 | 11 |
| statement | 92 | 58 | 48 | 61 |
| task | 4 | 0 | 0 | 0 |

**What the numbers say.**

- The query shape matters more than the method. Adding the assistant message the user was
  replying to lifts keyword retrieval from 84 to 101 targets in the top three,
  because prompts like "done, can you check?" carry no topic and the assistant message does.
- The small local embedding model is worse than keyword retrieval on every shape, and merging
  the two does not lift the target hit rate. It lifts the same-work rate by a few points.
- A stronger embedding model, local or hosted, was not tested. This run rules out the small
  local model as a floor; it says nothing about the larger ones.
- Four task prompts is too few to read anything from that row.

**A second, stronger model.** bge-base-en-v1.5 (768 dimensions, 92ms per document on this
CPU, with its documented query instruction prefix) was run through the same pipeline on the
same 174 cases and 197 documents. It landed where the small model did.

| Query shape | Method | Target rank 1 | Target top 3 | Same work top 3 | Target top 10 |
|---|---|---|---|---|---|
| prompt only | bge-base | 38 (21%) | 64 (36%) | 99 (56%) | 81 (46%) |
| prompt only | keyword + bge-base | 47 (27%) | 77 (44%) | 122 (70%) | 95 (54%) |
| assistant message + prompt | bge-base | 51 (29%) | 76 (43%) | 110 (63%) | 95 (54%) |
| assistant message + prompt | keyword + bge-base | 70 (40%) | 96 (55%) | 132 (75%) | 113 (64%) |

Two models of different sizes, 36% and 35% on the prompt alone, 43% and 44% with the assistant
message, against keyword retrieval at 48% and 58%. Merging keyword with bge-base scored below
keyword alone. The suspected reason, not established: the store is dense with project names,
file paths and symbol names (`McpProtocolHandler`, `CALLS_HTTP`, `niro-cli`), which is where
exact matching is strongest and where a general-purpose embedding blurs. Of the fifteen
keyword failures in the thirty cases below, bge-base rescued three and lost two that keyword
had. A hosted or larger model was not run; the machine
was in the memory stop band when this was measured, and with two models twelve to fifteen
points behind, a third was judged unlikely to change the decision.

### Precision, and the silence rule

Whether the right entry is among three shown is only half the question. The other half is
whether the three are worth reading, because three lines of noise on every prompt is how a
tool gets switched off. Measured on the same 174 prompts with the assistant message, plus 30
prompts about things the store knows nothing about. "Useful" is the target, an entry from the
same session, or an entry sharing an anchor file with the target.

| Rule | Prompts showing | Items per prompt | Precision | Target shown | Unrelated prompts showing |
|---|---|---|---|---|---|
| none: always show the top three | 100% | 3.00 | 43% | 58% | 30 of 30 |
| normalised score floor 0.30 | 90% | 2.36 | 49% | 53% | 23 of 30 |
| spike z >= 4 alone | 58% | 0.73 | 91% | 42% | 22 of 30 |
| raw score >= 12 alone | 98% | 2.87 | 44% | 58% | 2 of 30 |
| spike z >= 4 and raw score >= 12 (shipped) | 58% | 0.73 | 91% | 42% | 2 of 30 |
| spike z >= 3.5 and raw score >= 12 | 72% | 1.02 | 81% | 48% | 2 of 30 |
| spike z >= 5 and raw score >= 12 | 40% | 0.46 | 98% | 33% | 2 of 30 |

The spike is what buys precision: a conversation about one thing makes one document stand far
above the rest, and a vague one makes a flat line. The raw floor is what removes the unrelated
prompts, which spike too (a short prompt matching two common words in one document is a
spike, a tiny one). The normalised floor, the first idea, does neither. The shipped rule trades
a third of the target hits for a doubling of precision; the row below it is the alternative if
that proves too quiet in use, and the read log is where that will show.

### Thirty cases

Thirty cases were read by hand: fifteen where keyword retrieval on the prompt alone found the
target in the top three, and fifteen where it did not, spread over prompt types and chosen by a
fixed random seed. The prompts themselves are not reproduced here, because they come from
private working sessions. What the misses had in common is below.

**Where it fails, and why.** Reading the fifteen failures:

- Prompts with no topic words at all ("done, can you check?", "okay, so what is your
  recommendation?", "please clear"). Nothing can match these from the prompt; the assistant
  message is the only source of topic, and when it is also generic the case is lost.
- Pasted continuation summaries ("This session is being continued from a previous
  conversation"): thousands of words on several topics. Every method dilutes; taking the tail
  of the prompt helps a little.
- Different words for the same thing: "explain the problem" against an entry about a graph build
  that stalled. This is the case embeddings are meant for, and the small model did not deliver it.
- Several entries from one session about one piece of work: the target ranks fourth behind its
  siblings. The reader still sees the right context, which is why the same-work column exists.

---

## Summary

Seventeen use cases (UC-27 to UC-43). Nine pass against the design as written. Eight needed a change, and the
changes are in design 12.9, 6.4, 10.2, 10.4, 13.1 and the tool table:

1. The silence floor is normalised and set by measurement.
2. Once-per-session state lives on disk, keyed by the hook's session id, bounded by age.
3. The current prompt comes from the hook input; only earlier turns come from the transcript.
4. Missteps are indexed and labelled.
5. A machine-local store registry ends the parent-folder miss.
6. `recall` takes a `topic`.
7. Brainstorms anchor to the document they were about, one record per outcome.
8. Keyword retrieval is the floor; an embedding provider is an optional, measured upgrade.

Nothing here needs a code parser. Nothing needs a network call unless the user configures a
provider, and with nothing configured every use case above still passes.
