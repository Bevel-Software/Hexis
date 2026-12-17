---
'@bevel-software/platform-shared': minor
'@bevel-software/platform-core-backend': minor
---

Merging and listing change requests no longer slow down with the number of open ones. After each merge, every open request was compared with the moved target by a `git diff` of its own, one after another, and the next merge waited for them. They are now compared together by two git processes, without holding up a merge, and a comparison already made is answered while a merge runs. Opening a request asks the database whether one is already open between the two branches, instead of building the whole list.

`IGitService` gains `readChangedPathsTogether(workspaceId, requests)`.
