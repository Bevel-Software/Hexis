---
'@bevel-software/platform-core-frontend': minor
---

A file's own page, and a skill's page, now show a proposal the viewer already approved as "Approved by you", with Undo, as the request dialog does, instead of "Waiting on you" with a fresh Approve. The box reads the request's per-file approvals when the page opens, after the request dialog closes, and from the server's answer to an approval or an Undo. A file somebody else approved reads "Approved". An approved file offers Apply, which applies the request once no other file waits. `useApplyChangeRequest` no longer returns `waitingOn`; it reports the approvals it read through a new `onApprovals` option, and `useFileApprovals` is exported for pages that show the boxes.
