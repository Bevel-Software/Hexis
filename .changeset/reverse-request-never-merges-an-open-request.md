---
'@bevel-software/platform-core-backend': patch
---

Two branches have one open change request between them at a time, in one direction. While a request from x into y is open, opening one from y into x is refused with `open-change-request-blocks-merge` (409), the answer `merge_branch` and `update_branch` already give, naming the open request. Before, the second request opened, and opening it (or its Update) merged x into y: the open request's unreviewed changes landed on its target, the request showed no changed files and was closed. A refused open merges nothing into the source draft and stores no request; the draft's own saves held in the database are made its commits first, as for any refused open. It holds for a draft with a checkout and for one without.

For a pair that already has requests open in both directions, Update on either is refused with the same answer until one of the two is applied or closed.
