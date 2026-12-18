# niro-memory: Decision Memory for Codebases

**Status:** Historical design document, written before implementation. Where the code and this
document differ, the code and the README are current.
**Date:** 2026-08-12

| Identity | Value |
|---|---|
| npm package | `@niroai/memory` |
| Command | `niro-memory` |
| Identifier namespace | `com.niro.memory` |
| Repository | `github.com/Niro-Intelligence/niro-memory` |
| Licence | Apache 2.0 |

The identifier namespace is language independent on purpose. It is the stable identity for
the record schema, the `extra` field prefix and configuration keys, and it must mean the same
thing in this package and in anything that indexes its records.

---

## 1. What this is

A memory layer that records **why** code is the way it is.

It does four things:

1. Records the reason for a change.
2. Attaches that reason to the code it explains.
3. Keeps the attachment working as the code moves and gets renamed.
4. Puts the reason back in front of an agent at the moment it matters.

It ships as an MCP server. Coding agents write to it and read from it as a side effect of
normal work. Nobody fills in a form.

---

## 2. The problem

An agent starts every task from zero. It reads the code, works out how the pieces connect,
makes a change, and then loses all of that reasoning. The next task repeats the whole thing.

Here is what that looks like in practice.

**Today.** In March, an agent adds a second pass over files whose timestamp has not changed.
It does this because checking out an older commit restores the old timestamp, so the build
never notices those files changed. The second pass catches them.

In September, a different agent reads that code. The second pass looks pointless. Nothing
in the code says otherwise. The agent deletes it. The bug comes back.

**With niro-memory.** In September, the agent asks its normal question, "what breaks if I
change this". The answer comes back with a warning attached: this second pass is not
redundant, here is the reason, here is the test that proves it. The agent leaves it alone.

Nobody wrote a document. Nobody was interrupted.

### Why this can work now

Comments, ADRs and wiki pages all tried to solve this. They all rotted the same way. A
human has to write the note at the worst possible moment. The work is finally done and they
want to move on.

The change is that an agent can write the note at the moment the decision is made. That is
the whole premise. If writing notes ever becomes a human chore again, this project has
failed.

---

## 3. A worked example

One scenario, followed over six months. The names are invented. They show the shape, not
real code.

**The setup.** The incremental build skips files whose modification time has not changed.
That misses one case. Checking out an older commit restores the old modification time, so
reverted files never get re-parsed. Someone adds a second pass to catch them. To anyone
reading it later, that second pass looks like dead weight.

### Act 1, day one. Something gets recorded.

**What you see.** You are working with an agent on the bug. Part way through, you push back
in the normal way:

> **You:** Do not just widen the timestamp window. On a big repository that re-parses
> everything and blows the 20ms per file budget.

The agent fixes the bug. At the end of the task you get one line:

```
niro-memory · 2 recorded (1 landmine, 1 constraint), 4 anchors, 1 trace
```

That is all you see.

**What happened.** Two records were written, each at the moment its decision was made. Not
in a sweep at the end. By the end the agent's context has been trimmed and the reasoning is
the first thing to go.

Record one came from the fix. Its provenance is `derived`, because there is proof: the
commit and the new test.

Record two came from your sentence. Its provenance is `stated`, the highest trust level in
this system. It cost you nothing. You were not asked to record anything. You were talking.

Here is record one as it sits on disk:

```markdown
---
id: 01JQ4F8ZK3RXQ2M7VYB1TNCEDA
type: landmine
scope: symbol
status: active
tier: shared
provenance: derived
anchors:
  - repo: ai-orchestrator
    file: src/main/java/.../pipeline/ParseCoordinator.java
    symbol: com.nisquare.aio.pipeline.ParseCoordinator.parseChangedFiles(BuildContext)
    symbol_key: com.nisquare.aio.pipeline.ParseCoordinator.parseChangedFiles
    graph_id: repo_aio::com.nisquare.aio.pipeline.ParseCoordinator.parseChangedFiles(BuildContext)
    kind: method
    excerpt: "for (Path p : unchangedByMtime) {"
    commit: 7f2a91c
flows:
  - flow: incremental-build
    role: reverted-file catch-up
evidence:
  - commit: 7f2a91c
  - test: ParseCoordinatorTest#revertedFileWithOlderMtime_isStillReparsed
signals:
  survival: 0
  corroboration: 0
  retrieval: 0
  contradiction: 0
---

The second pass over unchanged-mtime files is NOT redundant.

Checking out an older commit restores the file's original mtime. That mtime can be
older than the last build timestamp. So the mtime gate never sees the file as
changed, and the reverted content stays in the graph.

Rejected: widening the mtime window. It re-parses the whole repository on a large
checkout and breaks the per-file parse budget. See [[01JQ4G2P...]].
```

Three more things happened quietly:

- Each symbol was checked against the code graph. The canonical `graph_id` was stored next
  to the readable name. One of the four anchors failed to resolve, so it was quietly
  dropped to file level and flagged.
- Record two was anchored to the module, not to a method. A parse budget belongs to the
  whole stage.
- A **trace** was recorded: the four files the agent walked through. Nobody asked for it.
  Nobody reads it yet.

### Act 2, week three. The record comes back on its own.

A different session, a different task. The agent asks an ordinary question.

**What you see:**

```
get_blast_radius(ParseCoordinator.parseChangedFiles)

  23 impacted files across 2 services, 4 cross-service HTTP callers
  ...

  ⚠ 2 notes on results in this set
  · landmine   ParseCoordinator.parseChangedFiles
               second pass is not redundant; the mtime gate misses reverted files
               (test + commit 7f2a91c)
  · constraint parse stage
               20ms per file; do not widen the mtime window
  4 more notes on this result set
```

**What happened.** The graph returned 23 impacted files. The index was joined on the
canonical symbol ids, which is why Act 1 bothered to store them. Six records matched. Three
were shown. The rest became a count.

The join is a lookup, not a search. It added about four milliseconds.

The important part: nobody asked for notes. The agent asked what breaks if it changes
something.

### Act 3, month two. A rename, and nobody is bothered.

Someone renames the method to `parseImpactedFiles` and adds a parameter.

**What you see.** Nothing. Not one line.

**What happened.** On commit, a pass checked the anchors that point into the changed file.

- Exact match on `parseChangedFiles(BuildContext)` failed.
- The name-only fallback `...parseChangedFiles` also failed. So this is not just a changed
  signature.
- The file anchor still resolved. The record is loose, not lost.
- Status became `drifted`. The person who did the rename was never interrupted. They did
  not sign up to maintain somebody else's note.

Two days later an agent works in that file for an unrelated reason. The record comes back
with its drift flag. The agent has the file open, sees `parseImpactedFiles(BuildContext,
Set<String>)`, and fixes the anchor in one call.

The fix is appended as a revision, like this:

```yaml
revisions:
  - at: 2026-04-11
    kind: anchor-repair
    by: automatic
    from: com.nisquare.aio.pipeline.ParseCoordinator.parseChangedFiles(BuildContext)
    to:   com.nisquare.aio.pipeline.ParseCoordinator.parseImpactedFiles(BuildContext,Set)
```

Provenance is untouched. The survival count goes up by one, because the guard has now
outlived a refactor.

**Meanwhile, quietly.** Those traces have been piling up. Seven separate tasks that touched
`ParseCoordinator` also touched `StalenessFingerprintService`. That is coupling, measured
rather than guessed. It becomes a low confidence `coupling` record. No parser. No human.

### Act 4, month four. The one time it asks you something.

**Case A. It does not ask.**

A new agent reads the code, decides the second pass is dead weight, and plans to delete it.

*What you see:* nothing, beyond the agent mentioning in passing that it dropped an idea.

*What happened:* the guard fired before the edit. It compared the evidence on both sides.
The existing record is `derived` with a commit and a named test. The new claim is `inferred`
from reading code, with no evidence. The two sides are not close, so the rule says do not
ask. The agent was told, and moved on.

**Case B. It asks, once.**

Later the timestamp gate is genuinely replaced by content hashing, and you have said so.

*What you see:*

```
? A recorded landmine conflicts with this change.

  Existing (derived, 2 supporting artifacts, survived 3 refactors):
    "second pass catches reverted files the mtime gate misses"
  Now:
    mtime gate replaced by content hashing, so the case cannot occur

  [1] Supersede the old note   [2] Keep both   [3] Leave the code alone
```

