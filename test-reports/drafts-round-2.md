# Test report: drafts, round 2

Branch `test/drafts-round-2`, from `origin/feat/spaces-and-nodes` at `e65f0045b`, with `b68eaad99` merged in
(the harnesses fixed by `test/start-writes-nothing`; no local harness fix is kept). Postgres 16 in Docker on
port 55432, at most 2 vitest workers. Pushed with the knowledge-base `git_push` tool (plain `git push` has no
credential in this container).

## Part A: what fab5d0547 fixed

Counts for every suite are in "Suites run" at the end.

- A1: unpinned in both files. New checks: no `hexis-merge-*` folder is left in the temp folder,
  `git worktree list` shows no worktree beyond the default branch's own, and a conflicting request into a draft answers
  `conflicts-need-resolution` with its path, without moving the target. A request that conflicts when it is opened
  is refused at opening (409 `change-request-conflicts`), so the test opens it clean and moves the target after.
- A2: unpinned. Also: a tool declared on a draft as a save (not bundled yet) is named, the default branch does not
  name it, no folder is made, and a branch that does not exist answers `onBranchOnly: []`.
- A3: unpinned. New: a never-pushed draft that holds nothing of its own is not pushed (and its working copy goes);
  one with its own commit is pushed; one with a saved file (`new/unpushed`) is pushed.
- A4: the pin and its companion are replaced by one test: `merge_branch` and `update_branch` out of `main` both
  answer 409 `branch-busy` with the exact sentence; nothing moved; once the entry is requeued the same merge and
  update succeed and hold the write, committed once. A waiting entry behind a live runner is not refused: covered by
  the two "at once" tests in the same file (runner held, the merge waits, answers 200 `merged`).

## Part B: 466b24d65 and e65f0045b

- B1 (`466b24d65`): pin 4 of round 1 unpinned, both tests (tool with plain names and references, and the app route).
  Doing so showed the route answering 404 "There is no branch named main." for a plain `from=main`: fixed in
  `66526ceff` (see production fixes).
- B2 (`e65f0045b`): **Linux check: a search on a draft WITH a path finds the committed file, the saved file and the
  untouched one (not the deleted one), and a file named directly; it passes here.** Round 1's pin 5 is unpinned.
  New suite `core/grep-on-draft.pg.test.ts` (two repositories: the first, and "Hand Book" kept by Hexis): with no
  path, by plain draft name and by reference: the saved file, the committed file, and the untouched file of the
  draft's repository, each once; the deleted file not found; Hand Book's files from its default branch;
  `max_results` 1 and 3 cut across the two kinds, with `truncated: true`; a member does not see a space she may not
  read, nor a denied file, and does see her personal space.
  `every-file-in-a-space.pg` "on a draft: …" asserted the old behaviour (the draft's change not found at the root);
  rewritten to the new one.

## Part C: the nine workspace files, and the B4 callers

The 126 failures of round 1 are gone. Each file now builds the service as production does (store reads, and
floating reads where a draft is searched or read over the default branch). A test that needs a working copy uses
the default branch, the one branch that has one.

- `workspace.tools.draft-search`, `workspace.tools.store-reads`, `workspace.tools.branch-errors`,
  `workspace.service.several-repositories`, `workspace.service.unknown-branch`: a draft is read from the
  repository; opening it makes no folder; a draft deleted on the host is 404 `branch-not-found` (no 410).
- `workspace.service`: the clone tests use the default branch; a new test opens a draft through
  `getOrCreateForUser`, reads it, and checks no clone and no "cloned" notice. The symbolic-link tests run on the
  default branch.
- `workspace.service.worktrees`: `main` is the one worktree the service makes; drafts are opened and make
  none. The set-aside, sweep and prune cases still need several worktrees, so the test adds them by hand, as an
  earlier release left them.
- `agent-downloads`, `unzip-lands-as-one-commit`: run on the default branch. Two expectations follow
  `6a13f07e6`: a folder download no longer hands out the folder's `access.md`, and on the default branch the
  write rule refuses an entry the person may not read before read-before-write does. A non-default branch with a
  working copy no longer exists, so read-before-write's own sentence on an archive entry is not reached there any
  more (the refusal of a destination inside an unreadable folder still answers it).
- `every-file-in-a-space.pg` "on a draft: …": rewritten to e65f0045b's behaviour (see B2).
- `one-change-queue-whole-server.pg`: the pin and its companion are merged into one test (A4).

Deleted, because what they tested no longer exists:
- `workspace.tools.draft-search` "makes the checkout to search it, as before, when drafts are not read over the
  default branch": production always reads drafts over the default branch, and a draft has no checkout.
- `workspace.service` "uses an existing sibling clone as a --reference and stays dissociated" (a draft is never
  cloned), "two branches map to distinct directories" (a draft has none), "getOrCreateForUser respects an explicit
  branch override" (replaced by the draft test above).
- `workspace.service.unknown-branch`: the three "…stays/is still a 410" tests and "after a restart, a deleted
  branch with no clone left on disk reads as never known" (folded into two 404 tests); "a clone probe that cannot
  be read is our failure…" and "a clone on disk answers for its branch with no listing in memory at all" (a draft
  has no clone to probe or to answer for it). "a branch that exists still bootstraps" and "an unreachable remote…"
  are rewritten, not deleted.

