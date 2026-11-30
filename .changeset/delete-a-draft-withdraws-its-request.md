---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-shared': minor
---

An agent withdraws a change request by deleting its draft. `delete_branch` no longer refuses a draft that has an open change request from it: the delete closes that request and removes the draft. Its answer lists the requests it closed in `closedChangeRequests`, and the preview marks such a request `withdrawn`. A request into the draft from someone else's draft still refuses the delete while it proposes something. Deleting a draft in the app is unchanged: a request that still proposes something is withdrawn there with its own button.
