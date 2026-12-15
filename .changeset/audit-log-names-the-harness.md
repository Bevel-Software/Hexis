---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-shared": minor
"@bevel-software/platform-core-frontend": minor
---

The Audit log records which client (harness) made each recorded agent call. The /mcp route and the REST tool route take the client of a call only from its own request: a valid X-Bevel-Client header, then a User-Agent that starts with claude-code/, codex-mcp-client/ or opencode/, or is exactly Claude-User (a Claude custom connector), else none. Each event stores the client name and version. A principal keeps its last reported client, resolved to one write per request with the header first, then the clientInfo of an initialize, then a known User-Agent, and the Audit log shows it as the principal's "last seen with"; it is never copied into an event. The client value is usage data only: an invalid header is ignored, not refused, and no access decision, tool surface or rate limit reads it. Event client values are deleted with the event by the retention prune; the principal's last client stays until the principal row is deleted. Both are self-reported free text. The client name map, its display function, the header, clientInfo and User-Agent parsers move into the shared package, where the frontend reads them; the shared package now allows Node 24.

The Audit log page shows the harness on each event row, with Unknown client for events recorded before this release or with no client named by the request. A direct connection from a harness without a known User-Agent shows its harness only on the connection row. The event list gains a harness filter next to the type filter, and each connection row shows Last seen with the harness it last reported. No agent-facing change: no tool, argument or refusal changes.
