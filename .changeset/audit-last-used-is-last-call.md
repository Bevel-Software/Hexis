---
'@bevel-software/platform-core-backend': patch
'@bevel-software/platform-core-frontend': patch
---

The Audit log's Last used is the agent's last call; connecting or listing tools no longer counts. A key or connection with no call on record now says "No calls on record" instead of "never" (Audit log) or "Never used" (External agent access): calls older than the retention window are pruned, so it may have been used before.
