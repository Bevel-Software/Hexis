---
'@bevel-software/platform-core-backend': patch
---

Under many concurrent writes, reads no longer slow down after each commit. A commit made on a branch was reported to the access service as a change that might not be committed yet, so for up to ten seconds every access check on that branch re-read the branch's files from disk. A commit is now reported as committed, and access checks keep answering from the commit.
