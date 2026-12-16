# Simulation: bootstrap importer against three real repositories

**Date:** 2026-08-14
**Run against:**

| Repository | Commits | Authors | Substantive bodies | Character |
|---|---|---|---|---|
| `ai-orchestrator` | 619 | 3 | 69% | Agent authored, ADR driven |
| `niro-cli` | 150 | 1 | 88% | Agent authored, richest of the three |
| `java-tree-sitter` | 1750 | 9 | 30% | Upstream open source, human authored, dependabot heavy |
**Method:** the deterministic tiers were actually executed against the real history. Tier B
was simulated by hand-judging a sample of 18 commits. No code from this project existed yet:
this is a historical record from before implementation.

The point of this run was to test the riskiest assumption in the design before building it:
that the importer produces useful records rather than noise.

**Headline:** it works, and two of the design's assumptions were wrong.

---

## S1. Coupling produces garbage without two filters

Tier A coupling was run over the real commit log. Pairs needed at least 4 co-changes and a
confidence of 0.6, where confidence is co-changes divided by the changes of the rarer file.

| Stage | Count |
|---|---|
| Raw candidate pairs | 71 |
| Dropped: one name derivable from the other (`Foo` with `FooTest`) | 23 |
| Dropped: both files are tests | 9 |
| **Records produced** | **39** |

Without the first filter the entire top of the list was a class paired with its own test
class, at confidence 1.00. That is a true coupling and a worthless record, because it is
readable straight off the naming convention. It is exactly what principle 5 exists to stop.

What survives is genuinely non-obvious. Six of the strongest of the 39 were checked by hand.
Each was a cross-package pair that no naming convention predicts, changing together in 5 to 8
commits. (The class names are from a private repository and are not listed.)

**Design change.** The coupling detector drops pairs where one file name is mechanically
derivable from the other, and pairs where both files are tests. Both filters are string work.

One case still leaks through: a production file paired with a *different* class's test. Not
derivable and not test-to-test, so it survives. Low volume, left alone for now.

---

## S2. The hit rate assumption was wrong

Design section 14.5 said this:

> Expect a low hit rate. A run that produces a record for a large share of commits is broken,
> not thorough.

That is wrong, and this repository proves it. Judging a sample of 18 commits by hand:

| Verdict | Count | Example |
|---|---|---|
| Clear yes, a durable reason not readable off the code | 8 | `e4536e2` explains that a label-less `MATCH` cannot use the per-label `repo_id` index, so it becomes an AllNodesScan |
| Marginal | 4 | mostly restate the diff, with a sentence of intent |
| Clear no | 6 | merges, and bodies that are only a `Co-Authored-By` trailer |

That is 44% clear, or 67% including marginal. Extrapolated, this one service yields roughly
270 records.

The reason is that this history is unusually good. Median substantive body is 108 words, and
328 of 619 commits carry more than 50 words of explanation. Much of it is agent-authored,
which is a trend that makes this importer more valuable over time, not less.

**Design change.** Hit rate is a property of the repository, not a constant, so it cannot be
an acceptance criterion. Replace it with precision: sample what the run produced, and require
that a clear majority is worth keeping. A well-documented repository is allowed to produce a
lot.

**Caveat that matters.** `ai-orchestrator` is a best case. The same run should be repeated
against a repository with poor history before the quality bar is settled.

---

## S3. A free pre-filter removes a third of the model calls

| Commits | Count |
|---|---|
| Total | 619 |
| No body at all | 125 |
| Body is only trailers (`Co-Authored-By` and similar) | 68 |
| Merge commits | 48 |
| **Substantive body, worth sending to a model** | **426** |

Stripping trailers and skipping empty bodies and merges cuts model calls by 32% before any
model is involved. Pure string work.

**Design change.** Trailer stripping and the empty and merge skips move into tier A, as a
required pre-filter ahead of tier B.

---

## S4. One commit can hold several decisions

`b121967` reads "Three fixes: 1. ... 2. ... 3. ..." and each one is a separate decision about
a separate symbol.

**Design change.** The importer emits zero or more records per commit, never exactly one.

Related, from the same run: a logical revert can span two commits. One commit reverted the
tests and a second removed the code as a follow-up. Revert detection has to tolerate that
rather than assuming one commit undoes one commit.

---

## S5. Reverts are the highest value signal, confirmed

Six reverts in 619 commits. Every one carries a complete rejected alternative:

```
revert(rebuild): remove mark-and-sweep non-destructive rebuilds — fatally fragile
(a revert backing out the first phase of an architecture decision, after a review found it unsafe)
Revert Problem B: deterministic wrapper-intrinsic base grounding (unsafe)
Revert "fix(http-resolve): key resolution cache by (caller, wrapper) ..."
```

This is the record type that is hardest to get any other way, and history hands it over.

---

## S6. The demonstration nobody planned

While running S5, the importer surfaced a live example of the problem this project exists to
solve. A revert in one repository had pulled out the first phase of an architecture decision,
and its commit body explained why, listing the problems a review had found. The decision
record and the project's guidance file still described the work as proposed and correct, so
an agent reading only the documentation would have rebuilt the same thing with the same
problems. The importer turned that commit body into a single record anchored to the decision
file, with the reasons attached.

That record is worth more than most of what the store will ever hold, and it cost one commit
body to produce. (The commit body itself is from a private repository and is not reproduced.)

---

## Smaller notes for implementation

