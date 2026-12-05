---
'@bevel-software/platform-core-backend': minor
---

A draft that has no checkout is proposed, updated from its target, and has files declined from its change request, with no checkout made. Opening a change request from such a draft no longer merges the target into it: the merge is only tried, and a draft that conflicts is refused with `change-request-conflicts` as before. Updating it from the target merges in the shared repository (`git merge-tree --write-tree`, git 2.38 or later) and publishes the merge only onto the tip it was made on; a draft that moved meanwhile is answered 409 `branch-busy` with nothing merged. Declining a file and restoring `roles.yaml` on apply are commits made the same way.
