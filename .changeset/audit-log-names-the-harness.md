---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-shared": minor
"@bevel-software/platform-core-frontend": minor
---

The Audit log records which harness made each agent call. Each event row shows the harness name and version, or "Unknown client" when the request named none. Events recorded before this release also show "Unknown client": they are not backfilled. The event list gains a harness filter beside the type filter. Each connection row shows "Last seen with" the harness it last reported, and keeps it after a revoke.

The harness is what the client reports about itself, and the Audit log uses it for display only. No access decision, tool surface or rate limit reads it. An event keeps its harness until the retention prune deletes the event. A principal keeps its last reported harness until its row is deleted.
