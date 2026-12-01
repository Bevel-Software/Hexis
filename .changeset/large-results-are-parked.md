---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-mcp-core': minor
---

A connected tool's result that is too large is saved and answered by a reference. When a tool of a connected service (a `.tool` or an MCP server) answers more than 40,000 characters of text, the platform saves the answer whole and hands the agent a short message instead: the reference to read it with `read_file`, a slice at a time, the advice to call the tool again asking for less, and how the result starts. The saved copy is the service's answer unchanged. The platform's own tools, and results that carry a picture, are answered as before.
