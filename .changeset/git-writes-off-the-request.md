---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-shared': minor
---

Writes wait on the remote less, and a repository other people push to stays whole.

- The commit queue pushes once for a burst of commits on a branch, not once per commit. A branch that took one round trip to the remote for every saved file now takes one for up to fifty.
- A batch write from an agent's file tools (`write_files`, a move with its link edits) is answered once its commit exists on the server. Its push is the commit queue's, as a single file's save already was; a push the remote refuses is told by the sync banner. `IVersionControlService.commitChanges` gains `opts.push: 'queued'` and `LockingFilesystemContext` gains `queueBatchPush` for this; without them a caller's commit is pushed before it is answered, as before.
- `POST /api/sync` (the remote's webhook) now also brings the branches held with no checkout up to the remote: one fetch for them all, and with `KB_DRAFT_MIRROR_INTERVAL_MS` set, a draft that holds commits not pushed yet is merged with what was pushed to it on the remote, and the merge is pushed. A call that names such a branch is answered for it: updated, up to date, gone, in conflict with its files, or an error when it could not be fetched or pushed. A call for every branch lists only the drafts that cannot be pushed until a person acts. Without the webhook the same happens on the mirror's own passes, and a draft found in conflict is tried again on the first pass after five minutes.
- Fixed: with drafts mirrored, a push made after a conflict could replace commits someone had pushed to the draft on the remote. The mirror's push now lands only when the remote holds nothing the draft does not.
- Fixed: with several server-workers, a bundle of a draft's saves could put back an older save of a file over a newer one another worker had just committed.
- Fixed: a fetch that did not leave a mirrored draft alone could be followed by a commit that dropped the draft's commits not pushed yet.
