# Test report: drafts, round 2

Branch `test/drafts-round-2`, from `origin/feat/spaces-and-nodes` at `e65f0045b`, with `b68eaad99` merged in
(the harnesses fixed by `test/start-writes-nothing`; no local harness fix is kept). Postgres 16 in Docker on
port 55432, at most 2 vitest workers. Pushed with the knowledge-base `git_push` tool (plain `git push` has no
credential in this container).

## Part A: what fab5d0547 fixed

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| core/drafts-without-working-copy.pg | 17 | 1 (new) | 0 |
| core/only-default-protected.pg | 4 | 0 | 0 |
| core/one-change-queue-whole-server.pg | 10 | 0 | 0 |
| workspace/startup/kb-startup-runner.store | 9 | 0 | 0 |

(Pinned tests are counted apart from passed.)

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

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| core/grep-on-draft.pg (new) | 6 | 1 | 0 |
| core/every-file-in-a-space.pg | 16 | 0 | 0 |
