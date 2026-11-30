---
"@bevel-software/platform-core-backend": minor
---

A change request's opened event now carries `owners` and `unresolvedOwners`, resolved at the target like `approvers` (roles and groups expanded, each person once). `owners` lists, as accounts, the people with an active account who hold `owner` on at least one changed file. `unresolvedOwners` counts the owners who have no active account, plus one when some changed file is granted `owner: everyone`. Such a file adds nobody to `owners`, not even a person named as its owner beside `everyone`. The Admin role makes nobody an owner; only an `owner` grant does. `approvers` is unchanged, and so is who may approve.

The answer to opening a change request (the `open_change_request` tool and the open route) names the changed files that have no owner (`unownedPaths`, the first 25, and `unownedPathsTotal`) with an `ownersNote` saying no owner was notified about them. When the changed files or their owners could not be resolved, the note says so instead.
