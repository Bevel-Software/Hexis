---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-shared": minor
---

Large knowledge bases open faster.

- The file tree of a default branch is read with one query per space, whatever the number of folders, and without loading any page text. Before, it took several queries per folder.
- The first draft opened after a restart is read with a handful of git processes. Before, it took one per folder.
- Viewing a change request reads the diffs of 50 files at a time, reuses a fetch of the last 30 seconds, and does no diff work again while neither branch has moved. A commit pushed straight to the git host can take up to 30 seconds to show. Approving, merging and updating still fetch first.

For a distribution: `INodeStore` has a new method, `outlineUnder`, and `IGitService.resolvePrShas` takes an optional `{ fetch }`.