*What happened:* both sides now have real evidence. This is the only case where the rules
allow an interruption, because the alternative is quietly throwing away knowledge that was
earned. You answer once.

A new record is written with `supersedes: [01JQ4F8Z...]`. The old record is not deleted. It
moves to `superseded`. That is what makes the history answerable later.

### Act 5, month six. The question you wanted to ask all along.

**What you see:**

> **You:** why do we parse some files twice in the incremental build?

> We do not any more. The reason we used to is recorded.
>
> Until March there was a second pass over files whose mtime had not changed. It
> existed because checking out an older commit restores the original mtime, so the
> gate never saw reverted files as changed and stale content stayed in the graph.
>
> Widening the mtime window was considered and rejected. It re-parses the whole
> repository on a large checkout and breaks the 20ms per file budget. That
> constraint came from you directly.
>
> In March the mtime gate was replaced by content hashing, which cannot miss that
> case, so the second pass was removed.
>
> Sources: commit 7f2a91c, test `revertedFileWithOlderMtime_isStillReparsed`,
> superseded by note 01JR8B4C (March).
>
> One gap: nothing records why the hash window is 64KB. No note, and the commit
> message does not say.

**What happened.** Two lookups, not one. The active chain answers "why is it like this
today". The superseded chain answers "how did we get here". The answer mixes records with
git history and the code itself, because records alone were never going to be enough.

And it said what it does not know, instead of inventing a reason for the 64KB. That is the
difference between a tool people trust and one they stop believing after the first
confident wrong answer.

### What you saw over six months

- One question, in Act 4.
- Five one-line summaries at the end of tasks.
- One useful sentence you said anyway, in Act 1, which became the most trusted record in the
  store.

Everything else happened without you. That is the target. If the visible footprint is bigger
than this, something in the design has gone wrong.

---

## 4. Non-goals

- **Not a documentation generator.** It records what you cannot work out by reading the code.
- **Not a replacement for ADRs.** Big architectural decisions keep their own documents. This
  covers the small local reasoning no ADR will ever hold, and links to ADRs where they exist.
- **Not a code index.** It does not parse code or build a graph. Where a graph exists it uses
  it. Where one does not, it still works.
- **Not an analytics product.** Usage signals improve ranking. They do not measure people.

---

## 5. Principles

**1. Autonomous by default.** Writing, anchoring, repairing, promoting and ranking all run
without user input. There is exactly one permitted interruption. See section 15.

**2. Degrade, never lose.** If a symbol disappears, the record falls back to its file. If a
record cannot be verified, it is returned with a warning instead of being hidden. Half
broken knowledge beats silence.

**3. The repository owns the truth. The server owns the index.** This is the same
relationship Niro already has with source code. The server never holds the only copy.

**4. No parser, and git is optional.** Records, recall and answers all work in a plain
directory. Drift marking and obligation reminders need git, so they switch off cleanly
without it rather than failing.

The agent writes the symbol name under published rules. The server checks
it with string handling and a text search. A code graph is an optional accelerator, never a
requirement.

**5. Record only what you cannot read off the code.** If the answer is visible in the
function, it is not worth a record. A store full of "refactored for clarity" is worse than
an empty one, because it poisons every search.

**6. Prevention beats question answering.** The valuable moments are while a change is being
discussed and just before an edit, not after a question. A record that only arrives when a file
is opened cannot stop somebody proposing again something that was already tried and rejected in
a conversation last month. See 12.9.

**7. One record, many adapters.** It must work in Cursor, Cline, Windsurf, Codex CLI,
Gemini CLI, Continue, Zed, Copilot agent mode and Claude Code. How a record gets captured may
differ per agent, and should, because each agent has different machinery. The record itself is
identical everywhere. See section 12.

---

## 6. Data model

Three things: Decision, Anchor, Flow.

### 6.1 Decision

This is the unit of memory. One decision, many anchors. A decision that touches six files is
one record with six anchors, not six records. Section 3 shows a complete one.

| Field | Meaning |
|---|---|
| `id` | ULID. Sortable, and never collides across parallel sessions or worktrees. |
| `type` | See 6.4. |
| `scope` | `symbol`, `file`, `module`, `repo`, or `cross-repo`. |
| `status` | `active`, `drifted`, `superseded`, `retracted`. |
| `tier` | `local` or `shared`. See 10.3. |
| `provenance` | `stated`, `derived`, or `inferred`. See section 9. |
| `anchors` | One or more. See 6.2. |
| `flows` | Flow memberships, each with a `role`. See 6.3. |
| `evidence` | Commits, tests, incidents, benchmarks, PRs, ADR ids. |
| `supersedes`, `superseded_by` | The replacement chain. |
| `revisions` | Append only. Records are never edited in place. |
| `signals` | Survival, corroboration, retrieval and contradiction counts. |
| `body` | Prose. What was decided, why, and what was rejected. |
| `extra` | Namespaced open map for plugin fields. The core never reads it. |

### 6.2 Anchor

An anchor is a set of fields, never one packed string. A packed string cannot express a
file-only anchor, and those are needed more often than you would think: a config key, a YAML
block, a migration, a line in a Dockerfile, a whole module.

| Field | Meaning |
|---|---|
| `repo` | Repository, or in a monorepo the deployable. Matches ADR-005 `repoId`. |
| `file` | Path from the repository root. **Always present.** |
| `symbol` | Canonical name with parameter list. Optional. |
| `symbol_key` | Derived. The symbol without its parameter list. Used for fallback matching. |
| `graph_id` | Canonical identity from the code graph, when one is available. This is the join key for injection. |
| `kind` | `method`, `function`, `class`, `config-key`, `block`, `file`, `module`. |
| `excerpt` | A short quote. Used to find the region again and to check the anchor. |
| `commit` | The commit the anchor was written against. |

There is no line number on purpose. A wrong line number creates work, and that is worse than
having no line number. The excerpt and the symbol search find the region at read time.

**Rule: every symbol anchor also carries its file.** This is what makes Act 3 lose nothing
when a symbol is renamed beyond recognition.

### 6.3 Flow and Trace

A **Flow** is a named journey through the system, such as `incremental-build`, `checkout`, or
`mcp-tool-call`.

A symbol can sit in many flows and do a different job in each. Take a validation function.
In the signup flow it is a spam gate. In the admin bulk import flow it is deliberately
lenient, and that is on purpose. Attach both facts to the symbol alone and they contradict
each other. Attach each one to the symbol **inside its flow** and they make sense.

Flows also stop retrieval from drowning. Once a busy function has eight records, a
symbol-only lookup hands back all eight and the caller has to guess which apply. If the
current work is the checkout flow, the checkout records rank first.

A **Trace** is a flow picked up as a byproduct. An agent fixing a bug already walks a set of
files. Recording that walk costs nothing.

| | Flow | Trace |
|---|---|---|
| Origin | Written on purpose | Byproduct of a task |
| Count | Few | Many |
| Naming | Human meaningful | Automatic |
| Trust | High | Low |
| Purpose | Explanation | Raw material |

Traces pay for themselves even if nobody reads one. Repeated overlap is a coupling signal.
Act 3 shows it: seven tasks touched A, and the same seven touched B. That is coupling you
measured instead of guessed.

Flows are ordered loosely, as prose plus anchors. They are never a strict sequence to
execute. Adding a step must not break the record. A flow that is mostly right and honest
about its gaps beats a precise one that quietly went stale.

### 6.4 Types of record

| Type | Example | Typical lifetime |
|---|---|---|
| `landmine` | Looks redundant. It is not. It guards a race with the ledger writer. | Until the hazard goes |
| `constraint` | Must stay under 20ms per file. | Until the budget changes |
| `rejected-alternative` | We tried webhooks. They lost events on redeploy. | Nearly permanent |
| `decision` | We poll because the vendor has no retry. | Until superseded |
| `coupling` | These two files always change together. | Until they do not |
| `assumption` | We assume the upstream id is unique. | Should expire and be rechecked |
| `open-question` | We do not know why this exists. | Until answered |

Two of these are easy to skip and should not be.

`rejected-alternative` is what stops the next agent from cheerfully rebuilding something
that already failed. Without it, the webhook approach gets tried again next year.

`open-question` records not knowing. That is far better than an agent inventing a reason six
months later and everyone believing it.

