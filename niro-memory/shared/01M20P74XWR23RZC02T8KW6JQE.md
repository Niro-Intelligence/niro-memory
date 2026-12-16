---
id: 01M20P74XWR23RZC02T8KW6JQE
type: decision
scope: repo
status: active
tier: shared
provenance: derived
created: 2026-09-08T14:19:41.877Z
anchors:
  - repo: niro-memory
    file: docs/design.md
    kind: file
    excerpt: above all the last assistant message, which measured as the most valuable part of the query
    commit: 01ce3b4dcd4e4880081c079f9cc78020b940833a
  - repo: niro-memory
    file: src/tools/recall.ts
    kind: file
    commit: 01ce3b4dcd4e4880081c079f9cc78020b940833a
evidence:
  - doc: docs/usecases/recall-during-discussion.md
    verified: true
signals:
  survival: 0
  corroboration: 0
  retrieval: 0
  contradiction: 0
revisions:
  - at: 2026-09-08T14:19:41.877Z
    kind: created
    by: agent
---

The query for recall by objective is the last assistant message plus the current user prompt, never the prompt alone. Measured on 174 real cases from Claude Code transcripts on the first machine (the user's own prompt before each record or misstep was written, corpus 197 documents): keyword retrieval put the target entry in the top three for 84 of 174 (48%) with the prompt alone, 79 (45%) with the previous prompt added, and 101 (58%) with the assistant message added; an entry from the same piece of work reached the top three in 68%, 68% and 78% respectively. The reason is that real prompts are often "done, can you check?" or "okay, so what is your recommendation?", which name no topic, while the assistant message they answer does. Rejected: the prompt alone, and the previous user prompt as the extra context, because neither moved the numbers. Consequence for the hook: the current prompt comes from the hook input and the last assistant message from the transcript file, which can lag the current turn, so the assistant message may occasionally be one turn old.
