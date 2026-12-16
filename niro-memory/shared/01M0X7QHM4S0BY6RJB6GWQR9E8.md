---
id: 01M0X7QHM4S0BY6RJB6GWQR9E8
type: rejected-alternative
scope: repo
status: active
tier: shared
provenance: stated
quote: i don't thnk coupling is useful simply because the same knowledge can be derived from graph
created: 2026-08-25T19:53:05.399Z
anchors:
  - repo: niro-memory
    file: src/import/signals.ts
    kind: file
    excerpt: Reverts, and nothing else.
    commit: 60341e361553fd495f17b814bec513905098fa2b
  - repo: niro-memory
    file: src/import/run.ts
    kind: file
    commit: 60341e361553fd495f17b814bec513905098fa2b
evidence:
  - doc: docs/usecases/simulation-bootstrap-importer.md
    verified: true
signals:
  survival: 0
  corroboration: 0
  retrieval: 0
  contradiction: 0
revisions:
  - at: 2026-08-25T19:53:05.399Z
    kind: created
    by: agent
---

Co-change coupling was built into the importer, measured, shipped, and then removed. Do not add it back without a new argument.

What it did: counted the git log for files that always change together, filtered out pairs where one file was a test or was generated from the other, and wrote a coupling record for what survived. It produced 14 records for ai-orchestrator from 741 commits and 6 for niro-cli from 159.

Why it was removed: the same connections are derivable from a code graph, so the records failed this project's own bar of recording only what you cannot read off the code. Reviewing the 14 by hand, roughly 5 were non-obvious and the rest were a controller next to the service it calls, or two adjacent names in one directory. A one-in-three hit rate is not good enough for something committed into a repository and put in front of agents.

Rejected argument, mine, and it was wrong: that the value was the pairs a graph cannot see, two files that never call each other yet always move together. I never queried the graph before making that argument, on any pair, while the graph was connected in the same session.

What would change this: evidence that co-change finds connections a graph genuinely misses, produced by running both over the same repository and comparing. Without that comparison the feature has no case.

Kept deliberately: the coupling record TYPE stays in the taxonomy. A coupling somebody learned and explained is worth recording, because it carries a reason. What was removed is inferring one from commit counts, which carries none.