**A brainstorm is recorded by its outcome.** A discussion that weighed options and stopped is
worth as much as a change, and it is the thing recall during discussion (12.9) exists to bring
back. It produces one record per outcome, not one record for the conversation: what was chosen
is a `decision`, what was ruled out is a `rejected-alternative` with the reason, and what was
left undecided is an `open-question` listing the options. Anchors point at the files discussed.
When no code exists yet, the anchor is the document or the module the discussion was about, at
file scope, because an anchor always carries a file (6.2).

Types are extensible by config. Unknown types rank as `decision`.

---

## 7. Symbol identity

The agent writes the symbol name. No parser is involved.

That keeps the server free of native binaries and language grammars, which matters a lot for
open source adoption. It also means it works on languages and file types nobody planned for.

Writing the name was never the hard part. **Matching it later is.** Three mechanisms handle
that, and none of them need a parser.

### 7.1 The canonical form

```
<fully-qualified-container>.<member>(<ParamType>, <ParamType>)
```

Rules:

- Plain parameter type names, not full ones. `String`, not `java.lang.String`.
- Generics dropped. `List`, not `List<String>`.
- No spaces inside the parentheses.
- Empty parentheses for something callable with no parameters, or in a language with no
  overloads.
- No parentheses at all for things that are not callable, such as classes and constants.

**Provisional decision:** include the full package or module path, even though the anchor
already carries the file. It makes records findable with plain text search, and it survives a
file move. Flagged in section 20.

### 7.2 Per language

| Language | Form | Example |
|---|---|---|
| Java, Kotlin, C# | `pkg.Class.method(Types)` | `com.nisquare.aio.pipeline.ParseCoordinator.parseChangedFiles(BuildContext)` |
| Python | `pkg.module.Class.method()` | `aio.pipeline.coordinator.ParseCoordinator.parse_changed_files()` |
| Go | `modpath/pkg.Receiver.Method()` | `github.com/n/aio/pipeline.Coordinator.ParseChanged()` |
| Rust | `crate::module::Type::method()` | `aio::pipeline::Coordinator::parse_changed()` |
| JavaScript, TypeScript | `path/to/module.ts::Class.method()` | `src/services/order.ts::OrderService.retryPayment()` |
| Ruby | `Module.Class.method()` | `Aio.Pipeline.Coordinator.parse_changed()` |
| SQL, YAML, config | No symbol. Use `kind: config-key` and put the key in `extra`. | file anchor plus `spring.datasource.url` |

Languages with no package concept use `::` between the module path and the symbol path, so
the two halves stay separable by machine.

**Anonymous code.** Never invent a name for a lambda or an inline handler. Anchor to the
nearest named parent and use the `excerpt` to say where inside it. For example, anchor to
`OrderService.retryPayment(String)` with the excerpt `"backoff -> Duration.ofMillis("`,
rather than making up `retryPayment$lambda$3`.

### 7.3 Tidying the name on write

String handling only. Drop spaces, drop generics, shorten parameter types, apply the
language's case rules, and build `symbol_key` by removing the parameter list. Keep the
original for display.

Without this step, three sessions write three versions of the same name and none of them
match:

```
OrderService#retryPayment          → com.foo.OrderService.retryPayment()
OrderService.retryPayment(String)  → com.foo.OrderService.retryPayment(String)
retryPayment                       → com.foo.OrderService.retryPayment()
```

### 7.4 Checking the name on write

An agent will sometimes write a symbol that does not exist, because it misremembered a
method name or a package. The check happens at write time, never at read time. Catching it
now is cheap. Catching it in six months is not.

- **With a graph:** resolve the symbol. Store the returned `graph_id`. Failure to resolve is
  the warning sign.
- **Without a graph:** text search for the last part of the name inside the claimed file.

If the check fails, the anchor drops to file level and gets flagged. The record is still
written. A file-level record is useful. A record pointing at a symbol that never existed is
a trap.

### 7.5 Matching in three steps

Keeping the parameter list makes overloads distinguishable, but it also makes exact matching
brittle. So matching steps down instead of failing outright.

| Step | Situation | Result |
|---|---|---|
| 1 | Exact match on `symbol` | Resolved |
| 2 | No exact match, but `symbol_key` exists | **Signature changed.** Stay attached, queue for confirmation |
| 3 | Neither | **Symbol gone.** Fall back to the file anchor |

Step 2 is the common case. Someone adds a parameter. `parseChangedFiles(BuildContext)`
becomes `parseChangedFiles(BuildContext,Set)`. The record should not fall on the floor for
that.

---

## 8. When anchors drift

### 8.1 Mark early, repair late

**Mark early.** A pass runs on commit. It looks at the changed files, finds anchors into
them, and rechecks. It is allowed to do exactly one thing: set the status to `drifted`. It
never asks anyone anything and never tries to repair. The person who did the rename did not
sign up to maintain somebody else's note.

**Repair late.** Later, any agent working in that file for any reason gets the record with
its drift flag attached to its normal results. That agent has the file open, so it repairs
the anchor itself. Act 3 shows the whole loop.

This puts the repair where the context is, which is where the repair is most likely to be
right. The early marking pass exists so drift shows up as a **number** instead of rotting
out of sight. The count of drifted records is the health metric for the whole store.

### 8.2 Repair rules

- A repair appends a revision. It never edits in place.
- Provenance and confidence survive a repair untouched.
- The repair is logged as automatic, and the old symbol is kept.
- One obvious candidate: repair it, say nothing.
- Several plausible candidates and no way to choose: do not guess and do not ask. Loosen the
  record to file scope and add an `open-question`.
- A drifted record is **still returned**, with its warning. Hiding it is the thing that makes
  people stop trusting the tool.
- If the file itself is deleted, neither anchor resolves. The record stays in the store as
  `drifted` with no anchor. The reasoning may still matter to whatever replaced it.

---

## 9. Trust, with nobody to confirm

Records live in the repository, so a human might read them in a pull request. Under full
autonomy the design must not **depend** on that. Review is a safety net, not a gate.

Five signals replace it, and all five can be computed.

### 9.1 Provenance, which matters most

| Level | Where it came from | Trust |
|---|---|---|
| `stated` | You said it out loud. "Do not cache that, it broke ordering last time." | Highest |
| `derived` | The agent worked it out from proof: a commit, a failing test, an incident, a benchmark. | High |
| `imported` | Read out of git history by the bootstrap importer. Backed by a real commit, but nobody has confirmed the reading. See section 14. | Medium |
| `inferred` | The agent guessed by reading code. | Low |

The `stated` channel deserves more attention than anything else here. Most of the genuinely
non-obvious knowledge in a working day already gets said out loud in passing. Act 1 is the
example: one sentence from you became the most trusted record in the store, and you were
never asked to write anything.

`inferred` records are usually re-derivable by reading the same code again. That makes them
cheap to keep and cheap to throw away.

### 9.2 Promotion happens by rule

**`stated`, `derived` and `imported` go to the shared tier. `inferred` stays local.**

`imported` records go to shared because a store only one person can see does not solve the
empty-store problem. They rank below `derived`, they are visibly marked as imported, and the
ordinary signals promote or kill them over time. A corroborated `imported` record becomes
`derived`. A contradicted one is superseded like any other.

No human involved, and the bar lands in the right place.

Provenance is checked, not taken on trust. `stated` needs its verbatim `quote`, per 12.5. For
`derived`, the evidence is verified at write time: a commit reference must exist in the
repository, and a test reference must appear somewhere under the test paths. If nothing
verifies, the record is downgraded to `inferred` and stays local. Without this, any agent
could promote its own guess by typing a commit hash that does not exist.

### 9.3 The other four signals

- **Survival.** The anchors still resolve after the code around them was rewritten twice.
  The guard outlived people who could have removed it.
- **Corroboration.** Two sessions, working separately, recorded the same reason.
- **Contradiction.** A later task found the record was wrong. This is the strongest signal,
  and the one that must never be handled by quiet overwrite. Superseding keeps the fact that
  the codebase fooled someone once, and will fool the next person the same way.
- **Use.** The record was shown, and the agent then behaved consistently with it. Weak and
  noisy, but free, and useful for ranking. Since 2026-09-08 the agent can also say so outright
  with `note_used`, which is counted in the read log (12.9), never written into the record,
  and answered with a receipt that names the note.

### 9.4 Replacing a record

Records are never deleted and never edited in place. A change appends a revision. A
replacement writes a new record with `supersedes` set, and moves the old one to
`superseded`.

