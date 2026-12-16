---
id: 01M20MXPXHAERQ27KW86T4P94H
type: constraint
scope: repo
status: active
tier: shared
provenance: stated
quote: I don't think we need to refer to memory only when someone says yes, fix it.. but the memories need to be recalled when the active discussions are happening so that any past brainstormings  and decisions are brought in the context.
created: 2026-09-08T13:57:04.041Z
anchors:
  - repo: niro-memory
    file: src/tools/recall.ts
    kind: file
    excerpt: "recall: what is known about this code, asked before an edit."
    commit: 01ce3b4dcd4e4880081c079f9cc78020b940833a
  - repo: niro-memory
    file: docs/design.md
    kind: file
    excerpt: Applied honestly, that puts an LLM in exactly two places.
    commit: 01ce3b4dcd4e4880081c079f9cc78020b940833a
evidence:
  - doc: docs/design.md#13-where-an-llm-is-used-and-where-it-is-not
    verified: true
signals:
  survival: 0
  corroboration: 0
  retrieval: 0
  contradiction: 0
revisions:
  - at: 2026-09-08T13:57:04.041Z
    kind: created
    by: agent
---

Recall must fire during discussion, not only before an edit. The user set this after seeing that Claude Code transcripts held 8 recall calls and 2 why calls against 200 writes, and that the pre-edit hook proposed as the fix would only ever look up records by the file being edited. The requirement is that when a topic comes up in conversation, whether a design question, a brainstorm or a task, the records and missteps about that topic are put in front of the agent at that moment, so that earlier brainstorms and decisions are in context before anyone proposes something already tried. Rejected: treating recall as an edit-time concern only, keyed by file path. It cannot find a record anchored elsewhere (the co-change coupling record 01M0X7QHM4S0BY6RJB6GWQR9E8 is anchored to two importer files and would never surface for a task that creates a new file), and it never fires in a conversation that has not reached an edit. Consequence: retrieval has two halves. By place (file or symbol, exact, no model) at edit time, and by objective (the conversation matched semantically against record bodies and missteps) on every user message. The second half needs embeddings, which is a third use of a model and requires changing docs/design.md section 13 first; it must stay optional with a local-only provider, and place retrieval must keep working with no model at all.
