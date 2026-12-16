---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-shared": minor
---

Approve many files of a change request in one request. The approve route now also takes a batch body: `paths` (1 to 500), plus the `headSha` and `baseSha` the reviewer saw. The whole batch is written in one transaction, one event goes out per path, and repeats count once. Both SHAs are checked again after the access checks, so a push that lands before that second check is refused with 409 and nothing is written; the access checks read the target exactly at `baseSha`, so a branch named after that commit cannot stand in for it. A saved Apply refusal is only cleared when the request still sits at the same two commits, because a late target move can add files the approvals do not cover. Single-file approvals are unchanged.

`@bevel-software/platform-shared` gains `ApproveChangeRequestFilesInput` and `MAX_APPROVAL_BATCH_PATHS`; `IVersionControlService` gains `approveFiles`. `@bevel-software/platform-core-backend` gains `approveFiles` on `IChangeRequestReviewService`; `canWriteAtRef` takes an optional `{ exactRef }` and `resolvePrShas` an optional `{ strict }`.