That gives two different questions for free:

- **"Why is it like this today?"** walks the active chain.
- **"How did we get here?"** walks everything, including superseded records.

Act 5 answers both in one reply.

---

## 10. Storage

### 10.1 The repository holds the truth

Records are Markdown files with YAML frontmatter, committed to the repository.

Markdown rather than JSON, because you can grep it, diff it, read it in a pull request, and
fix one by hand.

Committing buys three things that survive losing the human review gate. Records travel with
the branch, so an abandoned experiment never reaches the main line. They diff cleanly. And
they need no infrastructure at all, which is the difference between a tool a developer tries
in five minutes and one they never install.

### 10.2 Layout

```
niro-memory/
  shared/           committed
    01JQ4F8ZK3RXQ2M7VYB1TNCEDA.md
    01JQ4G2PW9YHFB4NDXR6MSJTQL.md
  local/            gitignored
    01JR2A5VC8TQHM3PZWKB7NFYRD.md
  flows/
    incremental-build.md
  traces/           gitignored, compacted periodically
  INDEX.md          generated, never hand edited
  config.yml
```

One more directory lives outside every repository, at `~/.niro-memory`. It holds what must
never be committed and what is not about one repository: missteps, the registry of stores this
machine has written to (12.9), the per-session list of records already shown, the read log, and
any retrieval index or embedding cache. All of it can be deleted and is rebuilt on demand, except
the missteps and `app/`: when install runs through `npx`, it copies the package (one bundled file,
12.6) to `app/` and
points the hooks and client configs there, so deleting it breaks them until install runs again.

One file per record, named by ULID. Two agents in two worktrees can write at the same second
and never collide. Updates are appended revisions, so edit conflicts are rare instead of
routine.

**Folders are not the filing system.** Grouping by project or subsystem folder feels natural.
It turns into a cage within a month. One record belongs to a project and a flow and a
subsystem and a type, all at once. Storage stays flat. `INDEX.md` is generated and grouped
by project, flow and scope. That gives the browsable view without the cage.

`INDEX.md` is the only file every write would touch, so it is not written on every write. It
is regenerated by a command, which the git hook calls. It stays committed, because being
readable on a repository page is most of its value. When it does conflict, the resolution is
to regenerate it.

### 10.3 Two tiers

- **`local`**, gitignored. Speculative records. Grows without expiry.
- **`shared`**, committed. Promoted automatically by the rule in 9.2.

Because local grows forever, ranking must always put shared above local. Otherwise personal
guesswork eventually buries team knowledge. Housekeeping is a suggestion list of local
records never retrieved and never promoted. Shown, never auto deleted.

### 10.4 Records that span repositories

For a monorepo, one store plus `scope: repo` or `scope: cross-repo` is enough. Anchors carry
`repo`, so they resolve per deployable in line with ADR-005.

Separate clones are harder. A record in repository A about the A to B contract cannot be
seen from B. Three answers, in build order:

1. **Scope plus remote anchors.** An anchor may name another repository. The intent is
   captured even if the other side cannot see it yet. This ships first.
2. **An optional shared memory repository.** A small git repository every service also
   clones, named in `config.yml`. Cross repository records live there. Costs one clone.
3. **The server project layer** as the union. Optional, never required.
4. **A machine-local store registry.** Every store this machine writes to is listed in
   `~/.niro-memory/stores.json`, so a lookup from any folder can search all of them. Built as
   part of 12.9, after a session started in one parent folder failed to see a record that had
   existed for four days in a repository under another.

A few records have no home repository, for example a format standardised before any service
changed. Convention picks a home. Not worth designing around yet.

---

## 11. The server index, and riding along on other tools

### 11.1 What the server adds

The repository holds the records. The server indexes them, the same way Niro already indexes
source code. It adds what only a server can: search across repositories, embeddings, graph
based ranking, and usage signals.

If the server is missing or down, everything still works with plainer retrieval. That is the
right way to fail.

### 11.2 Riding along is the main delivery route

A question tool only helps when the agent thinks to ask. Riding along helps when the agent
does not know there is anything to know, which is exactly when the damage happens.

| Tool the agent already calls | What rides along |
|---|---|
| `get_blast_radius`, `get_impact_analysis` | Landmines and constraints on the impacted symbols |
| `get_call_chain`, `trace_execution_path` | The flow record, and what each step is for |
| `find_reusable_code` | "We deliberately did not reuse this, here is why" |
| `get_source_code`, `explain_code` | Everything anchored to that symbol |
| `get_state_at_entry` | Why a default or a config value is what it is |

`find_reusable_code` is the clearest case. That tool can actively cause the mistake a record
prevents. It offers a class to reuse, and the record says the last two people who tried that
had to back it out.

### 11.3 The join

This only works if record anchors use the same identity the graph uses.

If records are keyed on agent-written names and the graph is keyed on resolver-derived
names, the join returns nothing. It returns nothing quietly. The feature will look broken
when really the two keys never met.

That is why `graph_id` is resolved and stored at write time, not worked out at read time.

### 11.4 Speed

This sits inside tools that have a two second budget end to end.

- Lookup by `repo` plus canonical symbol, from memory or Redis.
- Target under 10ms added at p95. Hard stop at 25ms.
- On timeout, return the parent result **without** records. Never fail the parent tool.
- No semantic search here. Embeddings belong on the question path, where slower is fine.

### 11.5 How many records to attach

Attaching every match to a 23 result blast radius wrecks the output of the tool you were
trying to improve. So there is a budget.

Provisional defaults:

| Shape of result | Budget |
|---|---|
| Single symbol | 5 records |
| Path or chain | 5 records, at most 1 per step |
| Result set | 3 records, the rest as a count |

Ranking order: type weight (landmine, constraint, coupling, rejected-alternative, decision,
assumption, open-question), then provenance, then how exact the anchor is (symbol beats file
beats module), then survival, then how recent.

**Rank by damage prevented, not by similarity.** A landmine on a caller you are about to edit
matters more than a decision record that happens to use more of the same words.

Anything over budget is reported as a count. Never dropped silently. Silent truncation reads
as "there was nothing else".

### 11.6 Getting records into the index

- **Write through.** Write the file and tell the server in the same call. This is required.
  The case that matters most is a record written twenty minutes ago in this session being
  visible now.
- **Batch reconcile.** Records are files, so the existing incremental build already sees
  them. This catches records written by other people, other machines, or by hand.
- **Staleness.** Records carry a commit, and the graph carries fingerprints. A record far
  behind the indexed commit can be marked as possibly drifted using machinery that already
  exists.

---

## 12. Working with every agent

This has to work in Cursor, Cline, Windsurf, Codex CLI, Gemini CLI, Continue, Zed, Copilot
agent mode and Claude Code. Not one of them.

That does **not** mean building to the lowest common denominator. Different agents get
different machinery. Each one should use the best trigger it actually has, and the plain
mechanism is the floor for anything unknown, not the ceiling for everything.

Capture rate is the biggest risk in this whole project. It is worth extra code per agent to
raise it.

### 12.1 The line: what may vary, and what may not

**What may vary per agent:** how a record gets triggered, how the user is asked the one
question, how the server is installed and configured, which rule file is written and in what
format.

**What may never vary:** the record itself.

| Must be identical everywhere | Why |
|---|---|
| Record schema and required fields | A record written by Cursor in March must be readable and repairable by Claude Code in September |
| Canonical name rules (section 7) | Otherwise anchors written by one agent never match lookups from another |
| Promotion rules (9.2) | Otherwise trust means different things in different sessions |
| Drift marking and repair rules | Repair must work no matter which agent wrote the anchor |
| Ranking | The same question must get the same answer |

The record is the contract. Everything upstream of it is an adapter.

**One rule that keeps adapters honest:** an adapter may change **how a field gets filled**.
It may never change **whether a field is required**. A Claude Code adapter can pull the
user's exact words out of the transcript and fill `quote` automatically. It cannot make
`quote` optional.

### 12.2 What each channel is good for