B4 callers:
- Embed: `propose` writes to the person's suggestions branch, a draft. New test in
  `drafts-without-working-copy.pg`: the proposal is committed on the draft before the answer, not on `main`;
  `read_file` reads it; no folder is made; a second proposal reuses the same draft. The embed's other paths
  (load, save, lock) work on the default branch only (`placeOf`).
- Plugin creation and the plugin catalogue (`plugin-provision.service.ts` `placeOf` / `anyPlace`) and starter
  packs (`starter-pack.service.ts`, `space.branch`) work on a space's default branch only. No input names a
  branch, so no draft can reach them; nothing to drive.

## Suites run (final run, all together, `b68eaad99` merged)

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| core/drafts-without-working-copy.pg | 17 | 1 | 0 |
| core/only-default-protected.pg | 4 | 0 | 0 |
| core/one-change-queue-whole-server.pg | 10 | 0 | 0 |
| core/grep-on-draft.pg (new) | 6 | 1 | 0 |
| core/every-file-in-a-space.pg | 16 | 0 | 0 |
| workspace/startup/kb-startup-runner.store | 9 | 0 | 0 |
| workspace: unzip-lands-as-one-commit | 54 | 0 | 0 |
| workspace: agent-downloads | 49 | 0 | 0 |
| workspace: workspace.service | 87 | 0 | 0 |
| workspace: workspace.service.worktrees | 22 | 0 | 0 |
| workspace: workspace.tools.branch-errors | 20 | 0 | 0 |
| workspace: workspace.tools.store-reads | 8 | 0 | 0 |
| workspace: workspace.service.several-repositories | 7 | 0 | 0 |
| workspace: workspace.service.unknown-branch | 7 | 0 | 0 |
| workspace: workspace.tools.draft-search | 2 | 0 | 0 |
| **Total (15 files)** | **318** | **2** | **0** |

## Pins

1. **The source of a change request merged into a draft is not retired.**
   - Test: `core/drafts-without-working-copy.pg.test.ts` "retires the source branch of a change request merged into
     a draft, as into a default branch".
   - The merge succeeds, but the source branch stays on the host. Logged: `[merge] could not retire the merged
     source branch of change request #N (non-fatal): Error: "admin/cr-retire-target" is a draft: it has no working
     copy on disk`.
   - Where: `VersionControlService.retireMergedSourceBranch` (`version-control.service.ts` ~5185) opens the TARGET
     with `getOrCreateForBranch` and passes `targetWs.id` to `ensureRemotesFetched` / `deleteBranchUnlocked`.
     `pullMergeTarget` (~4721) fails the same way; that one is only logged and is harmless, since a draft is read
     from the repository.
2. **On a draft, `truncated` is true when `max_results` equals the number of matches.**
   - Test: `core/grep-on-draft.pg.test.ts` "max_results equal to the number of matches on a draft: all of them,
     and truncated is false (as on the default branch)".
   - Answer: all 5 matches with `truncated: true`; with a path, all 3 of the draft's KnowledgeBase files with
     `max_results: 3`, also `truncated: true`. The default branch answers `false` for the same cap.
   - Where: the git-side handler (`workspace.tools.ts` ~3208, `truncated: out.length >= max`), which predates
     this change. The root search on a draft adds the same check (`database-space-tools.ts` ~364,
     `|| matches.length >= max`). A fix means looking for one match past the cap in `grepTree`, so it is not a
     few lines.

## Production fixes for the lead to review

- `66526ceff` fix: the compare route settles a plainly named branch of the workspace's repository
  (`VersionControlService.compareFile`). Since `466b24d65` it settled `from`/`to` as given. The app route
  passes `main` unqualified, so it answered 404 "There is no branch named main.". Shown by
  `drafts-without-working-copy.pg` "lives through the app routes…" and "compares the same file once the saves are
  bundled…".

## Other observations (not pinned)

- A draft deleted on the host still opens (as a draft) until the repository fetches with prune. The sync does that
  fetch. `unknown-branch` prunes before it asks.
- In `worktrees`, opening a draft at the same moment the default branch sets the repository aside (address
  changed) answered `BranchNotFoundError` for the draft, and the cleanup then hit `ENOTEMPTY`. The test now opens
  the draft after; I am not sure this race can happen outside a start.
- A repository with no `access.md` (new deployments since `6a13f07e6`) gives Admin no `download`: the app's
  folder zip answers 403 "Download permission required". `drafts-without-working-copy.pg` now seeds the old root
  `access.md`, as an existing deployment has it. This is a question for `test/start-writes-nothing` / the lead.
- A conflicting change request into a draft is refused when it is opened (409 `change-request-conflicts`), so a
  merge-time conflict needs the target to move after the request is opened.
- At teardown the change runner sometimes logs `Cannot use a pool after calling end on the pool`, with
  `last_error` as `[object Object]` in the failed query's params (one-change-queue suite). Harmless here.
- `pnpm lint:check --base origin/dev` reports 7 errors in 4 files this branch does not touch
  (`version-control.service.facade`, `.folder-proposals`, `.releaseLock`, `workspace.service.store-reads`
  tests). They come with `feat/spaces-and-nodes`. My files add none.

## Not run

- Full package runs (not asked for). The other core and version-control suites were not re-run.
- The Windows behaviour of a search on a draft with a path: confirmed passing on Linux only (B2).
