---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-core-frontend': minor
---

A skill page avoids one workspace request. The skills API answers a current skill read with the workspace its files read from, so the page reads its files there directly and no longer opens a workspace first. A failed read of the skill's main file ends the page's busy state and says why: an access refusal and a broken read get different sentences, and a broken read offers to try again.

Plugin discovery can now walk a checkout a second way: `PluginSource.discoverDeclarations` answers the same discovery as `discover` but stops at the top of every subtree that cannot hold a plugin declaration, so a declaration reader asks the disk for fewer folders.
