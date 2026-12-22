---
"@bevel-software/platform-core-frontend": minor
---

The branch list no longer polls every 30 seconds. The status and the branch list are read on mount, when the tab becomes visible or the window gets focus after 30 seconds or more, when the branch picker opens, and on pushed events that move the remote state (a commit on the current branch, a merged change request, a recovered sync, or a resync). A hidden tab sends nothing and refreshes once when it shows. After its initial load, an otherwise untouched tab sends no periodic branch requests.
