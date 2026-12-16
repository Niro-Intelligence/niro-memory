---
id: 01K3XQ7M2VN8DCFB4RJHW5PZTE
type: decision
scope: repo
status: active
tier: shared
provenance: derived
anchors:
  - repo: niro-memory
    file: package.json
    kind: file
    excerpt: "@modelcontextprotocol/sdk"
evidence:
  - doc: docs/design.md#132-it-is-optional
signals: { survival: 0, corroboration: 0, retrieval: 0, contradiction: 0 }
---

We take @modelcontextprotocol/sdk despite its 97-package install footprint.

The concern was real: the SDK depends on express, hono, cors, jose, eventsource and
express-rate-limit, because it bundles HTTP transports we do not use. 97 packages and
52 MB is heavy for a tool whose pitch is "npx and go".

Measured before deciding. A static import walk from server/mcp.js, server/stdio.js and
server/index.js reaches 16 SDK files and only four external packages: ajv, ajv-formats,
zod and zod-to-json-schema. None of the HTTP stack is on the stdio path. The weight is
install-time only, and npm has no way to install a subset.

Rejected: hand-writing JSON-RPC over stdio to avoid the dependency. Protocol
compatibility across nine different agents is the product promise, and hand-rolling it
to save install weight risks the thing that matters most to fix a cost nobody feels.

Re-check this if we ever add an HTTP transport, because then the stack is genuinely
loaded and the footprint stops being free.
