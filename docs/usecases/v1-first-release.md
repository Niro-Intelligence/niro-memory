# Use cases: first release

**Status:** Historical design document, written before implementation.
**Date:** 2026-08-12
**Covers:** the "First release" scope in `docs/design.md` section 21.

This document does three things, in this order.

1. Lists the use cases the first release has to satisfy.
2. Lists the fixtures and scenarios each one is tested against.
3. Sanity checks each use case against the planned design, before any code is written.

The sanity check is the point of the exercise. It found five real problems. They are listed
first, because they change the design rather than the code.

---

## Findings from the sanity check

Five use cases do not pass against the design as written.

### F1. The obligation reminder claims something it cannot know

**Design section 12.3** shows this reminder text:

```
⚠ unrecorded: you called recall on ParseCoordinator 40 minutes ago and changed it.
```

The server cannot know the file was changed. An MCP server sees its own tool calls and
nothing else. It never sees an edit.

**Fix.** Ask git. Before showing a reminder, run a working tree check on the recalled files.
If they are modified, the reminder is truthful and worth showing. If they are untouched, the
agent only looked, and there is nothing to record. Running git is portable and needs nothing
from the client.

This also makes the reminder much better. It only fires when work actually happened.

### F2. Deduplication is a semantic judgement, so an LLM makes it

**Resolved by adding an optional LLM.** Deciding that two pieces of prose make the same claim
is semantic, and this project's rule (CLAUDE.md, design 13.1) sends semantic work to a model rather than to a string
comparison.

The anchor does the cheap filtering. Only records already sitting on the same anchor are
candidates, which is rare, so the call almost never fires. The model answers one question:
same claim, related claim, or different claim. The answer is cached on the two body hashes
and the prompt version, so a pair is never judged twice.

With no provider configured it falls back to exact matching on anchor, type and a normalised
body hash. String similarity is still not used as a stand-in, because that is the keyword
matching that rule forbids.

### F3. `INDEX.md` is generated and committed, so two agents will conflict on it

Every other file is one record with a unique name, so writes never collide. `INDEX.md` is the
one file that every write touches.

**Fix.** Regenerate it on demand rather than on every write, through a command the git hook
calls. Keep it committed, because being readable on a repository page is most of its value.
When it does conflict, the resolution is to regenerate it, and that should be written in the
contributing guide.

### F4. `derived` provenance is claimed, never checked

Promotion to the shared tier depends on provenance. An agent can write `provenance: derived`
with a commit hash it invented, and nothing currently stops it.

**Fix.** Verify the evidence at write time, the same way symbols are verified.

- A commit reference must exist in the repository.
- A test reference must appear somewhere under the test paths.
- If no evidence item verifies, the record is downgraded to `inferred` and stays local.

Cheap, portable, and it closes the obvious hole in the promotion rule.

### F5. Honest answers cannot be guaranteed, only encouraged

`why` returns structured data and the agent writes the prose. That was the right call, and it
means the server cannot stop an agent inventing a reason.

**Fix, partial.** The tool result carries an explicit `gaps` list naming what is not
recorded. The agent then has to actively contradict data it was handed in order to invent
something. That is a meaningful improvement and it is not a guarantee. Recorded as a known
limit rather than solved.

---

## Fixtures

All fixtures are synthetic. No real repositories, no customer data.

| Id | Fixture | What it contains | Used by |
|---|---|---|---|
| FX-1 | `tiny-java` | One service. `ParseCoordinator` with two overloads of the same method, a config YAML, a test class. | UC-01 to UC-05, UC-11 |
| FX-2 | `rename-history` | A scripted git history. Commit A adds the method, B renames it, C adds a parameter, D deletes it. | UC-07 to UC-10 |
| FX-3 | `polyglot` | Java, Python, TypeScript and Go files that all define a symbol called `parse`. | UC-04, UC-21 |
| FX-4 | `messy-history` | Squash merges, two reverts, commit messages with issue references, several one-word messages, three files that always change together, and a `WORKAROUND` comment. | UC-12, UC-17, UC-23 to UC-26 |
| FX-5 | `sensitive` | A fake token, a fake customer name, and a fake hostname in comments and commit messages. All invented. | UC-20 |
| FX-6 | `concurrent` | A script that starts two writers against the same repository at the same moment. | UC-16 |
| FX-7 | `no-git` | A plain directory with no git history at all. | UC-22 |

