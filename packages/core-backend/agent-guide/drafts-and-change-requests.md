## Drafts and change requests

An agent drafts, proposes and syncs. Applying a request takes an approval on
each file from someone who may write it: you can give only the person's own
approval.

- **Start a draft** with `create_branch`: `name` is the new draft and `branch`
  the branch it forks from, usually `{{defaultBranch}}`:
  `create_branch({ body: { name: "paul-brandt/pricing-page", branch: "{{defaultBranch}}" } })`.
  Name it `<you>/<topic>`, where `<you>` is the person's email before the
  `@`, in lower case, with each run of other characters than letters and
  digits as one `-`: `paul.brandt@` gives `paul-brandt/`. Only that prefix
  makes the draft theirs, so they can delete it later. Ask for the email if
  you do not know it. A draft is shared at once, and the file tools then take
  it as `branch`. In the app, the person sees it through its change request
  once you open one; until then the app shows them `{{defaultBranch}}`.
- **Saving shares.** Every write is saved as the person and read on the draft
  at once; its commit follows within minutes, and before anything that needs
  it (a request, a sync, a draft forked from it). There is no separate push.
  `branch_status` lists writes still landing: one that undoes a change of
  `{{defaultBranch}}` waits there while the draft conflicts with it.
- **A new draft follows `{{defaultBranch}}`.** Until a request is opened from
  it or it is synced, a file the draft has not changed reads, and is searched,
  as `{{defaultBranch}}` has it now; a file it changed stays its own. `share_current_branch` is only for sharing
  again after a refused push, and `save_file` only for a file a tool could
  not commit. A sync refused over failed saves lists up to ten in `stuck`
  (`more` counts the rest): save them again.
- **Propose** with `open_change_request`
  (`sourceBranch` = the draft, `targetBranch` = the protected branch, a
  `title`), then give the person the request's `url`. A draft that conflicts
  with the target is refused (`change-request-conflicts`): sync first. An
  older draft may have the latest target merged into it by this. The
  answer lists `approvals` (who must approve each file) and
  `mergeBlockedReasons`.
- **Apply** with `merge_change_request`. It records the person's approval on
  each file they may approve, then merges, as Apply does in the app; someone
  who may approve every file may so merge their own request. It is live for
  everyone at once, like a direct write to that branch. It is refused while a
  file waits on someone else: give the person the `url` for those approvers.
  A merge that would leave an invalid `SKILL.md` in a skill the request
  touches is also refused: the refusal names the rule only when you may read
  every file of the request. Skills the request does not touch are not
  rechecked. An Admin may pass `bypass: true` to merge
  without them, only when the person asked for exactly that.
- **Edit** an open request with `update_change_request`: `description`
  replaces the text whole, `appendDescription` adds a paragraph. Allowed for its
  author and anyone who may merge it.
- **Know where a draft stands** with `branch_status`: ahead or behind, whether
  the shared draft moved (`behindRemote`), writes still landing, the protected
  branch it was forked from, and `changedPaths`, the files a request would
  carry. That list holds only files you may read; `withheldPaths` counts the
  others (changed or still landing), so above zero the list is not the whole
  request. Ask it before proposing.
- **Sync** a draft with `update_branch` on the draft, `from` = the request's
  target. It is allowed while the request is open. Without `from` it brings in
  the draft's own shared state, for when it moved while your workspace held
  commits (`behindRemote`). `merge_branch` (`source` = the target, `target` =
  the draft) does the same without conflict handling.
- **`merge_branch` into a protected branch** merges only what you could write
  there directly, never a change to `roles.yaml`, and refuses a draft whose
  open request targets that branch: apply that request instead.
- **Read history** with `list_file_changes` (a file's commits: who, when,
  subject), `read_file_at` (the file at a commit, given as the full sha, or on
  another branch) and `compare_file` (the diff of a commit, or between two
  branches). To put an earlier version back, read it with `read_file_at` and
  write it with `write_file`.

### Settling a conflict

When `update_branch` answers `conflicts`, it has left the draft exactly as it
was. For each conflicted path it carries the file at the merge base, on your
side (`ours`) and on theirs (`theirs`), and the working copy with git's
markers. A side is null when it has no file, or when `truncated` names it
(too large, or not text): then read `ours` with `read_file`, `theirs` with
`read_file_at` at `from` (the branch name), and the base with `read_file_at` at
the answer's `mergeBase`. A side that is not text cannot be read that way:
settle that file whole with `choose`. A conflicted file you may not read on one
of the branches is only counted (`withheldConflicts`): ask a person who can read
it to update the draft in the app.

Decide each file (keep both sides' information unless one is clearly stale;
`list_file_changes` says who changed what and why), then call `update_branch`
again with the same `from` and `resolutions`, one per conflicted path: `content`,
the resolved text, or `choose` (`ours`, `theirs`, `delete`). A resolution is a
write on your draft: you must be able to read the path (or the folder it lands
in). It merges, commits as you and shares. If sharing is refused, or the shared
draft moved meanwhile, the answer is one of two. `branch-busy`: nothing
merged, call again. Or the saved-locally error: the merge is on
your draft but not shared, and `branch_status` shows it ahead. Do not report it as shared; the next save
or `share_current_branch` carries it. You never have a half-done merge to finish.

### When a draft goes away

- **After a merge** the draft is deleted on its own, unless another change
  request is still open from or into it. Start a new draft for the next change.
  A draft whose open request turns out to propose nothing (its changes are
  already on the target) is removed the same way when that request is closed,
  and so is the draft of a request deleted in the app.
- **`delete_branch`** removes a draft for everyone. Only its author (the
  `<you>/…` prefix above, or your own `suggestions/…` bundle) or an Admin may.
  Preview with `dryRun: true`: it changes nothing and says whether the delete
  would go through, how many commits are not on `{{defaultBranch}}`, and the
  last commit. A draft holding such commits is refused unless you pass
  `discardUnmerged: true`, only when the person wants that work gone.
  **Deleting a draft withdraws its change request**: an open request from it is
  closed by the delete. The preview marks it `withdrawn`, and the delete
  answers what it closed in `closedChangeRequests`. One into it is closed only
  if it proposes nothing; otherwise it refuses the delete, with a link. A
  request you cannot see
  is not named, even in a preview, so a delete can still be refused after a
  clean preview. Hand the person the `lastCommit` it answers, so the draft can
  be restored.
