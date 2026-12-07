---
'@bevel-software/platform-mcp-core': patch
'@bevel-software/hexis-mcp': patch
---

Every tool an agent is shown now says all three effect hints outright: `readOnlyHint`, `destructiveHint` and `openWorldHint`, each a boolean, on the hosted MCP endpoint and in `hexis-mcp`. ChatGPT's plugin review asks for all three on every tool and Claude's connector review asks for `destructiveHint` on every tool that writes. The values are MCP's own defaults made explicit: a tool that is not read-only is destructive, and only the platform's own read-only tools are closed-world. Read-only hints, and an admin's override of one, are unchanged.
