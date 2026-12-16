---
'@bevel-software/platform-shared': minor
'@bevel-software/platform-core-backend': minor
---

The change request approval states now name who may approve each file. Each file's `eligibleApprovers` gains an optional `roleMembers` roster: the people each eligible role stands for on that file, with the Admin role marked. The rosters come from the same access tree at `origin/<baseBranch>` that answers the approval gate, and they name only the live accounts behind those addresses. A bot or a switched-off account is not named. A direct grant whose rule spelled no name now carries the account's name. Rosters go to signed-in viewers only. A caller with no session reads exactly what it read before. When the account lookup fails, the rosters stay out and the rest of the answer is unchanged.
