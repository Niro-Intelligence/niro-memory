---
id: 01MA542QP2B9KGCBVYZV47E7DP
type: decision
scope: file
status: superseded
tier: shared
provenance: derived
created: 2026-12-18T17:44:29.612Z
anchors:
  - repo: niro-memory
    file: scripts/check-release.mjs
    kind: file
    commit: 4624a77dfbd5df344c32f536f040af530ef371d5
  - repo: niro-memory
    file: .github/workflows/test.yml
    kind: file
    excerpt: dist/ changes only in a release
    commit: 4624a77dfbd5df344c32f536f040af530ef371d5
evidence:
  - commit: 4624a77
    verified: true
  - test: test/cli/plugin.test.ts#releaseRule_distChangesOnlyTogetherWithANewVersion
    verified: true
  - doc: docs/design.md
    verified: true
superseded_by:
  - 01MA54TTQ38PA01KET39YBENT1
signals:
  survival: 0
  corroboration: 0
  retrieval: 0
  contradiction: 0
revisions:
  - at: 2026-12-18T17:44:29.612Z
    kind: created
    by: agent
  - at: 2026-12-18T17:57:39.355Z
    kind: superseded
    by: agent
    to: 01MA54TTQ38PA01KET39YBENT1
    note: The check described here was replaced after review by one that needs no base commit.
---

dist/ changes only in a release. The Claude Code marketplace installs dist/ straight from the default branch, so an ordinary merge that rebuilt dist/ would reach new plugin users under an unchanged version, and two people on 0.0.1 could run different code. The maintainer was offered two options: (a) every change is a release, with CI failing when dist/ changes without a new version; (b) dist/ changes only when npm version makes a release, and CI fails any commit range that changes dist/ without a new version, or changes the version without dist/ matching a fresh build. The maintainer chose (b), answering 'yes b' to that question (too short to store as a stated quote). Rejected (a) because every merge would need a version bump and an npm publish, and pull requests would conflict on the 1.8 MB bundle. Cost accepted: a fix on main reaches plugin users only at the next release.
