---
id: 01MA54TTQ38PA01KET39YBENT1
type: decision
scope: file
status: active
tier: shared
provenance: derived
created: 2026-12-18T17:57:39.145Z
anchors:
  - repo: niro-memory
    file: scripts/check-release.mjs
    kind: file
    commit: 8c7d97691c3c980c59f344387f2c4f784d282627
  - repo: niro-memory
    file: .github/workflows/test.yml
    kind: file
    excerpt: node scripts/check-release.mjs
    commit: 8c7d97691c3c980c59f344387f2c4f784d282627
evidence:
  - commit: 8c7d976
    verified: true
  - test: test/cli/plugin.test.ts#releaseRule_distChangesOnlyTogetherWithANewVersion
    verified: true
  - doc: docs/design.md
    verified: true
signals:
  survival: 0
  corroboration: 0
  retrieval: 0
  contradiction: 0
revisions:
  - at: 2026-12-18T17:57:39.145Z
    kind: created
    by: agent
---

dist/ changes only in a release, the commit where package.json gets a new version. The Claude Code marketplace installs dist/ straight from the default branch, so an ordinary merge that rebuilt dist/ would reach plugin users under an unchanged version. The maintainer chose this over making every change a release, which would need a version bump and an npm publish per merge and make pull requests conflict on the 1.8 MB bundle; the maintainer answered 'yes b' to that question. How it is checked: scripts/check-release.mjs needs no base commit. It finds the last release along first parents, fails when dist/ differs from that release's, fails when that release is not higher than every earlier one, and checks that the release's dist/ is what its own source builds, from every later commit too, in a temporary worktree. A first version measured each push only from the previous one; review showed a broken commit was then forgotten at the next push and a version could go down, so that design was rejected. Cost accepted: a fix on main reaches plugin users only at the next release.
