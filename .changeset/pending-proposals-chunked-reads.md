---
'@bevel-software/platform-core-backend': patch
---

The review shelves that list the files a change request proposes read those files a few at a time instead of one after another. Each read waits on git, so a shelf of many proposals used to wait for every read in sequence; the reads now run in small groups, and the shelf answers sooner when several proposals are open. What the shelves show, and the order they show it in, does not change.
