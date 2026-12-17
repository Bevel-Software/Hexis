---
"@bevel-software/platform-core-backend": patch
---

A plain move now lands as one commit, "Move <from> to <to>", instead of a delete commit and an update commit. A folder move commits every file under it at both ends in the same commit.