| Channel | Available in | What we use it for |
|---|---|---|
| MCP tools and their descriptions | Everything | The only channel every client puts in front of the model. Behaviour rules live here. |
| Text returned in a tool result | Everything | Reminders and pending obligations. The universal capture floor. |
| stdio transport | Everything | The default. HTTP and SSE are optional extras. |
| Git hooks | Everything | Drift marking. Completely independent of the agent. |
| MCP `instructions` on initialize | Most | Many clients pass it to the model. Some ignore it. |
| Agent rule files | Per agent | `AGENTS.md` first, then `CLAUDE.md`, `.cursor/rules`, `.windsurfrules`, `.clinerules`, `.github/copilot-instructions.md`. |
| Lifecycle hooks | A few | The best capture trigger there is. Used wherever it exists. |
| MCP elicitation | Few | Too thin to rely on. Never required. |
| MCP sampling, prompts, resources, roots | Uneven | Avoid entirely. |

### 12.3 Capture: best trigger available, with a floor underneath

**Where lifecycle hooks exist**, use them. They are the best trigger there is, because they
fire at the end of a task whether or not the agent remembered anything. Claude Code has stop,
pre-edit and prompt-submit hooks. Codex CLI has a notify hook. Others are adding them.

The end of a discussion is a capture point in the same way as the end of a task. A conversation
that weighed options and stopped, with or without a change, gets its outcomes recorded per 6.4.
The tool description and the rule file both say so, because no hook can tell a brainstorm from
a question.

**Where they do not**, the server tracks obligations itself. When `recall` is called, it notes
that work may have begun on those anchors.

The server cannot see edits. It only sees its own tool calls. So before showing a reminder it
asks git whether the recalled files are actually modified in the working tree. If they are
untouched, the agent only looked, and there is nothing to record. If they are modified and no
`record_decision` followed, the next call in the same session gets a line at the top of its
result:

```
recall(ParseCoordinator.parseImpactedFiles)

  ⚠ unrecorded: ParseCoordinator.java has uncommitted changes and no record from
    this session. Record the reason with record_decision while it is still in context.

  2 notes on this symbol
  ...
```

Every client shows tool results to the model, so this reaches the agent everywhere. It is
weaker than a hook. It is the strongest thing that works with no client cooperation at all.

Outside a git repository there is no way to tell looking from editing, so the reminder is
switched off rather than fired on a guess.

Session identity is the lifetime of the stdio process. One client instance, one process, one
session. Portable, and needs nothing from the client.

### 12.4 The one question, without a dialog

Section 15 allows exactly one interruption. Elicitation would be the clean way to raise it,
and support for elicitation is too thin to depend on.

Adapters that have a real dialog may use it. The default returns a structured choice as text
in the tool result, and the agent puts it to the user in whatever way that agent normally
talks.

### 12.5 This fixes the `stated` problem

Open question 3 was how to tell "the user said it" from "the agent decided it". It was the
weakest point in the design.

**`provenance: stated` requires a verbatim `quote` field containing the user's own words.**

No quote, no `stated`. The claim carries its own proof, a human can check it later, and it
does not depend on any client feature.

```yaml
provenance: stated
quote: "Do not just widen the timestamp window. On a big repo that re-parses
        everything and blows the 20ms per file budget."
```

An adapter with transcript access fills this automatically. An adapter without it makes the
agent supply the quote. Either way the field is there, and it means the same thing.

### 12.6 Installation

`npx niro-memory install` detects which agents are present and writes the right config for
each one, plus its rule file, plus any hooks that agent supports. Individual agents can be
named. This follows the same pattern as the existing `niro mcp install` command.

Since 2026-12-18 there is a second route, the one agents' users already know: plugins. The
server is bundled into one file, `dist/cli.js`, with its libraries inside, and that one file is
what every route runs: the npm package, the wizard's copy in `app/`, and the plugins.

- **Claude Code**: the marketplace in `.claude-plugin/marketplace.json` installs `dist/`, which holds the bundled
  file, the plugin manifest and the two hooks, all written by `scripts/build.mjs`. The plugin is
  `dist/` and not the repository because Claude Code runs `npm install` on a plugin folder that
  holds a package.json and a lock file: 97 packages and 70 MB, measured. GitHub Copilot CLI and
  VS Code say in their documentation that they read this format; not tried here.
- **Gemini CLI and Cursor**: manifests at the repository root (`gemini-extension.json`,
  `.cursor-plugin/plugin.json`) are written to start the same file, following each client's
  documentation; neither has been run in that client. Tools only: their hooks receive different
  input, which needs an adapter (12.7).
- **Codex and the rest**: the wizard. A Codex plugin is not possible yet, because Codex does not
  expand the plugin folder in its MCP settings (openai/codex issue 19582), and the workaround of
  starting the server inside the plugin folder breaks the server, which finds the user's project
  from the folder it starts in.

`dist/` is committed, because the plugins install straight from the git repository's default
branch, and it changes only in a release: in the commit where `npm version` sets a new version and
rebuilds it. Between releases `src/` moves on and `dist/` stays at the last release, so people on
the same version run the same code, and contributors never commit a 1.8 MB generated file. CI
checks every commit (`scripts/check-release.mjs`): it finds the last release along main's own
line of commits, fails when `dist/` differs from that release's, fails when that release is not
higher than every earlier one (until a higher release follows), and checks that the release's
`dist/` is what its own source builds (at the release itself, and from every later commit in a
temporary worktree). Main is not a protected branch, so the check reports a broken commit, on
that commit and on every later one; it cannot stop the push. It cannot see history a force push
removed, and it refuses a shallow clone, where the oldest commit would look like a release. Until the first release that includes a bundle, `dist/` follows `src/` and must match a
fresh build at every commit. The cost is that a fix on main reaches plugin users
at the next release, not at the merge. Chosen by the maintainer on 2026-12-18 over the
alternative, a release for every change.

Nothing is fetched when a session starts. Running through `npx` instead costs about half a
second per start and hangs for 70 seconds before failing when the registry cannot be reached,
even for a cached, pinned version (measured 2026-12-17); a hook pays that on every prompt.

When both routes are installed for Claude Code, the plugin wins. The wizard leaves Claude Code
alone when the plugin is installed for the user. A hook the wizard wrote earlier exits without
output wherever the plugin is active (`claudePlugin`): installed for the user or for that
project, and switched on by the setting that decides (local, then project, then user settings).
Without that, both hooks would run at the same moment and the note would show twice. A project
that switches the plugin off keeps the wizard's hooks. One case is left to the user: with the
plugin installed for a single project and the wizard's MCP entry also present, that project sees
the tools twice until one of the two is removed.

### 12.7 Adapters

| Adapter | Capture trigger | Extras |
|---|---|---|
| Universal (any MCP client) | Obligation reminders in tool results | Git hook drift marking, `recall` with a `topic` |
| Claude Code | Stop, pre-edit and prompt-submit hooks | Automatic `quote` capture, recall by place before an edit, recall by objective on every prompt (12.9) |
| Codex CLI | Notify hook | |
| Cursor, Cline, Windsurf, Continue, Zed, Copilot | Rule file plus obligation reminders, hooks as they arrive | |
| Niro | Everything above | Records ride along on the graph tools |

Every adapter falls back to the universal path, so an unknown client still works.

Adapters are also the natural contribution surface for an open source project. Somebody who
uses Zed every day will write a better Zed adapter than we will, and the record contract in
12.1 means their adapter cannot damage anybody else's data.

### 12.8 Rules for the implementation

- The core knows nothing about any specific agent. All of that lives in adapters.
- Return plain text or Markdown. No embedded resources, no exotic content types.
- Short tool names. Some clients truncate or reject long ones.
- The core never uses sampling, prompts, resources, roots or elicitation.
- Node 18 as the baseline. stdio by default. No native modules, so no build step for users.
- Two different agents may work in the same repository at the same time. ULID filenames and
  append only revisions already handle that.
- Two test suites. Core conformance runs once and must pass identically for every adapter.
  Adapter conformance checks that each adapter produces records that pass the core suite.

### 12.9 Recall during discussion

Principle 6 names two moments where a record prevents damage. The first release served only
one of them, and the transcripts showed it: over four weeks one client made 200 writes and 11
reads, and not one of the reads returned a record outside the session that built the tool.

**Stated requirement.** Recorded as `01M20MXPXHAERQ27KW86T4P94H`, provenance `stated`:

> I don't think we need to refer to memory only when someone says yes, fix it.. but the
> memories need to be recalled when the active discussions are happening so that any past
> brainstormings and decisions are brought in the context.

So retrieval has two halves, and they answer different questions.