---

## A. Capture

### UC-01 Record a decision at the moment it is made

**Trigger.** An agent finishes a non-obvious change.

**Scenario.** The agent adds a second pass over files whose timestamp has not changed,
because a checkout of an older commit restores the old timestamp. It calls `record_decision`
with a landmine type, an anchor on the method, and the commit and test as evidence.

**Accepted when**
- A file appears under `niro-memory/shared/` with a ULID name.
- The anchor carries both `file` and `symbol`.
- `symbol_key` is derived correctly from `symbol`.
- The record is readable as Markdown and parses as valid YAML frontmatter.

**Fixture.** FX-1

**Sanity check.** The planned store writes one file per record and derives `symbol_key` by
removing the parameter list. Nothing here needs anything that is not in the design.
**PASS.**

### UC-02 Record something the user said

**Trigger.** The user states a constraint in conversation.

**Scenario.** The user says the parse stage must stay under 20ms per file and the timestamp
window must not be widened. The agent records it with `provenance: stated`.

**Accepted when**
- `provenance: stated` is only accepted when a non-empty `quote` field is present.
- A record claiming `stated` with no quote is rejected with a message saying why.
- The record lands in the shared tier.

**Fixture.** FX-1

**Sanity check.** Design 12.5 makes `quote` a required field for that provenance. The
validator can enforce it with no client cooperation.
**PASS.**

### UC-03 Reject a record that says nothing

**Trigger.** An agent tries to record something already visible in the diff.

**Scenario.** The body is "Refactored ParseCoordinator for clarity". There is no reason, no
rejected alternative, and no evidence.

**Accepted when**
- The write is rejected.
- The rejection message says which fields were missing.
- Nothing is written to disk.

**Fixture.** FX-1

**Sanity check.** Design 16 requires this and section 6.1 lists the fields. The rule is
mechanical: a `decision` type with no evidence and no rejected alternative is thin.

One open point. The validator can check that fields exist. It cannot judge whether the prose
is meaningful. A determined agent can pass the check with filler. Accepted as a limit.
**PASS, with a known limit.**

### UC-04 Catch a symbol that does not exist

**Trigger.** An agent writes a method name it misremembered.

**Scenario.** The record claims `ParseCoordinator.parseChangedFile(BuildContext)`, singular,
which is not in the file.

**Accepted when**
- The write still succeeds.
- The anchor is downgraded to file level.
- The anchor is flagged as unverified.
- The response says the symbol was not found.

**Fixture.** FX-1, FX-3

**Sanity check.** Design 7.4 uses a text search for the last part of the name inside the
claimed file.

One real weakness. In FX-3 a search for `parse` matches in four languages and in dozens of
places. The check catches a name that appears nowhere. It does not prove the name is right.
It is a guard against invention, not a proof of correctness, and the document should say so
plainly.
**PASS, with the limit written down.**

### UC-20 Never write a secret

**Trigger.** An agent records a reason that quotes a config line containing a token.

**Scenario.** The body includes a fake API token and a customer name.

**Accepted when**
- The token is replaced before the file is written.
- The record still makes sense after redaction.
- Nothing containing the token reaches disk at any point.

**Fixture.** FX-5

**Sanity check.** Design 16 puts a redaction pass in the write path. The pass has to run
before the file is opened for writing, not after. Straightforward, and worth an explicit test
that greps the whole store for the fixture token.
**PASS.**

---

## B. Retrieval

### UC-05 Get the records for a file before changing it

**Trigger.** An agent is about to edit a file.

**Scenario.** `recall` is called with the file path. Two records exist on a method inside it.

**Accepted when**
- Both records come back.
- Landmines and constraints are ordered above plain decisions.
- Shared records order above local ones.
- Drifted records are included, with their warning.

**Fixture.** FX-1

**Sanity check.** Ranking is defined in design 11.5 and the tier rule in 10.3. All of it is
computable from fields on the record.
**PASS.**

### UC-13 Answer why, with citations

**Trigger.** Somebody asks why the code is like this.

**Scenario.** `why` is called for the parse method. One active record and one superseded
record exist.

**Accepted when**
- The active chain and the superseded chain both come back, clearly separated.
- Every claim carries its evidence references.
- Relevant git history for the anchored file comes back alongside.
- No prose is generated by the server.

