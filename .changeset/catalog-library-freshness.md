---
"@bevel-software/platform-core-backend": patch
"@bevel-software/platform-core-frontend": patch
---

Freshness fixes around the released catalogs and the Library.

The MCP registry under `configs/mcp/registry.json` decides which MCP servers are approved, so a default-branch change there now drops the catalogs like a change under the skills or plugins roots already did.

An agent's batch write (multiple files, an upload, an unzip, a folder delete) commits as one change outside the per-file save queue, so no event reached an open browser and the Library kept the previous catalog until a manual reload. That batch now announces one `fs-tree-changed`, and the Library watches the default branch's tree for writes under the skills and plugins roots, coalescing a burst of events into one quiet reload.