| | By place | By objective |
|---|---|---|
| Question | What is known about this file or symbol? | What is known that bears on what we are talking about? |
| Key | Anchor path and symbol. Exact. | The conversation, matched against record and misstep text. |
| Trigger | `recall` with a file or symbol; the pre-edit hook where an agent has one | Every user message through the prompt-submit hook; `recall` with a `topic` elsewhere |
| Needs a model | Never | No. Keyword retrieval is the floor; an embedding provider improves it |
| Cost measured | 31ms warm over 61 records in 20 stores | See the table below |

By place cannot do the job on its own. A record about co-change coupling is anchored to two
importer files, so a task that creates a third file never sees it. A discussion about whether
to try embeddings never touches a file at all. Missteps have no anchors. All of that is only
findable by what it is about.

**The query.** The recent conversation, not the last line. A prompt is often "yes". The
prompt-submit hook is handed the prompt text, the session id and the path of the transcript.
The current prompt is taken from the hook input, never from the file, because the transcript
is written asynchronously and can lag the current turn. The earlier turns come from the file,
above all the last assistant message, which measured as the most valuable part of the query:
it lifted keyword retrieval from 48% to 58% of targets in the top three on 174 real prompts,
because a prompt like "done, can you check?" names no topic and the message it answers does.
If the file is missing or unreadable the query is the prompt alone. Through the tool, the query is whatever the agent passes as
`topic`. Which of these is the best query is open (20.8).

**Matching.** Keyword retrieval, BM25 over the text of every record and misstep, runs always
and needs nothing. 13.1 forbids keyword lists standing in for judgement; this is not that.
Finding candidates is retrieval, and section 17 lists keyword retrieval as one of its options.
Judging what a candidate means stays with the agent. An embedding provider, when one is
configured through the seam in 13.3, ranks alongside it and catches the case where the
conversation and the record use different words for the same thing.

Measured on the first real store (197 documents) with 174 real queries: the user's own prompt
before each entry was written, taken from the session transcripts, so nobody wrote a query with
the answer in front of them. Full tables in `docs/usecases/recall-during-discussion.md`.

| Query shape | Keyword, target top 3 | Small embedding model | Mid-size embedding model | Keyword + mid-size merged | Keyword, same work top 3 |
|---|---|---|---|---|---|
| prompt only | 48% | 35% | 36% | 44% | 68% |
| assistant message + prompt | 58% | 44% | 43% | 55% | 78% |

Two things follow. The query shape matters more than the method, so the hook always sends the
assistant message with the prompt. And neither local embedding model is a floor; both lost to
keyword retrieval on every shape, and merging made keyword worse. The suspected reason is that
the store is dense with project, file and symbol names, where exact matching is strongest. A
hosted or larger model is untested and stays behind the seam.
An earlier four-query check in this section claimed three of four at rank one; it was written
with the answers open and is withdrawn.

**What is indexed.** For a record: type, the first anchor path, the quote, the body. For a
misstep: category, context, claim, reality. The index lives under `~/.niro-memory`, keyed by
file modification time, rebuilt when stale, and can be deleted at any time at the cost of one
rebuild.

**Which stores.** Every store in the registry (10.4), not only the ones beneath or beside the
working directory. Paths that no longer exist are dropped when read.

**Keeping it quiet.** Three rules, and all three matter.

- At most three matches per prompt, and two tests a hit must pass, because a keyword matcher
  always finds something and the question is whether the hit stands out. First, its score
  must sit four standard deviations above the mean score of every document for that query,
  with the spread computed as if the store held at least two hundred documents so a small
  store is not silenced by its own size. Second, its raw score must reach twice the weight
  of the rarest possible word in the store, which keeps out a short prompt that shares only
  common words. Both numbers came from a sweep over 174 real prompts and 30 unrelated ones:
  the spike test alone took precision from 43% to 91% of shown items being related, and the
  raw floor alone took unrelated prompts from 22 of 30 showing something to 2 of 30. Silence
  is the normal outcome, not a failure.
- Each record is shown once per session. The session is the hook's session id, or the process
  for the tool. The shown set is persisted under `~/.niro-memory/sessions` because a hook is a
  new process every time, and entries older than seven days are deleted on the next run.
- Ties break by the 11.5 order: type weight, provenance, tier. A misstep is labelled as a
  misstep. It is what somebody got wrong, not what was decided.
- One line per note, never a body: its kind, its first sentence, where it points, and its id.
  Measured on the real store a line is about 44 tokens and a full note about 350, so a wrong
  hint costs an eighth of a note. The agent pulls a note in full with `recall(id)` only when
  the line looked relevant, and that works for a misstep too, which has no file to pull it by.

**Never in the way.** The hook has a hard time limit and prints nothing on timeout or on any
error, the same rule 11.4 applies to riding along. A prompt is never delayed and never blocked
by memory.

**Measured on the shipped code**, against the real stores on the first machine (201 documents:
67 records across 8 stores and 134 missteps) with the 174 real prompts: something shown on 57% of prompts,
0.77 items per prompt, 78% of shown items from the same piece of work as the prompt, the
exact target shown on 36%, and 3 of 30 unrelated prompts showing an item. The search takes
125ms cold and 13ms warm; the hook end to end, node startup included, 293ms cold and 208ms
warm, and nothing on the second prompt of the same session. A record that had been invisible
from another parent folder since 2026-09-03 is found once the registry lists its store.

**What the developer sees.** A receipt line when something was surfaced, as everywhere else.
Text a prompt-submit hook prints is shown to the developer as well as to the model, so on that
path the receipt needs no cooperation from the agent.

**The read log.** Every `recall`, `why` and `history`, by hook or by tool, appends one line
to `~/.niro-memory/reads.jsonl`: time, tool, trigger, stores searched, records matched, ids
shown. Local, never committed, and it measures the tool, not people (section 4). Before it
existed the only way to learn whether anybody read the store was to parse one client's
transcripts. Shown is not used, and the server cannot tell the difference, so the agent says
so: `note_used` with the id and one clause, logged as a use (the id only, never the clause)
and answered with a receipt such as `[NIRO-MEMORY] Used landmine on Neo4jService.java: kept
the second pass after reading why it exists`. The `reads` summary counts uses and how many of
them the prompt hook had shown. It is a lower bound: an agent that used a note silently
leaves no trace.

**How to know the matching needs changing.** Two miss signals in the `reads` summary, both
derived from the log with no extra capture. A use of a note the prompt hook never showed in
that folder in the previous day: the note mattered and the matching did not find it; above a
third of uses, the matching is missing what matters. A silent hook run followed within ten
minutes by a read by file that found notes in the same folder: the rule was too strict; above
a fifth of silent runs, loosen it. The opposite failure, too loose, shows as a high show rate
with almost no pulls or uses.

**How to prove a different approach is better.** A labelled set, off by default and switched
on with `niro-memory eval --on`: the prompt hook then keeps each question it searched, and
every `note_used` call pairs the latest question in that folder within thirty minutes with the
note that helped. `niro-memory eval` replays every pair against the current search and prints
four numbers: the right note ranked first, in the top three, in the top ten with no silence
rule, and shown by the rule as shipped. Change the tokeniser, the thresholds or add an
embedding provider, run it again, compare. The file holds the text of the user's own prompts,
which is why it is opt-in and lives only under `~/.niro-memory/eval`; unlabelled questions are
deleted after seven days and the labelled file keeps the newest five thousand pairs.

---

## 13. Where an LLM is used, and where it is not

### 13.1 The rule

Open ended and semantic work goes to an LLM. Deterministic work is plain code. Nothing in
between, and no keyword lists standing in for judgement.

Applied honestly, that puts a model in exactly three places. The third is optional even for
the feature that uses it, because keyword retrieval is its floor.

| Job | Kind | How it is done |
|---|---|---|
| Do these two records make the same claim? | Semantic | **LLM.** See section 18. |
| Does this commit contain a durable reason, and what is it? | Semantic | **LLM.** See section 14. |
| Which records bear on what is being discussed? | Retrieval | Keyword retrieval always. **An embedding model** when one is configured. See 12.9. |
| Which files change together | Statistical | Plain code. Commit co-occurrence counting. |
| Is this commit a revert | Mechanical | Plain code. |
| Extracting issue references | Mechanical | Plain code. |
| Normalising a symbol name | Mechanical | Plain code. |
| Checking a symbol or a commit exists | Mechanical | Plain code and git. |
| Ranking records for a result | Deterministic | Plain code. Fixed ordering, see 11.5. |
| Repairing a drifted anchor | Already an agent | The calling agent. No separate LLM. |
| Writing the prose answer to a question | Already an agent | The calling agent. `why` returns data. |

