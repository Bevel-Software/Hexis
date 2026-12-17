---
"@bevel-software/platform-core-backend": patch
---

A rebase that a restart cut off no longer blocks every later sync. A rebase stopped mid-way leaves a `rebase-merge/` or `rebase-apply/` folder in the clone, and from then on every rebase of that clone fails with "already a rebase-merge directory". Before each rebase, and once at boot, Hexis looks for such a folder that no git process runs any more (it did not change within the git deadline plus one minute): the autostash is kept as the named stash "hexis: autostash of an interrupted rebase", a detached HEAD gets `rebase --abort`, the folder is removed and a warning is logged. A younger folder is left alone, because during a redeploy the outgoing container may still run that rebase.
