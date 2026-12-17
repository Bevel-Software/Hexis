---
'@bevel-software/platform-core-backend': patch
---

Opening a change request to read it no longer waits for the merges running at the same time. Its file list, its fork point and what moved on the target were each read in a turn of its own at the target's workspace, which a merge holds through its push. They are reads of commits, which do not change, and now take no turn. The same holds for an applied request and for a file as it was before the request. A read asked for as `fresh` fetches the branches itself and still takes one turn, to find their commits.