The last two matter. The agent calling this server is already an LLM. Making the server call
another one to do work the caller can do is waste.

### 13.2 It is optional

The core works with no LLM at all. Records, recall, anchoring, drift, promotion and answers
all run without one.

Three features degrade without it. Merging falls back to exact matches. The importer runs its
deterministic tiers only. Recall by objective runs on keyword retrieval alone, which on 174 real prompts put the right
entry in the top three 58% of the time and an entry from the same work 78% of the time (12.9).
Nothing breaks, and the "install it and go" story survives.

### 13.3 Providers

An interface with three implementations.

| Mode | Provider | Notes |
|---|---|---|
| Standalone, local | Ollama or any local model | Nothing leaves the machine. The recommended default for the importer. |
| Standalone, hosted | Whatever key the user brings | Their key, their provider, their choice. |
| Niro | llm-gateway | Required. ADR-002 says no service calls a provider directly, and masking is not optional. |

The package never ships a key and never calls a provider the user did not configure.

An embedding provider is a second, narrower interface with the same three modes and the same
rule. Which Niro service serves embeddings is open (20.9).

### 13.4 What leaves the machine

This is the part that needs to be honest, because reasoning text and diffs are often more
sensitive than the code itself.

| Level | What is sent | Default |
|---|---|---|
| 0 | Nothing. Deterministic tiers only. | Default when no provider is configured |
| 1 | Commit messages and paths. No file contents. | Default when a provider is configured |
| 2 | Message plus diff hunks for commits level 1 flagged as promising. | Opt in, per run |

`--dry-run` prints exactly what would be sent, with counts and a sample, and sends nothing.
Redaction runs on the way out as well as on the way in.

### 13.5 Cost

A commit's analysis is stable. The same commit and the same prompt version always give the
same answer, so it is cached by that pair and never recomputed. This is the caching rule
working exactly as intended: stable answer, cache it, do not ask again.

Every run reports commits scanned, records produced, tokens used and estimated cost.

---

## 14. Bootstrapping an existing project

An empty store is useless for a month, and that month is when people give up. Most projects
adopting this already have years of history, and that history is the only record of why
anything happened. Reading it is the highest value thing the tool can do on day one.

### 14.1 What is actually in git history

| Signal | What it yields | Needs an LLM? |
|---|---|---|
| Files that always change together | `coupling` records | No. Counting. |
| Reverts | `rejected-alternative`. Direct proof somebody tried it and backed it out. | No to find them, yes to explain them |
| Issue and PR references in messages | `evidence` links | No |
| Comment markers: NOTE, HACK, WORKAROUND, "do not remove" | Candidate `landmine` anchors | No to find, yes to judge |
| Repeated churn on one file in a short window | Evidence of a struggle worth reading | No to find |
| Commits that add a test named after a bug | Candidate `landmine` | No to find |
| Explanatory commit messages | `decision`, `constraint`, `landmine` | Yes |
| The diff itself | Anchors, and the reason when the message is thin | Yes |

Two of those deserve calling out.

**Coupling was tried and dropped.** Counting which files change together is free, and it was
built, measured on three repositories and then removed. The connections it finds are
derivable from a code graph, so the records failed principle 5: record only what you cannot
read off the code. Reviewed by hand, roughly a third were non-obvious and the rest were a
controller beside its service or two adjacent names. Do not rebuild it without evidence that
co-change finds something a graph misses, produced by running both over one repository and
comparing.

**Reverts are gold.** A revert is the only place in a repository where a rejected alternative
is written down. `rejected-alternative` is the record type that is hardest to obtain any
other way, and history hands it over for free.

### 14.2 Three tiers

**Tier A, deterministic.** Coupling from co-change counts, revert detection, issue references,
comment markers, churn hot spots. No model, no network, no cost. Runs by default.

Tier A also runs the pre-filter that decides what tier B is even allowed to see. Strip
trailers such as `Co-Authored-By`, skip commits with nothing left, skip merges, and skip
commits by bot authors along with conventional dependency subjects such as "Bump X from 1.0
to 1.1".

The bot filter is not optional. An external open source repository in the simulation was 23%
dependency traffic, while neither internal repository had a single such commit, so it would
have been missed entirely without an outside sample.

The saving scales inversely with how good the history is: 12%, 32% and 70% across the three
repositories measured. The repositories where a model would waste the most money are the ones
where it gets called least.

**Tier B, messages only.** Each commit message is classified. Most produce nothing. The ones
that contain a durable reason produce a record anchored at file level. No file contents leave
the machine. This is the default when a provider is configured.

**Tier C, messages plus diffs.** Only for commits Tier B flagged as promising but thin. The
diff gives the reason and the symbol level anchors. Opt in, because source code leaves the
machine.

### 14.3 Anchoring what it finds

File level by default, because a commit reliably tells you which files it touched and
nothing more.

Symbol level only when a name comes out of the hunk header or out of Tier C, and only when it
passes the same write time check every other record passes. A bootstrapped record with a made
up symbol would be worse than no record at all.

One commit produces zero or more records, never exactly one. Real commits bundle several
decisions, and a real revert can span two commits, one undoing the code and a follow-up
removing the rest.

### 14.4 Do not process the whole history

A large repository has tens of thousands of commits, most of which say nothing. Two bounds:

**A window.** Default to recent history rather than all of it. Old commits describe code that
has since been rewritten.

**On demand, per file.** When `recall` finds no records for a file, queue that file's history
for import in the background. Cost then scales with what people actually work on rather than
with repository size, and the files somebody is touching today are exactly the ones worth
paying for.

The second is the better mechanism and should be the default once it exists.

### 14.5 The quality bar, which is the whole risk

A bad importer floods the store on day one, which is precisely the failure the quality bar
exists to prevent. Most commits must produce nothing.

- Judge precision, not hit rate. An early draft assumed a low hit rate was the sign of a
  healthy run. That was wrong. Measured across three real repositories, the share of commits
  carrying a substantive explanation ranged from 30% to 88%, a threefold spread, and hand
  judging one of them put 44% of sampled commits as clearly worth a record. Hit rate is a
  property of the repository, so no fixed threshold can be an acceptance criterion. Precision
  is, measured by sampling what the run actually produced.
- Every produced record is `provenance: imported` and visibly marked.
- Ships behind a flag. Before it goes on by default, run it on the fixture history and have a
  human judge a sample. A clear majority of produced records must be worth keeping.
- Running it twice does not double the records.
- Report what was scanned, what was produced, and what was skipped. Silent truncation reads as
  "there was nothing else".

---

## 15. When it may interrupt you

Everything runs without user input. A tool that interrupts gets switched off, so this rule is
deliberately narrow.

**Ask only when the alternative is quietly throwing away knowledge that was earned.**

| Situation | What it does |
|---|---|
| Saving a record | Never asks. Saves it. |
| Moving a record between tiers | Never asks. Rule based, per 9.2. |
| Drift repair, one obvious candidate | Never asks. Repairs and logs it. |
| Drift repair, several candidates | Never asks. Loosens to file scope, adds an `open-question`. |
| A new record that just differs from an old one | Never asks. Different is normal. Adds it. |
| A change contradicting a record, evidence lopsided | Never asks. Reports the record and lets the agent drop the idea. |
| A change contradicting a record, evidence comparable | **Asks once.** The only case. |

Act 4 shows the last two rows side by side. Case A is lopsided, so nothing is asked. Case B
is balanced, so one question appears.

A wrong record marked low confidence can be recovered from. An interruption every twenty
minutes cannot.

---

## 16. The tools

Eight. Too many MCP tools makes agents behave worse, so anything that can be a rule instead
of a tool is a rule.

