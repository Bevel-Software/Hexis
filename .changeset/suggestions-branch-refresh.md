---
'@bevel-software/platform-core-backend': patch
'@bevel-software/platform-core-frontend': patch
---

A reused suggestions branch is brought up to date before a proposal is written on it. A branch with an open change request is reused for every next proposal, but personal saves land on the default branch directly, so the stale branch did not have them, and a proposal that moved such a file failed with a missing source. Before a proposal reuses a branch, the client now asks the server to merge the default branch into the caller's own suggestions branch, which refuses every other branch. A push refused as non-fast-forward is now read as a leftover branch too, so it gets the same reset a leftover already gets, and a reused branch whose reset is refused is brought up to date instead of being left stale.