**Fixture.** FX-2, FX-4

**Sanity check.** Design 14 makes `why` an assembly step. No LLM, no key, works offline.
**PASS.**

### UC-14 Say so when nothing is recorded

**Trigger.** Somebody asks why about code with no records.

**Scenario.** `why` is called on a method nobody ever wrote a record for.

**Accepted when**
- The result explicitly says no reason is recorded.
- A `gaps` list names what is missing.
- Any git history found is returned separately and labelled as history, not as a reason.

**Fixture.** FX-1

**Sanity check.** See finding F5. The server can hand over an honest, explicit answer. It
cannot stop the agent inventing prose on top of it. Improvement, not a guarantee.
**GAP, accepted and documented.**

---

## C. Keeping anchors alive

### UC-07 Mark drift when a symbol is renamed

**Trigger.** A commit renames a method.

**Scenario.** `parseChangedFiles` becomes `parseImpactedFiles`. A record is anchored to the
old name.

**Accepted when**
- The record status becomes `drifted`.
- Nobody is prompted.
- No repair is attempted.
- The drifted count in the index goes up by one.

**Fixture.** FX-2

**Sanity check.** Design 8.1 puts this on a git hook, which is agent independent. The hook
needs the list of changed files, which `git diff` provides.
**PASS.**

### UC-08 Repair the anchor automatically at the next touch

**Trigger.** An agent works in a file that holds a drifted record.

**Scenario.** The agent calls `recall`, gets the drifted record, sees the new name in the
file, and calls `update_decision`.

**Accepted when**
- A revision is appended. The original is not edited.
- The revision records the old symbol, the new symbol, and that it was automatic.
- Provenance and tier are unchanged.
- Status returns to `active`.
- The survival count goes up.

**Fixture.** FX-2

**Sanity check.** All of this is append-only file writing. Nothing needs a client feature.
**PASS.**

### UC-09 A changed signature does not lose the record

**Trigger.** A commit adds a parameter.

**Scenario.** `parseImpactedFiles(BuildContext)` becomes
`parseImpactedFiles(BuildContext,Set)`.

**Accepted when**
- The exact match fails but the `symbol_key` match succeeds.
- The record is reported as **signature changed**, not as symbol gone.
- The record stays attached and keeps being returned.

**Fixture.** FX-2

**Sanity check.** This is design 7.5 step two, and it is the common case. Purely string work.
**PASS.**

### UC-10 A deleted symbol loses its anchor, not the record

**Trigger.** A commit deletes the method entirely.

**Scenario.** Neither the symbol nor the key resolves. The file still exists.

**Accepted when**
- The record falls back to the file anchor.
- It is still returned by `recall` on that file.
- It is marked as symbol gone.
- It is not deleted and not hidden.

**Fixture.** FX-2

**Sanity check.** Design 6.2 requires every symbol anchor to carry its file, which is exactly
what makes this work.

One case the design does not cover: the file itself is deleted. Then neither anchor resolves.
The record should go to `drifted` with no anchor and stay in the store, because the reasoning
may still matter to whatever replaced it. Adding this to the design.
**PASS, after a small addition.**

---

## D. Trust and lifecycle

### UC-11 Promotion happens by rule

**Trigger.** Records are written with each provenance level.

**Scenario.** Three records: one `stated` with a quote, one `derived` with a real commit, one
`inferred` with nothing.

**Accepted when**
- The first two are written to `shared/`.
- The third is written to `local/`.
- No prompt appears at any point.
- A `derived` record whose commit does not exist is downgraded to `inferred` and goes local.

**Fixture.** FX-1, FX-4

**Sanity check.** The last bullet is finding F4 and is new. Verifying a commit exists is one
cheap git call. Verifying a test reference is a search under the test paths.
**PASS, after adding evidence verification.**

### UC-12 Replace a record when the reason stops being true

**Trigger.** The timestamp gate is replaced by content hashing.

**Scenario.** A new record supersedes the old landmine.

**Accepted when**
- The new record lists `supersedes`.
- The old record moves to `superseded` and is not deleted.
- `why` returns only the new one. `history` returns both.
- The chain survives a squash merge, because it does not depend on commit hashes.

**Fixture.** FX-4

**Sanity check.** Design 9.4. The squash point matters and is why design 17 says to treat a
commit as a hint rather than a key.

