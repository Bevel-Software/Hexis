# save-meets-git: test report

Branch `test/save-meets-git`, from `origin/feat/spaces-and-nodes` at `b21ca365b`, with `2982f5ee9` merged in (merge `c78cb958d`).
The head is the commit that adds this report (see `git log -1 origin/test/save-meets-git`).

Environment: Postgres 16 in docker on port 55432, git 2.39.5, ripgrep 13.0.0, at most 2 vitest workers.

## Suites run

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| B `src/modules/change-queue/__tests__/merge-texts.test.ts` (new) | 8 | 0 | 0 |
| A `src/modules/change-queue/__tests__/change-runner-meeting.pg.test.ts` (new) | 11 | 0 | 0 |
| C `src/modules/space-files/__tests__/space-files-base-blob.pg.test.ts` (new) | 5 | 0 | 0 |
| D, E, F `src/core/__tests__/save-meets-git-whole-server.pg.test.ts` (new) | 5 | 0 | 0 |
| F(2) `src/modules/version-control/__tests__/version-control.several-repositories.pg.test.ts` (wait removed), 10 runs in a row | 2 per run, 10 of 10 runs | 0 | 0 |
| Existing suites this commit touches: `change-runner.pg`, `change-runner-git-service.pg`, `change-runner-draft-saves.pg`, `space-files-queue.pg` | 33 | 0 | 0 |

No pins. No production fixes.

## What is covered

- A. `ChangeRunner` with `meeting` on the real `DbChangeQueue` and real git (`headBlob` is `git rev-parse HEAD:<path>`, `bytes` is `git cat-file`, `merge` is `mergeTexts`; `conflict`, `remember`, `differs` are spies). It writes the text as it is when: the head is the base; the head has no such file; the head already holds this text (applied, no commit); git's file holds a NUL; the base holds a NUL; the base cannot be read (applied, no error). It merges: one commit by the author, `remember` called with the entry's text, `differs` called once, after the commit. On a conflict: git's text stays, `conflict(entry, item, theirs)` is called, the entry is applied with no commit, and the next entry is applied. With two items in one entry: one commit holding only the merged file, `conflict` called once, `differs` called once, in the order conflict, commit, differs. Items that never ask `headBlob`: no base (null or absent), blob-only write, delete, move. A break between writing and committing a merged text: retried, applied once, same merged text, clean working tree.
- B. `mergeTexts` against real `git merge-file`: changes to different lines merge cleanly; a conflict gives null; identical changes merge; empty base (same text added on both sides, different texts, one side empty); CRLF kept; no final newline kept; a git failure that is not a conflict (exit 128, no exit code) throws; the temp folder is gone after success, conflict and throw. `gitBlobIdOf` equals `git hash-object` for strings and bytes.
- C. `SpaceFiles` base: a new file records null. An update records the id of the earlier text, equal to `git hash-object`. A Markdown page records the hash of the text the node held, with its id. A text over a node that held a file that is not text records its blob id. A space kept in the database queues nothing, so it records no base.
- D. Through the whole server. The runner is held from the test by spying the public `workspaceService.getOrCreateForBranch`, and only calls coming from `ChangeRunner.apply` wait; no production change was needed.
  - Merge case: page committed; runner held; `write_file` changes the last line; a commit made directly in the server's working copy (and pushed) changes line 1; runner released. Git's file holds both changes. Since then the page has exactly two commits (git's, then one by the save's author). The node and `read_file` hold both, and the queue is empty.
  - Conflict case: both change line 1. Git keeps its commit (`main` is still the commit made in git). A draft `admin/conflict-page-<yyyymmddhhmmss>` exists on the remote of that repository. `read_file` on it gives the save's text. Its queued save is by `admin@example.com` at that path, with the blob id of the save's text. The node reads git's text again, the default branch's queue is empty, and a later save of another file commits.
- F (2982f5ee9). `merge_branch` and `merge_change_request`, in the first repository and in a space kept by Hexis (second repository `docs`): `read_file`, `list_files` and the app's file route on the default branch answer the merged page on the very next call, with no waiting loop. A merge while a save of another file waits (runner held): once the merge answers, both are in git and in the nodes, and the queue is empty. `setNodesTake` set to a function that throws: the merge still answers merged, the function is called once, and the nodes follow later as before.

## Findings (not fixed)

1. Pre-existing boot race; it is not this feature, but it blocks every whole-server suite in this environment. On a fresh database, `create-core-services.ts:2614` starts `agentDescription.importOnce(() => readFormerDescriptionFile(...))` without waiting. That calls `workspaceService.getOrCreateForBranch(<default branch>)` while the KB startup phase makes the same checkout. The loser's `git worktree add` fails with `fatal: '<root>/workspaces/~primary~main/knowledge-base' already exists`, logged from `WorkspaceService.cloneProcessMapForBranch` (`workspace.service.ts:2332`). Its rollback then removes the folder. The boot fails with `KB startup step "template-files" failed: ENOENT: no such file or directory, scandir '<root>/workspaces/~primary~main/knowledge-base'` (at `TemplateFilesStep.retireGuideCopies`, `template-files.step.ts:325`). It reproduces on every boot here: `write-path-whole-server.pg.test.ts` 2 of 2 failed, on this branch and at `2fbc666c4`, and `version-control.several-repositories.pg.test.ts` 2 of 2 failed. A clean fix (start the import after the startup phase) is not a few lines I am sure of, so I left it alone. My whole-server suite avoids it with a test-only step: it marks the one-time import done (`deployment_settings.agentDescriptionImported = true`) before boot (`bootableDatabase` in the suite). The 10-run check of several-repositories used the same step locally; that step is not committed to that suite.
2. Part E: after D(4), the node held the merged text 60 to 121 ms after git held it, over five runs. In between, `read_file` answered the save's text alone, without git's change to line 1, and then the merged text. Nothing else was seen.
3. Part F(3): while the runner is held, `merge_branch` does not answer. It answered only after the runner was let go (not answered after 1.5 s held). `nodesTake` awaits `changeRunner.drain`, and a drain already running is joined. So a merge into a default branch waits behind whatever the runner is doing for that workspace, including a commit that hangs.
4. Conflict draft: the save's text on the conflict draft is a draft save, which the draft bundler commits on its own timer (`DraftBundleWorker`, every 30 s, with the bundle window). Until then the draft's branch on the remote holds git's text, and only Hexis reads (`read_file` on the draft) show the save's text.
5. Off-feature and not investigated: in the whole-server harness, `create_branch` through `/api/agent/tools/create_branch` with `{ name, branch: 'main' }` answered 400 `branch-required`. The test makes drafts through the app route instead.

## Could not run

Every part (A to F) ran. The existing `write-path-whole-server.pg.test.ts` failed at boot here (finding 1) and was not changed. `spaces-whole-server.pg.test.ts` was used only as a harness reference and was not run.
