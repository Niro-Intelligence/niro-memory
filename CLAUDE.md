# CLAUDE.md

Guidance for Claude Code working in this repository.

## What this is

`@niroai/memory`. An MCP server that records why code is the way it is, anchors those reasons
to the code, keeps them anchored as the code changes, and hands them back when they matter.

Open source, and the open half of an open-core design. The index that joins records to a code
graph across many repositories is a Niro concern and does not live here.

**Read `docs/design.md` before changing anything.** Section 3 is a worked example that takes
ten minutes and explains the whole system. `docs/usecases/v1-first-release.md` holds the
acceptance criteria that changes are measured against.

## Stack and commands

TypeScript, ESM, Node 18 as the supported baseline. No native modules, so users never need a
build step.

```bash
npm install
npm run build          # tsc type-check, then bundle into dist/cli.js (committed only in a release; see README)
npm run typecheck      # tsc --noEmit
npm test               # node --test, the built-in runner
node --test test/record/validator.test.ts   # one file
```

The test runner is `node:test` on purpose. Adding a test framework would be a dependency
decision, and this project has almost none.

**Source must be erasable TypeScript.** Tests run straight off `src/` under Node's type
stripping, with no build step, and stripping only removes types. So no parameter properties
(`constructor(private x: string)`), no `enum`, no `namespace`, no decorators. Write the field
and assign it. Found the hard way when a parameter property broke every test in one file.

## Invariants

These are the things that must not change without an explicit decision written down.

**The record is the contract.** Schema, required fields, canonical name rules, promotion rules,
drift rules and ranking are identical everywhere. A record written by one agent in March must
be readable and repairable by a different agent in September. Adapters may change how a field
gets filled. An adapter may never change whether a field is required.

**Degrade, never lose.** A symbol that disappears falls back to its file. A record that cannot
be verified is returned with a warning, never hidden. Half broken knowledge beats silence.

**Records are append only.** A change appends a revision. A replacement writes a new record and
marks the old one superseded. Nothing is edited in place and nothing is deleted.

**No code parser.** Symbol identity is written by the agent under the rules in design section 7
and checked with string handling and a text search. A code graph is an optional accelerator.

**Git is optional.** Records, recall and answers work in a plain directory. Drift marking and
obligation reminders need git and switch off cleanly without it.

**A model is optional.** It is used in exactly two places, both named in design section 13.
Everything else is deterministic. Never add a third without changing that section first.

**Record only what you cannot read off the code.** A store full of "refactored for clarity" is
worse than an empty one, because it poisons every search.

## Layout

```
src/
  record/    schema, validator, normaliser, redaction
  store/     file backend, tiers, revisions, index generation
  anchor/    resolution, verification, drift
  tools/     the MCP tool surface
  adapters/  per-agent capture triggers
  cli/       install, import, index
test/
  fixtures/  synthetic repositories only, never real user data
docs/
```

## Anti-patterns

| Do not | Why |
|---|---|
| Add a code parser or tree-sitter | Environment independence is the reason this installs anywhere |
| Make a model or a network call required | The install-and-go story is the adoption path |
| Edit or delete a record in place | Breaks the history that answers "how did we get here" |
| Use MCP sampling, elicitation, prompts, resources or roots | Support across clients is too uneven |
| Name a specific agent in a tool description or in output | The core knows nothing about any one agent |
| Return embedded resources or exotic content types | Plain text and Markdown only |
| Commit anything from the local tier | It is private to one developer by design |
| Use string similarity to decide whether two records mean the same thing | Semantic judgement goes to a model, per design 13.1 |

## Tests

Fixtures are synthetic and live in `test/fixtures/`. Never use real repository data.

Every test carries a comment saying which real workflow it defends, so a reader knows what
breaks in the product if it goes red.

The most important test in the suite is cross-adapter interchange: a record written by one
adapter must be read and repaired by another with no adapter-specific handling. See UC-19.