- Parse `git log` with `-z` null separation. Commit bodies contain newlines and pipes, and a
  naive field split silently corrupts the parse. This happened during the run.
- Coupling confidence should be co-changes divided by the changes of the rarer file. Dividing
  by total commits buries everything.
- Commits touching more than about 12 source files are sweeps and should be excluded from
  coupling, otherwise a single reformat creates hundreds of false pairs.

---

## What this run did not test

- Tier B was hand-judged on 18 commits, not run through a model. The real precision number
  needs an actual run.
- Tier C, diffs, was not exercised at all.
- No symbol-level anchoring was attempted. Every record here is file level.
- Only one repository, and an unusually well-documented one.

---

# Part 2: the other end of the range

`niro-cli` was chosen to test a poorly documented repository. It turned out to be the best
documented of the three, at 88% substantive bodies. `java-tree-sitter` supplied the low end
instead: an upstream open source project, nine authors, mostly human authored.

## S8. The coupling filter was Java shaped and caught nothing in TypeScript

The rule from S1 was "drop pairs where one file name is derivable from the other, such as
`Foo` with `FooTest`". Run against `niro-cli`, it dropped **zero** pairs, because TypeScript
tests are named after the scenario rather than the unit. `release.ts` pairs with
`takeoverRelease.test.ts`, which does not start with `release`.

**Replaced with a simpler and language-agnostic rule: drop any pair where either file is a
test.** A test changing with the code it tests is true and uninteresting by definition.

| Repository | Raw pairs | Dropped, touches a test | Kept |
|---|---|---|---|
| `ai-orchestrator` | 71 | 47 | 24 |
| `niro-cli` | 16 | 9 | 7 |
| `java-tree-sitter` | 37 | 13 | 24 |

This is both simpler and stricter than the two rules it replaces, and it needs no knowledge
of any naming convention.

## S9. Generated files are a third noise class

`java-tree-sitter` exposed something neither of the other repositories could. Its top
coupling results were JNI headers paired with the Java classes they are generated from:

```
50x  ch_usi_si_seart_treesitter_Language  <->  Language
19x  ch_usi_si_seart_treesitter_Node      <->  Node
18x  ai_serenade_treesitter_TreeSitter    <->  TreeSitter
```

A generated file always changes with its source, by construction. It is a perfect coupling
and a worthless record. The same shape appears with protocol buffers, OpenAPI clients,
generated type definitions and snapshots.

**Filter added:** drop a pair when one normalised file stem contains the other as a
substring. That catches all of the above, and checked against the other two repositories it
removed only `EntryPointAnalysis` with `EntryPointAnalysisService`, which is derivable
anyway.

Final counts after all filters: 21, 7 and 15 records.

## S10. The free pre-filter pays most where history is worst

| Repository | Model calls saved by tier A |
|---|---|
| `niro-cli` | 12% |
| `ai-orchestrator` | 32% |
| `java-tree-sitter` | **70%** |

The worse the history, the more the deterministic filter saves. That is the right direction:
the repositories where the model would waste the most money are the ones where it gets called
the least.

## S11. Bot commits are a quarter of a real open source repository

`java-tree-sitter` has 410 bot or dependency commits out of 1750, which is 23%. Subjects like
"Bump maven-surefire-plugin from 3.4.0 to 3.5.0" and "Merge pull request #379 from
dependabot" contain no durable reasoning at all. Neither of the internal repositories has a
single one, so this would have been missed entirely without an external sample.

**Filter added to tier A:** skip commits by bot authors, and skip conventional dependency
subjects.

## S12. Reverts hold up everywhere

| Repository | Reverts | Share |
|---|---|---|
| `ai-orchestrator` | 6 | 1.0% |
| `niro-cli` | 5 | 3.3% |
| `java-tree-sitter` | 10 | 0.6% |

Consistently rare and consistently valuable. From `niro-cli`:

```
Revert "feat(cli): scan file CONTENT for secrets before upload"
revert(mcp): drop the Codex hook, to be rebuilt on safer foundations
revert(mcp): pull the Codex hook from this release
revert(mcp): drop the serve-time hook self-heal
```

The Codex hook was reverted twice. That is exactly the sort of thing an agent would
cheerfully attempt a third time.

## S13. Expected yield varies threefold by repository

Substantive bodies ranged from 30% to 88%. This settles S2 as a measurement rather than an
opinion: hit rate is a property of the repository, and no fixed threshold can be an
acceptance criterion.

For `java-tree-sitter`, the visible sample is dominated by "Indentation changes for
consistency" and dependency bumps, with the occasional real one such as "Strings used to
construct a Query are now retained in the class". That was not hand judged commit by commit,
so treat the low end as observed but not measured.

---

## What is still untested

- Tier B has never been run through an actual model. Both yield figures are hand judgement.
- Tier C, diffs, has not been exercised at all.
- No symbol level anchoring was attempted anywhere. Every record would be file level.
- The low end was estimated from visible samples, not judged commit by commit.

## Verdict

The importer is worth building, and the deterministic tier alone justifies it, since it
produces useful coupling and revert records with no model, no network and no cost.

Four design assumptions were wrong and are corrected: the hit rate bar, the coupling filter,
the missing generated-file class, and the missing bot filter. Three of the four only appeared
because a second and third repository were run, which is a good argument for never trusting a
single sample.

The strongest single result remains S6. It came out of the first repository within ten
minutes, unprompted, and it is a live instance of the exact loss this project exists to
prevent.
