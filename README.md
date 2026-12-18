# niro-memory

niro-memory is an MCP server that gives AI coding agents a memory for the reasons behind your
code. When an agent makes a decision that isn't obvious from the code, it writes a short note.
The note stays attached to the function it explains, and the next agent gets it before it
changes that function.

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
![Node 18 or newer](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)
![MCP server](https://img.shields.io/badge/MCP-server-8A2BE2.svg)
![No model required](https://img.shields.io/badge/model-optional-lightgrey.svg)

> **Status:** early, and in regular use. Everything below works today unless it's marked as
> planned. We've run it on our own projects since August 2026, across 16 code folders. Claude
> Code has a dedicated adapter; every other MCP client uses the plain tools.

## Contents

- [A 30 second example](#a-30-second-example)
- [Why this exists](#why-this-exists)
- [Numbers from real use](#numbers-from-real-use)
- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [The tools your agent gets](#the-tools-your-agent-gets)
- [What a note looks like](#what-a-note-looks-like)
- [Features](#features)
- [Frequently asked questions](#frequently-asked-questions)
- [Roadmap](#roadmap)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [Security](#security)
- [Licence](#licence)

## A 30 second example

In March, an agent fixing a payment bug finds out that `chargeCard` must never be retried on a
timeout. The bank sometimes completes the charge after our timeout fires, so a retry charges the
customer twice. Along with the fix, the agent records why:

```
record_decision
  type:   landmine
  anchor: src/payments/charge.ts  ->  chargeCard(Order)
  why:    No retry on timeout. The bank can complete a charge after our timeout fires,
          so a retry double-charges. Rejected: idempotency keys, the bank does not support them.
```

That becomes a Markdown file in the repository and gets committed with the fix.

In September, a different agent in a different session is asked to "make payments more
resilient". As soon as payments come up, niro-memory shows it a one-line hint:

```
[landmine] No retry on timeout. The bank can complete a charge after our... · src/payments/charge.ts::chargeCard · 01JX7Q...
```

When the agent opens `charge.ts` to edit it, it gets the full note first. It leaves `chargeCard`
alone and puts the retry around the read-only balance check instead. You see one line telling
you which note changed what the agent did:

```
[NIRO-MEMORY] Used landmine on chargeCard: kept it without a retry after reading why
```

## Why this exists

Code shows what it does, and git shows when it changed and who changed it. Neither records why,
and neither records what was tried and thrown away, which is usually the most expensive thing to
find out again.

Comments, ADRs and wiki pages try to fill that gap, and they go stale for the same reason: a
person has to write them when the work is finished and they want to move on.

Agents make the problem worse. Each session starts from nothing, works out how the code fits
together, makes its change, and then loses everything it figured out. They also make it
fixable, because an agent can write the note while it's making the decision, and the next agent
can be handed that note without anyone asking for it.

If writing these notes ever turns into a chore for a person, we've got it wrong.

## Numbers from real use

These come from our own team using niro-memory on our own code. That's one team and one kind of
codebase, so treat them as a first sample rather than a benchmark.

### The store

| What | Number | How it was counted |
|---|---|---|
| Notes written | **507** | distinct note ids across 16 stores on one machine, December 2026 |
| Still current | **499** | 7 replaced by a newer note, 1 marked as drifted |
| Most common kinds | 358 decisions, 63 constraints, 41 landmines, 32 rejected alternatives | the `type` field of each note |

### How often it speaks up

Between 10 November and 16 December 2026 the store was looked up **21,645** times
(`niro-memory reads`):

| Moment | Times it ran | Times it showed a note |
|---|---|---|
| On every message to the agent | 13,313 | 2,337 (**18%**) |
| Before every file edit | 8,077 | 183 (**2%**) |
| When the agent asked directly | 255 | 235 (92%) |

On more than four messages out of five it prints nothing. When it does show a note, the hint is
one line of about 44 tokens.

### Whether it changes anything

In the same period, agents reported **24** times that a note changed what they did, across
**22** different notes. 21 of those 24 uses came within 30 minutes of the note being shown as an
unprompted hint. That's a time-window estimate, not proof of cause. The count only includes the
times an agent remembered to report it, so the real number is at least this.

### Keyword search beat embeddings

On 174 real prompts taken from agent sessions, keyword search put the right note in the top
three **58%** of the time. Two local embedding models managed **43%** and **44%** on the same
prompts. The details, and a summary of 30 hand-checked cases, are in
[`docs/usecases/recall-during-discussion.md`](docs/usecases/recall-during-discussion.md).

### The importer finds very little, on purpose

The importer reads git history without a model or a network connection. For now it only looks at
reverts, since a revert is where a rejected idea usually gets written down. On three
repositories, reverts were rare:

```
619 commits   ->   6 reverts
150 commits   ->   5 reverts
1,750 commits ->  10 reverts
```

We'd rather have a few useful notes than a store full of "refactored for clarity".

### Where agents go wrong

The server also keeps a separate log of times an agent stated something as fact and then had to
take it back. It has 1,163 entries so far. The largest group, **589**, is "asserted without
checking", and **164** were only caught because a person corrected the agent. Every entry says
which check would have caught the mistake sooner, so the log doubles as a list of tools worth
building.

## How it works

```
  agent decides something        agent is about to edit           code is renamed or moved
           |                              |                                 |
           v                              v                                 v
   record_decision  ---->  niro-memory/shared/*.md  ---->  note handed back  |
   (why, what was           (Markdown, in your repo,        before the edit   |
    rejected, evidence)      reviewed in pull requests)                       v
                                          ^                       anchor checked, drift
                                          +---------------------- marked and repaired
```

1. **Recording.** When an agent makes a decision that isn't obvious from the code, it writes a
   note with what it decided, why, what it rejected, and the evidence (a commit, a test, an
   incident). Notes are Markdown files in your repository, so they move with branches and show
   up in pull requests.

2. **Anchoring.** Each note points at a file, and usually at a function or class in it. There's
   no code parser. The agent writes the name following published rules, and the server uses a
   plain text search to check the name exists.

3. **Keeping up with changes.** After each commit, a git hook checks the notes on the files that
   commit touched. If the name a note points at no longer appears anywhere in its file, because
   the method was renamed or removed, the note is marked as drifted. The next agent working in
   that file fixes the anchor while it has the code open, and nobody gets interrupted. Because
   the check is a text search, a leftover call or comment with the old name hides the drift, and
   changes that arrive by merge or pull aren't checked. A note whose method is gone still comes
   back for its file, and a lookup that only differs in the parameter list still finds it.

4. **Handing notes back.** Before an agent edits a file, it gets the notes for that file. During
   a conversation, notes that clearly match the topic show up as one-line hints. Agents rarely
   think to look things up on their own, so the notes come to them.

Lookups work across repositories too. Every store written on a machine is listed in
`~/.niro-memory/stores.json`, so a question asked in one project also sees the notes from every
other project on that machine.

## Quick start

You need Node 18 or newer. Pick the way that fits your agent.

### Claude Code: install the plugin

```
/plugin install niro-memory --marketplace Niro-Intelligence/niro-memory
```

If your Claude Code doesn't know `--marketplace`, add the marketplace first:
`/plugin marketplace add Niro-Intelligence/niro-memory`, then `/plugin install niro-memory@niro-memory`.
From a terminal it's `claude plugin marketplace add Niro-Intelligence/niro-memory` and
`claude plugin install niro-memory@niro-memory`.

The plugin brings the tools and the two hooks that show a note without the agent asking: one runs
on every prompt and one before an edit. It's four files (one of them is the whole server, bundled
into a single file), nothing is downloaded when a session starts, and it works offline. To move to a
new release, run `claude plugin update niro-memory@niro-memory`.

GitHub Copilot CLI and VS Code read the same plugin format. We haven't tried them yet; tell us if
it works.

### Gemini CLI and Cursor

```bash
gemini extensions install https://github.com/Niro-Intelligence/niro-memory
```

Cursor reads the plugin manifest in `.cursor-plugin/`. Both get the tools only, for now: their
hooks receive different input from Claude Code's, and nobody has written that adapter yet. We
haven't tested either one ourselves.

### Any client: the install wizard

```bash
npx @niroai/memory install
```

This asks which AI clients should get niro-memory. You can tick more than one. The clients it
finds on your machine (their settings folder exists, or their command is on your PATH) start out
ticked. It knows 14 clients, Codex among them; `install --list` prints them. To skip the question,
name them:

```bash
npx @niroai/memory install --client=codex,cursor
```

For each client you pick, it adds a `niro-memory` entry to that client's MCP settings. Clients
that have their own `mcp add` command (Claude Code, Codex, GitHub Copilot CLI, Factory) are
registered through that command. For the rest it edits the settings file directly: it keeps
everything else in the file, saves a copy of the original next to it the first time
(`<file>.niro-memory.bak`), and leaves a file it can't read alone and tells you what to paste
instead. Running it again changes nothing.

For Claude Code it also adds the two hooks to your user settings, unless the plugin is installed,
for you, in which case it leaves Claude Code alone. If you used the wizard before installing the
plugin, the older hooks keep quiet wherever the plugin is on, so you won't see a note twice; to
tidy up, remove the wizard's entry with `claude mcp remove niro-memory --scope user`. Other clients get the tools
only, for now.

When you run it through `npx`, it first copies the package (one file and its licence notices) to
`~/.niro-memory/app` and points everything at that copy. npm cleans its `npx` cache from time to
time, and hooks that pointed into the cache would stop working without telling you. Don't delete
that folder; if you do, run install again.

### Drift marking: the git hook

Inside a git repository, the wizard also adds a git hook that marks notes whose code has changed
since. The plugins don't touch your repositories, so with a plugin, run this once in each
repository where you want it:

```bash
npx @niroai/memory install-hooks
```

If your repository sets `core.hooksPath` (Husky, for example), no git hook is written, because
that folder is often committed or shared. It prints the two lines to add yourself.

### A client that isn't on the list

Pick "Other" in the wizard and it prints the entry to paste, with the paths on your machine filled
in. It looks like this:

```json
{
  "mcpServers": {
    "niro-memory": {
      "command": "/usr/local/bin/node",
      "args": ["/home/you/.niro-memory/app/node_modules/@niroai/memory/dist/cli.js"]
    }
  }
}
```

Your agent now has the tools below and uses them as part of its normal work. Notes go in
`niro-memory/` at the root of the repository you're working in.

To seed a new store from your git history:

```bash
npx @niroai/memory import --dry-run    # shows what it would write, writes nothing
npx @niroai/memory import              # writes it
```

## The tools your agent gets

| Tool | What it does |
|---|---|
| `record_decision` | Write a note with its anchors, kind, where it came from, and evidence |
| `update_decision` | Add a revision, repair an anchor, or replace a note with a newer one |
| `recall` | The notes for a file or function before editing it, or for a topic during a discussion |
| `why` | Answer a "why is it like this" question, citing the notes it used |
| `history` | Every note ever written about a file or function, including the ones replaced since |
| `note_used` | The agent says which note changed what it did, and you see a one-line receipt |
| `record_misstep` | Log a claim the agent made as fact and then took back |

You won't call these yourself. The agent does.

## What a note looks like

Each note is one Markdown file in `niro-memory/shared/`:

```markdown
---
id: 01JQ4F8ZK3RXQ2M7VYB1TNCEDA
type: landmine
scope: symbol
status: active
tier: shared
provenance: derived
anchors:
  - repo: build-service
    file: src/pipeline/ParseCoordinator.java
    symbol: com.example.pipeline.ParseCoordinator.parseChangedFiles(BuildContext)
    kind: method
    excerpt: "for (Path p : unchangedByMtime) {"
    commit: 7f2a91c
evidence:
  - commit: 7f2a91c
    verified: true
  - test: ParseCoordinatorTest#revertedFileWithOlderMtime_isStillReparsed
    verified: true
---

The second pass over files with an unchanged modified time is NOT redundant.

Checking out an older commit restores a file's original modified time, which can be
older than the last build. So a time check alone never sees the file as changed, and
the reverted content stays in the index.

Rejected: a wider time window. It re-reads the whole repository on a large checkout
and breaks the per-file time budget.
```

Notes are never edited in place. A change adds a revision, so you can see how the reasoning
changed over time.

The kinds of note are `decision`, `constraint`, `landmine` (looks removable but isn't),
`rejected-alternative`, `coupling` (two places that must change together), `assumption` and
`open-question`.

## Features

### Hints during a conversation

On every message, the Claude Code adapter searches all notes and missteps for the words in the
last exchange, and prints at most three one-line hints, each only once per session. A note only
shows up when it clearly stands out from the rest of the store for that message: four standard
deviations above the others, and above a floor set by the store's rarest words. Most of the time
nothing stands out and nothing is printed.

You can see what it would show, and measure how well it does:

```bash
npx @niroai/memory search add a retry to chargeCard   # what the hook would show, with scores
npx @niroai/memory reads                              # how often each lookup ran and showed something
npx @niroai/memory eval --on                          # keep questions locally to build a test set
npx @niroai/memory eval                               # replay them and score the search
```

`eval` is off by default because it stores your own prompts. They never leave your machine.

### Shared and private notes

`niro-memory/shared/` is committed, so the whole team sees it. `niro-memory/local/` is ignored by
git and stays private to you.

A rule decides which folder a note goes in, and you're never asked. Something a person said,
something backed by evidence that checks out (a real commit, test or document), or something
imported from git history goes to shared. A guess from reading the code stays local.

### Starting from an existing project

An empty memory is no help in the first month, and that's when people give up on it. The
importer reads your git history for reverts, which is usually the one place a rejected idea gets
written down. It skips a revert when neither side has a message body. It needs no model, network
or key, and running it twice doesn't create duplicates.

```bash
npx @niroai/memory import --limit=500   # only the most recent 500 commits
```

### A log of agent mistakes

Apart from notes about code, the server logs the times an agent said something confidently and
then had to take it back. Each entry records what was claimed, why it looked true, what was
actually true, what caught it, and what would have caught it sooner.

```bash
npx @niroai/memory missteps          # a summary by kind of mistake and by what caught it
npx @niroai/memory missteps --json   # the raw entries
```

These are kept per user in `~/.niro-memory/missteps/`, never inside a repository, because they
quote both the agent and the person. You can move them with `NIRO_MEMORY_MISSTEPS_DIR`.

### Receipts

Almost everything the server says goes to the agent. When something gets recorded, or a note
changes what the agent does, the agent passes one line on to you:

```
[NIRO-MEMORY] Recorded a landmine on Payments.retryPayment, quoting you
[NIRO-MEMORY] Surfaced a landmine on Payments.retryPayment before it was changed
```

Set `NIRO_MEMORY_RECEIPTS=off` to turn these off.

### Settings

You don't need to configure anything to get started. Four environment variables change the
defaults:

| Variable | What it changes | Default |
|---|---|---|
| `NIRO_MEMORY_HOME` | Where per-user state lives (search index, read log, store list, and the copy of the package that `npx` installs use) | `~/.niro-memory` |
| `NIRO_MEMORY_MISSTEPS_DIR` | Where the misstep log is kept | `~/.niro-memory/missteps` |
| `NIRO_MEMORY_RECEIPTS` | Set to `off` to hide the one-line receipts | on |
| `NIRO_MEMORY_HOOK_LIMIT_MS` | How long a hook may run before it gives up silently | `2000` |

### What leaves your machine

niro-memory makes no network calls and doesn't call a model. The only program it runs is `git`.
Keep two things in mind, though: hints and notes go into your agent's context, so they reach
whatever model your agent uses, and shared notes are committed, so they go wherever you push the
repository.

Before a note is saved, common secrets are stripped out of it: private keys, AWS keys, GitHub,
Slack and OpenAI tokens, JWTs, bearer tokens, and values assigned to names like `password`.

## Frequently asked questions

**How is this different from architecture decision records (ADRs)?**
A person writes an ADR after the fact, about a big decision, and it sits in a folder nobody opens
while editing. An agent writes a note here while it's making the decision, the note is usually
about a single function, and the next agent gets it right before editing that function.

**How is it different from a `CLAUDE.md` or `AGENTS.md` file?**
Those files hold rules for the whole project, and the agent reads them at the start of every
session. A note here is about one place in the code and only shows up when that place is being
changed or discussed. You can have hundreds of them, and they cost nothing until one is relevant.

**Why not just write code comments?**
Comments are fine for explaining what code does. They're a bad fit for what was tried and thrown
away, for reasons that span several files, and for history. And nobody writes them at the end of
a long day.

**Do I need a language model or an API key?**
No. Nothing in niro-memory calls a model today. The design leaves room for an optional model in
three places later, all listed in [design section 13](docs/design.md): judging whether two notes
make the same claim, reading commit messages during import, and embedding notes for search. Each
will stay optional, with today's behaviour as the fallback.

**Does it need git?**
Notes, search and answers work in a plain folder. Drift marking and the importer need git, and
they switch off cleanly without it.

**What happens if the code a note points at is deleted?**
The note falls back to its file. If the file goes too, the note is still returned, with a
warning. A note is never hidden or deleted because its anchor broke.

**Will it fill my repository with noise?**
We've tried hard to stop that. The tool descriptions tell the agent to record only what it can't
read off the code. The importer skips reverts with no explanation at all, since "X was reverted"
is already in `git log`. And in real use the hints stay silent on more than 80% of messages.

**Which agents does it work with?**
Any MCP client can use the tools. Claude Code also has an adapter that shows notes automatically.
There are no adapters yet for Cursor, Cline, Windsurf, Codex CLI, Gemini CLI, Continue, Zed or
Copilot agent mode, and we'd love contributions for any of them.

**Is my data sent anywhere?**
Not by niro-memory. See [What leaves your machine](#what-leaves-your-machine).

## Roadmap

Planned, not built yet:

- `record_trace`: save a walk through the code as a by-product of the agent reading it
- `check_change`: warn when a planned change contradicts a note
- A `niro-memory/config.yml` for per-repository settings, including extra redaction rules
- An optional model, local or hosted, for the three uses in design section 13
- Reading commit messages with a model during import, to find reasons beyond reverts
- Adapters for more agents
- Storage backends beyond plain files
- Plug-in points beyond storage, once real users ask for different things

The full design, including what we've deliberately left out, is in [`docs/design.md`](docs/design.md).

## Documentation

| Document | What it covers |
|---|---|
| [`docs/design.md`](docs/design.md) | The full design: data model, how names are matched, drift, trust, storage, agent support, model use, importing. |
| [`docs/usecases/v1-first-release.md`](docs/usecases/v1-first-release.md) | 26 use cases with fixtures, and a check of each against the design. |
| [`docs/usecases/recall-during-discussion.md`](docs/usecases/recall-during-discussion.md) | How the hints during a discussion were measured, with real cases. |
| [`docs/usecases/simulation-bootstrap-importer.md`](docs/usecases/simulation-bootstrap-importer.md) | The importer tried on three real repositories, and the four assumptions it corrected. |

If you're new, start with section 3 of the design, which follows one scenario over six months.
Some of what it describes is still planned (saved code walks and links to a code graph), so check
the [roadmap](#roadmap) to see what runs today.

## Contributing

Contributions are welcome, and agent adapters are the best place to start. An adapter only
decides when a note gets written or shown in a particular agent. The note itself is the same
everywhere, so an adapter can't damage anyone else's data. If you use an agent every day, you'll
probably write a better adapter for it than we would.

```bash
git clone https://github.com/Niro-Intelligence/niro-memory.git
cd niro-memory
npm install
npm run build        # type-check, then bundle src/ into dist/cli.js
npm run typecheck
npm test             # needs Node 22.6 or newer
```

The published package only needs Node 18. The tests run straight from the TypeScript source using
Node's built-in type stripping, which arrived in Node 22.6.

`dist/` is committed, because the plugins install straight from this repository: it holds the
bundled server and the Claude Code plugin's manifest and hooks, all written by
`scripts/build.mjs`. It only changes in a release, so please leave it out of your pull request.
`npm run build` rewrites it locally, and `git checkout -- dist` puts it back; CI fails a commit
whose `dist/` differs from the last release's. That way everyone on one version runs the same code.

A release is `npm version <new>`: it sets the version in package.json and the plugin manifests,
rebuilds `dist/` and commits the lot, and CI checks that `dist/` matches a fresh build.

Some ground rules:

- No code parser, and no required network or model. That's why it installs anywhere.
- Source has to be plain, erasable TypeScript: no `enum`, no `namespace`, no decorators and no
  constructor parameter properties.
- Test fixtures are synthetic. Never use real user code.
- Every test says which real workflow it protects, so whoever breaks it knows what they broke.
- The note format is the contract. A note written by one agent has to be readable and repairable
  by any other. An adapter can change how a field gets filled, but never whether it's required.

For anything bigger than a small fix, read [`docs/design.md`](docs/design.md) and open an issue
first so we can talk it through.

## Security

Please don't report security problems in a public issue. Use GitHub's private vulnerability
reporting on this repository instead (the **Security** tab, then **Report a vulnerability**).

## Licence

[Apache License 2.0](LICENSE). You can use, change and share it, including commercially.

The licence doesn't give you rights to the Niro name or logo (section 6 of the licence), so a
modified version you distribute shouldn't present itself as Niro's.

| Thing | Value |
|---|---|
| npm package | `@niroai/memory` |
| Command | `niro-memory` |
| Identifier namespace | `com.niro.memory` |
