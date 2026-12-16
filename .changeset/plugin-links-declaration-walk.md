---
'@bevel-software/platform-core-backend': patch
---

The plugin link index reads plugin declarations through the pruned declarations-only walk, so building the membership no longer lists the folders that cannot hold a plugin declaration. The links it reports are the ones the full discovery reports.