| Tool | What it does |
|---|---|
| `record_decision` | Write a record with anchors, type, provenance, evidence. |
| `update_decision` | Append a revision, repair an anchor, or supersede. |
| `recall` | Records for a set of anchors, or for a `topic`, or one note in full by `id`. The explicit version of riding along, for use without a graph. See 12.9. |
| `why` | Answer a question with citations, over the active chain. |
| `history` | The full chain, including superseded records. |
| `note_used` | The agent says a note it was shown or looked up changed what it did, in one clause, and optionally which kind of help it was (`avoided-mistake`, `reused-code`, `confirmed-decision`). Counted in the read log with the kind, never the clause, and never written into the note; the receipt names the note to the developer. |
| `record_misstep` | A claim the agent made as fact and then took back. Stored outside the repository. Optionally labelled with one of eleven fixed patterns and whether a code graph was asked first; the server adds the commit of the repository the entry names when it can identify that repository for certain, and leaves it out otherwise. |
| `record_trace` | Cheap byproduct capture of a walk through the code. |
| `check_change` | The guard. Does this planned change contradict an active record? |

`why` returns a `gaps` list naming what is not recorded, so an agent has to actively
contradict data it was handed in order to invent a reason. That is an improvement, not a
guarantee, and it is recorded as a known limit.

`why` must be able to say "there is no recorded reason for this". Hand an LLM a code snippet
and it will always produce a confident sounding reason. That is the most dangerous thing this
system could do. Act 5 shows the wanted behaviour: it answers what it knows, cites it, and
then names the gap about the 64KB window instead of filling it in.

---

## 17. What users can change

People will want to change less than it feels like. Abstracting too early is the most common
way a project like this dies. Six seams, each behind a narrow interface the core never
reaches around.

| Seam | Why it varies |
|---|---|
| Storage backend | Files in the repository, SQLite, a shared service. The one people will definitely swap. |
| Symbol resolver | None, a code graph, an LSP, ctags. Different languages and sizes want different answers. |
| Retrieval and ranking | Keyword, embeddings, graph expansion, or a mix. Some teams forbid embedding calls leaving the network, so a local-only option is mandatory. |
| Capture policy | What triggers a record, which fields are required, what gets rejected. This is where a regulated team differs most from a startup. |
| Taxonomy | Custom types and fields through the `extra` map, so adding one field never needs a migration. |
| Redaction | Site specific rules about what must never be written down. |
| Harness adapter | How capture is triggered in a given agent. The natural place for community contributions. See 12.7. |

The schema is versioned from the first release. Everything else people ask for turns out to
be wording, importers and exporters. That is configuration, not architecture.

---

## 18. Quality, privacy, and keeping the noise down

**The bar.** Record only what you cannot work out from the code and the git history. Enforce
it with required fields and a validator that rejects thin records.

A rejected record looks like this:

```
record_decision(type: decision, body: "Refactored ParseCoordinator for clarity")
  → rejected: no reason given, no rejected alternative, no evidence.
    This is visible in the diff. Nothing here that a future reader could not read off
    the code.
```

An accepted one has a reason a reader could not have guessed, and something to check it
against.

**The bar scales with tier.** A shared record that asserts a reason must show something that
backs it: an evidence entry, an explicit rejected alternative, or the user having said it.
A local record needs only substance. This was found by testing rather than by design: the
stricter rule applied to both tiers made every `inferred` decision unrecordable, which
quietly removed the whole point of having a speculative tier.

**Merging duplicates.** A new record making the same claim about the same anchor merges into
the existing one as corroboration, instead of stacking up. Corroboration raises confidence,
which is right. Five near duplicates lower search quality, which is not.

Deciding that two pieces of prose make the same claim is a semantic judgement, so an LLM
makes it. The anchor does the cheap filtering first: only records already on the same anchor
are candidates, which is rare enough that the call almost never fires. The LLM answers one
question, whether the two records make the same claim, a related one, or a different one.
Same merges as corroboration. Related links. Different keeps both.

The judgement is cached on the two body hashes and the prompt version, so the same pair is
never judged twice.

With no LLM configured, this falls back to exact matching on anchor, type and a normalised
body hash. That still catches literal repeats. String similarity is not used as a substitute,
because it is the keyword matching that is banned for open ended problems.

**Redaction.** Records are free text written by a model and committed to a repository. Sooner
or later one will contain a customer name, a hostname, or a token. A redaction pass sits in
the write path. Reasoning text is often more sensitive than the code it describes, because it
carries commercial context and incident detail. That is another reason the repository stays
the source of truth.

**Starting from empty.** An empty store is useless for the first month, which is exactly when
people give up on it. The importer in section 14 reads the existing git history and produces
records from it, so day one starts with something rather than nothing.

---

## 19. What can go wrong

| Problem | What stops it |
|---|---|
| Capture never happens because the client has no hooks | Obligation reminders carried in tool results. See 12.2 |
| Vague records like "refactored for clarity" | Required fields, plus a validator that rejects them. See 18. |
| Records never updated, quiet rot | Early drift marking, a visible drifted count, late automatic repair |
| Store grows, search gets worse | Attachment budgets, damage based ranking, merging duplicates |
| The agent reads its own wrong record and repeats it | Provenance levels, evidence links, contradiction as a first class signal |
| A symbol name that never existed | Checking on write, dropping to a file anchor on failure |
| The record-to-graph join silently returns nothing | `graph_id` resolved and stored on write |
| Attaching records slows the parent tool | Hard time limit, return the parent result without records |
| Squash merge or rebase invalidates the commit in `evidence` | Treat the commit as a hint, not a key. Prefer test names, PR numbers and incident ids, which survive a rewrite |
| Records from an abandoned branch treated as truth | Records live in the repository and travel with the branch |
| Sensitive reasoning leaking | Redaction on write, repository as source of truth |
| Nobody reads the store | Recall by objective on every prompt, the pre-edit hook, and a read log that shows whether either is working. See 12.9 |
| The same record shown on every turn | Once per record per session, a score floor, at most three per prompt |
| A record exists but the session cannot see its store | The machine-local store registry in 10.4 |
| Memory slows or blocks a prompt | A hard time limit on the hook; on timeout it prints nothing |

---

## 20. Still open

1. **Full package in the canonical name.** Section 7.1 provisionally says yes. It matters
   more now that the name is a join key.
2. **Attachment budgets per tool.** Section 11.5 gives provisional numbers. They need real
   output to tune against.
3. ~~**Spotting `stated` reliably.**~~ **Resolved by 12.4.** `provenance: stated` now
   requires a verbatim `quote` of the user's own words. No quote, no `stated`. The claim
   carries its own proof and needs no client feature.
4. **Naming flows.** Deliberate flows need stable names to be useful across sessions. Who
   assigns them, and what happens when two sessions name the same journey differently.
5. **Compacting traces.** Traces pile up fast. What the compaction rule is, and when a
   repeated trace becomes a `coupling` record on its own.
6. **Repositories with several languages.** Two languages can produce the same canonical
   name. Decide whether the language belongs in the identity.
7. **Which adapters ship at version one.** Section 12.7 lists five. Each is real test and
   support cost. The universal adapter plus one hook based adapter is probably the honest
   starting point, with the rest arriving as contributions.
8. **The query for recall by objective.** The last user message, the last few turns, or the
   agent's own plan. The read log in 12.9 is there to answer this with numbers.
9. **Embeddings.** Whether an embedding provider moves the 12.9 numbers enough to justify
   the dependency, and which Niro service would serve them.

---

## 21. Scope

### First release

- `record_decision`, `update_decision`, `recall`, `why`, `history`
- The universal adapter, one hook based adapter, the installer, and both test suites
- Obligation reminders, so capture works without lifecycle hooks
- Symbol identity per section 7, including checking on write by text search
- Drift: mark early, repair late and automatically
- Files in the repository, two tiers, append only revisions, generated index
- Promotion by provenance
- The bootstrap importer, Tier A always, Tiers B and C behind a flag
- The LLM seam, optional, with a local provider option
- Recall during discussion (12.9): the keyword floor, the store registry, the `topic`
  parameter, the prompt-submit and pre-edit hooks for the hook based adapter, the read log

### Later

- An embedding provider for recall by objective. Two local models, small and mid-size,
  measured below keyword retrieval on the first store (12.9); a hosted or larger one is
  untested and would have to close a twelve to fifteen point gap
- On demand per file import, once the batch importer has proved its quality bar
- `check_change` and contradiction detection
- Flows, traces, and coupling
- Server index and riding along on other tools
- Plugins beyond the storage seam
- Any user interface

### Order of work

Build the file backend first and keep the storage interface narrow. Add the server index only
after the record format stops moving. The schema will change several times in the first
month, and an index pipeline makes each of those changes expensive.

Add the other plugin seams once two real users have asked for different things. Guessing the
abstraction before that is how this becomes a framework instead of a tool.
