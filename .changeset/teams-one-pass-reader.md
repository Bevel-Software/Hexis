---
"@bevel-software/platform-core-backend": patch
---

The teams answer resolves everyone and every group in one pass. `IAccessControl` gains `readersByGroup(workspaceId, groups, relativePaths)`, which answers what the org-wide principal and each existing group can read over one rules read and one own-entries read per path, and gives the event loop back between chunks of probes so a large answer does not stall other requests. `GET /api/teams` uses it instead of one group lookup after another; its answer is unchanged. Each verdict equals the single-group call's, and a group that no longer exists stays absent from the answer.
