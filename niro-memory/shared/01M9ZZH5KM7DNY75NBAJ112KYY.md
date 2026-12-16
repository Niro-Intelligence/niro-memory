---
id: 01M9ZZH5KM7DNY75NBAJ112KYY
type: decision
scope: file
status: active
tier: shared
provenance: stated
quote: 1. a; 2. yes for your recommendation 3. yes 4. run tests with npx -p node@22
created: 2026-12-16T17:48:47.597Z
anchors:
  - repo: niro-memory
    file: src/cli.ts
    kind: block
    excerpt: "case 'install': {"
    commit: c1b3a00aeb91709dc53734e96bb2d51d627c90ee
signals:
  survival: 0
  corroboration: 0
  retrieval: 0
  contradiction: 0
revisions:
  - at: 2026-12-16T17:48:47.597Z
    kind: created
    by: agent
---

The niro-memory install wizard writes other MCP clients' config files itself, keeping a backup of each file first, reversing the earlier stance that it only prints the registration command because "the client owns that file". Niraj chose this on 2026-12-16 over printing commands only, because a wizard exists so the user does not copy things by hand. The client list and the arrow-key multi-select picker are copied from niro-cli (src/mcp/setup.js CLIENTS, src/lib/choose.js) rather than shared through a new package, because niro-memory is TypeScript with almost no dependencies; the duplicate is to be noted in TODO. Clients other than Claude Code get the MCP tools only, and the wizard says that automatic hints need an adapter that only Claude Code has.
