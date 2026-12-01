---
'@bevel-software/platform-core-backend': minor
---

`WorkspaceService.holdsBranch(workspaceId)` answers whether a branch can be worked on here with nothing made for the asking: it has a checkout, or the remote holds it and it is read from the repository with none. A caller handed a workspace id in a request asks it in place of `hasBootstrappedWorkspace`, which is true only for a branch with a checkout and so refuses every draft that has none.
