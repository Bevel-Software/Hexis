---
'@bevel-software/platform-mcp-core': patch
'@bevel-software/platform-core-backend': patch
---

A tool call inside `call_tool_chain` may now run for the time its chain has left, instead of being cut at 30 seconds whatever the chain's `timeout` allowed. This holds for tools on the `http` protocol, which includes every knowledge-base tool; tools on other protocols (a connected MCP server, `sse`, `streamable_http`) keep their own limits. A call that runs out of that time fails with a message that names the call as the chain wrote it (for example `KNOWLEDGE_BASE.read_file`), says how long it was allowed, and suggests asking the tool for less per call or raising `timeout`; its request is closed, as when any caller goes away. A call made outside a chain keeps its 30-second limit and its message. The `timeout` argument is now described as bounding the whole chain and every tool call inside it.
