---
"@bevel-software/platform-core-backend": minor
---

Access follows each write. Access rules are read from the database and are the same on every branch. Each worker keeps one access model and rebuilds it from the database after a rule or a node changes, so a grant or a revoke applies to the app and to the agent tools alike: on the worker that saved it from the moment the save has answered, and on every other worker as soon as it is told, a moment later.

Removed: the per-commit head maps as the answer for a branch's present state, their stored seed, the ten-second period answered from the checkout after a reported change, and the five-second cache of a walk of the whole checkout. The catalog refresh no longer calls into access. `IAccessControl` gains `rulesChanged(nodeIds)` and `nodesChanged()`. The `AccessControlService` constructor no longer takes a `headMaps` argument.
