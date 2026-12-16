---
id: 01M4X5TT0TC19T6ZW5TXAN9H8V
type: constraint
scope: module
status: active
tier: shared
provenance: stated
quote: at least the shared ones are more specific to code decisions and I would not delete them.
created: 2026-10-14T12:22:42.447Z
anchors:
  - repo: niro-memory
    file: docs/design.md
    kind: block
    excerpt: "### 10.3 Two tiers"
    commit: fb7566f21d568cd013493bda0c809541d44180d0
  - repo: niro-memory
    file: src/store/fileStore.ts
    kind: file
    commit: fb7566f21d568cd013493bda0c809541d44180d0
signals:
  survival: 0
  corroboration: 0
  retrieval: 0
  contradiction: 0
revisions:
  - at: 2026-10-14T12:22:42.447Z
    kind: created
    by: agent
---

Any memory-management feature that expires, fades or prunes notes (for example the GitHub Copilot style of dropping memories unused for 28 days) must never remove shared-tier records. Shared records are code decisions, and the user decided on 2026-10-14 they are kept. Expiry or staleness ideas may apply to local notes or missteps, and even there the design is append only, so the most allowed is marking a note stale or ranking it lower, not deleting it.