Note: `history` is listed in design section 14 but is not in the first release scope. The
data supports it from day one, so it is a small later addition. Flagging the mismatch.
**PASS.**

### UC-15 The same record written twice does not become two records

**Trigger.** Two sessions record the same thing.

**Scenario.** Same anchor, same type, same body.

**Accepted when**
- Only one record exists.
- Its corroboration count is two.
- A near duplicate that is not identical is linked as `possible-duplicate` and both are kept.

**Fixture.** FX-1

**Fixture.** FX-1

**Sanity check.** An LLM judges the pair, filtered first by anchor so the call is rare, and
the judgement is cached. Without a provider it falls back to exact matches. Both paths need
their own test, and the no-provider path must never silently merge two different claims.
**PASS.**

---

## E. Many agents, and setup

### UC-06 Remind the agent when work happened but nothing was recorded

**Trigger.** `recall` was called, the file was then modified, and no record followed.

**Scenario.** The agent asks for context, edits the file, and moves on.

**Accepted when**
- The next call in the same session carries a reminder at the top of its result.
- The reminder names the files.
- No reminder appears if the working tree shows the files were never modified.
- The reminder stops once a record is written.

**Fixture.** FX-1, FX-7

**Sanity check.** This is finding F1. The original design claimed knowledge the server does
not have. Checking the working tree with git fixes it and makes the reminder fire only when
it is warranted.

FX-7 matters here. With no git repository there is no way to tell looking from editing, so
the reminder should not fire at all rather than fire wrongly.
**PASS, after the git check is added.**

### UC-16 Two agents writing at the same time

**Trigger.** Two clients work in one repository at once.

**Scenario.** Both write a record in the same second.

**Accepted when**
- Two files exist, both readable.
- Neither write is lost.
- No file is corrupted.
- Regenerating the index afterwards produces a complete index.

**Fixture.** FX-6

**Sanity check.** ULID names make creation safe. Finding F3 covers the index, which is the
only shared file, and moves its generation to an explicit command.
**PASS, after the index change.**

### UC-18 Install into a given agent

**Trigger.** A user runs the installer.

**Scenario.** `npx niro-memory install` on a machine with two agents present.

**Accepted when**
- Each detected agent gets its config written in that agent's own format.
- A rule file is written for each.
- `niro-memory/local/` and `niro-memory/traces/` are added to `.gitignore`.
- Running it twice changes nothing the second time.
- An unknown agent gets the universal setup rather than an error.

**Fixture.** Temporary directories with each agent's config layout.

**Sanity check.** Design 12.6. All of it is file writing. The idempotence requirement is the
one people forget, so it is written into the acceptance criteria.
**PASS.**

### UC-19 A record written by one agent works in another

**Trigger.** Two different agents, one repository, months apart.

**Scenario.** Agent A writes a record. Agent B later recalls it, finds it drifted, and
repairs it.

**Accepted when**
- Agent B reads the record with no adapter-specific handling.
- The repair from B is indistinguishable in the file from a repair by A.
- No field written by either adapter is unknown to the other.

**Fixture.** FX-1, FX-2

**Sanity check.** This is the contract in design 12.1 and it is the single most important
test in the suite. It is also the reason the core test suite must run identically for every
adapter.
**PASS.**

### UC-21 Two languages, one symbol name

**Trigger.** A repository with several languages.

**Scenario.** FX-3 defines something called `parse` in Java, Python, TypeScript and Go.

**Accepted when**
- Records anchored to each one are distinguishable.
- `recall` on the Java file never returns the Go record.

**Fixture.** FX-3

**Sanity check.** The file is part of every anchor, so recall by file is always correct. Two
records could still share a canonical name, which is design open question 6.

For the first release, the file field keeps this correct in practice. The question only
becomes real when the server index joins across repositories.
**PASS for now. Open question stays open.**

---

## F. Starting from empty

### UC-17 Import history so day one is not empty

**Trigger.** First run in an existing repository.

**Scenario.** The importer reads the git log and writes draft records.

**Accepted when**
- Records are created as `derived` and land in the shared tier only if their commit verifies.
- Commits with a one-line message and nothing else produce no record.
- Issue references in messages become evidence entries.
- The importer never calls the network.
- Running it twice does not double the records.
- Trailers are stripped and merges skipped before any model call.
- A commit containing several decisions produces several records.

