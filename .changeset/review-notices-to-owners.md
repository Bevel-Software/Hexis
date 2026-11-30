---
"@bevel-software/platform-core-backend": minor
---

A change request's opened event now carries `owners` and `unresolvedOwners`: the people who hold `owner` on at least one changed file at the target, resolved like `approvers` (roles and groups expanded, each person once). The Admin role makes nobody an owner; only an `owner` grant does. `approvers` is unchanged, and so is who may approve.

The answer to opening a change request (the `open_change_request` tool and the open route) names the changed files that have no owner (`unownedPaths`, the first 25, and `unownedPathsTotal`) with an `ownersNote` saying nobody was notified about them, or says the owners could not be resolved.
