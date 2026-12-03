---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-mcp-core': minor
---

On the hosted platform, a tool result too large to return is saved in the calling account's own tmp folder. (The local server saves nothing, as before: it answers a truncation notice.) A `call_tool_chain` result over `max_output_size`, and a connected tool's answer over 40,000 characters, used to be saved in one folder shared by the whole deployment, where anyone holding the reference could read it and nothing removed it until the next save. Both are now staged like a chat attachment: in the caller's own folder of the default branch workspace's `tmp/`, read back with `read_file` through a `__tmp__/tool-results/…` ref, whichever branch the read names: a tmp ref that is not in the named branch's `tmp/` is now looked for in the default branch's, in the caller's own folder as before. Only the account that made the call can read it, and it is kept for up to seven days: the hourly tmp sweep removes it. `read_file` slices a saved result in characters, as it slices any file.

Breaking for a distribution: the `__tool_chain_spill__/…` ref, `SpillStore`, `CoreServices.spillStore`, `CoreConfig.spillRoot`, the `SPILL_ROOT` setting and mcp-core's `SpillPort` are gone. `createCallToolChainTool` takes a `ParkPort` where it took the store: pass `core.parkedResults(<the account the agent runs as>)`. `McpProxyOptions.spillStore` is `parkedResults`, and `registerWorkspaceTools` no longer takes the store. The `spills` volume is unused: see UPGRADING.md for removing it and what it still holds.