**Fixture.** FX-4

**Sanity check.** Design section 14 covers this and it is the highest risk item in the
release, because the quality bar is unproven. A bad importer floods the store on day one,
which is the exact failure the quality bar exists to prevent.

The importer ships behind a flag. Before it goes on by default it runs against FX-4 and a
human judges a sample, and a clear majority must be worth keeping.
**PASS, with the flag.**

### UC-23 Bootstrap coupling records with no model at all

**Trigger.** First run in an existing repository.

**Scenario.** Three files in FX-4 change together in most commits that touch any of them.

**Accepted when**
- A `coupling` record is produced for the group.
- No provider is configured and none is needed.
- Nothing leaves the machine.
- Pairs that co-occur only once or twice produce nothing.
- A class paired with its own test class produces nothing, because that is readable off the
  naming convention.
- A pair where both files are tests produces nothing.

**Fixture.** FX-4

**Sanity check.** This is counting over the commit log. Design 14.1 puts it in tier A
precisely because it is deterministic, and deterministic work stays plain code.
It is also the cheapest useful thing the importer does, so it runs for everybody.
**PASS.**

### UC-24 Turn a revert into a rejected alternative

**Trigger.** The history contains a revert.

**Scenario.** A commit adds a cache, and a later commit reverts it.

**Accepted when**
- The pair is detected mechanically, not by a model.
- A `rejected-alternative` record is produced anchored to the affected files.
- Both commits appear as evidence.
- With no provider configured, the record is still produced with the commit messages as its
  body rather than an explanation.

**Fixture.** FX-4

**Sanity check.** Finding the revert is mechanical. Explaining why it was reverted is
semantic, so the body improves with a model and the record still exists without one. This is
the most valuable record type in the taxonomy and history is the only place it is written
down.
**PASS.**

### UC-25 Nothing leaves the machine unless it was asked for

**Trigger.** The importer runs.

**Scenario.** A user runs the importer with a hosted provider configured.

**Accepted when**
- With no provider, nothing is sent anywhere.
- With a provider, commit messages and paths are sent. File contents are not.
- Diffs are sent only when tier C is explicitly turned on for that run.
- `--dry-run` prints what would be sent, with counts and a sample, and sends nothing.
- Redaction runs on outbound content as well as on records being written.

**Fixture.** FX-4, FX-5

**Sanity check.** Design 13.4 sets the three levels. The test that matters is a network
capture asserting that no file content appears in any request at level 1. That test must be
in the suite, not a promise in a document.
**PASS.**

### UC-26 Everything still works with no provider configured

**Trigger.** A user installs the package and never configures a model.

**Scenario.** They record, recall, ask why, and run the importer.

**Accepted when**
- All four tools work normally.
- Merging falls back to exact matching.
- The importer runs tier A and says clearly that tiers B and C were skipped.
- No command fails, and no command silently produces less without saying so.

**Fixture.** FX-1, FX-4

**Sanity check.** Design 13.2 makes the model optional. The risk here is silent degradation,
so the acceptance criteria require the importer to say what it skipped rather than just
producing less.
**PASS.**

### UC-22 Work in a directory with no git history

**Trigger.** The tool is used outside a repository.

**Scenario.** FX-7 has no `.git`.

**Accepted when**
- Records can still be written and read.
- Anchors carry no commit, and that is not an error.
- Drift marking is disabled rather than broken.
- The obligation reminder is disabled, per UC-06.
- No command crashes.

**Fixture.** FX-7

**Sanity check.** The design assumes git throughout without ever saying it is required. It is
not required for the core value, and saying so explicitly avoids a class of crashes.
**PASS, after the assumption is written down.**

---

## Summary

Twenty-six use cases. Twenty-one pass against the design as written. Five needed a change:

1. The obligation reminder checks the working tree before it fires.
2. Merging uses an LLM, filtered by anchor and cached, with exact matching as the fallback.
3. The index is generated by a command, not on every write.
4. Evidence is verified before a record is promoted.
5. Honest answers are encouraged and cannot be guaranteed. Written down as a known limit.

Three smaller additions came out of it too: a deleted file leaves a record with no anchor
rather than deleting it, git is optional throughout, and `history` moved into the release
scope to match the tool list.

Nothing here needs a code parser. Nothing needs a network call unless the user configures a
provider, and the local model option means even that can stay on the machine.
