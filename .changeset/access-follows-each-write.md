---
"@bevel-software/platform-core-backend": minor
---

Access follows each write. Each branch now has one access model, built once and then updated from the paths a write, a commit or a moved head changed: an ordinary file costs no read of any rule, an `access.md` one read of that file, and a change to `roles.yaml`, a groups file or a plugin manifest one read and a derivation from the rule files already held. Reads, listings, searches, the eligible lists and the write gate at `HEAD` answer from it, so a grant or a revoke applies from the moment its save has answered, and a write is still judged on the rules as they were before it. A gate at a commit or at a remote branch ref keeps reading that commit.

Removed: the per-commit head maps as the answer for a branch's present state, their stored seed, the ten-second period answered from the checkout after a reported change, and the five-second cache of a walk of the whole checkout. The catalog refresh no longer calls into access. `IAccessControl` gains `filesChanged(workspaceId, paths)` and `headMoved(workspaceId, from, to)`; `invalidate` now means "drop this branch's model". The `AccessControlService` constructor no longer takes a `headMaps` argument.
