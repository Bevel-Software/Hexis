---
"@bevel-software/platform-core-backend": patch
---

A failed write batch leaves nothing behind. The discard now judges each path against the last commit instead of the index: a path the commit holds is reset to it, a path staged but never committed is unstaged and its bytes stay, an untracked path is removed. The batch itself removes the files it created, so a failed commit does not leave half a batch staged or on disk. The next commit then records no deletions of files the failed batch made.
