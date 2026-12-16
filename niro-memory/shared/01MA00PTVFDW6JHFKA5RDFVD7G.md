---
id: 01MA00PTVFDW6JHFKA5RDFVD7G
type: decision
scope: repo
status: active
tier: shared
provenance: stated
quote: "1 (a); 2 yes detect. 3. (a) 4. yes;  very important: this code is going to be open so the quality and security has to be of top quality in all the aspects."
created: 2026-12-16T18:09:21.754Z
anchors:
  - repo: niro-memory
    file: src/cli/install.ts
    kind: file
    commit: c1b3a00aeb91709dc53734e96bb2d51d627c90ee
  - repo: niro-memory
    file: src/cli/clients.ts
    kind: file
    commit: c1b3a00aeb91709dc53734e96bb2d51d627c90ee
signals:
  survival: 0
  corroboration: 0
  retrieval: 0
  contradiction: 0
revisions:
  - at: 2026-12-16T18:09:21.754Z
    kind: created
    by: agent
---

For the open source release of niro-memory, Niraj chose on 2026-12-16: tests run in GitHub Actions on Linux, macOS and Windows; the install wizard detects which AI clients are on the machine and ticks them by default; when install runs from npx, it copies the package into a stable folder under ~/.niro-memory and points hooks and client entries there, so cleaning npx's cache never breaks them (rejected: hooks that call npx on every prompt, because of start-up time against the 2 second hook limit); and the README Quick start describes the wizard. The stated bar is that open code must be of top quality and security in every aspect, so each change gets an independent review and security-relevant defaults (pinned CI actions, least privilege, private file modes) are not optional.
