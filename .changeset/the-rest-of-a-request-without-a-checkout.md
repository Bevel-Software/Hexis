---
'@bevel-software/platform-core-backend': minor
---

The remaining change-request paths no longer make a checkout of a draft that has none: removing a deleted folder from open requests, `merge_branch` into a draft, `switch_branch`, and access requests, plugin join requests and embed suggestions. `EmbedWorkspacePort` gains an optional `openForReading` and an optional `author` on `writeFile`; a port without them keeps working. On such a draft `IVersionControlService.commitChanges` commits the draft's saves through the bundler, so the commit is named `Update <path>` and not by the summary passed in.
