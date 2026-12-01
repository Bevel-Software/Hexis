---
'@bevel-software/platform-core-backend': minor
---

`WorkspaceService.holdsBranch(workspaceId)` returns true when the branch has a checkout, or when the remote holds the branch and it is read from the repository with no checkout. It returns false when the id names no branch, and when the repository cannot say (a fetch that failed). No checkout is made to answer. A caller handed a workspace id in a request can use it in place of `hasBootstrappedWorkspace`, which is true only for a branch with a checkout and so refuses every draft that has none.
