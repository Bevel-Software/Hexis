# Test report: the first repository's folder follows the rule of every repository

Feature: commit `db8175826` on `feat/spaces-and-nodes`.
Branch: `test/repository-folder`, made from `origin/feat/spaces-and-nodes` (`db8175826`) with `origin/test/branch-form` merged in (`6842bafd5`).

## Head

- Tests: `96c713dca` (test: the first repository's folder at .kb-repositories/primary, and its move at start-up)
- This report is the commit after it.

## Suites run

All in `packages/core-backend`, at most 2 vitest workers.

| Suites | Passed | Pinned | Failed |
|---|---|---|---|
| 28 files without Postgres: the stale ones listed below, `modules/workspace/startup/__tests__/` (all of it), `kb-repository`, `kb-repositories`, `workspace.service.worktrees`, `workspace.service.several-repositories`, `git.service.worktrees`, `git-branch-args`, and the new `repository-folder-move` | 314 | 0 | 0 |
| `spaces/__tests__/space-source-change.pg.test.ts`, `workspace/__tests__/app-saves-without-checkout.pg.test.ts` (`postgres:16` on port 55432) | 25 | 0 | 0 |

Before the updates, 75 tests in these suites failed on the old layout. `eslint` and `tsc` are clean on every changed file.

## A. Stale tests updated

- `shared/__tests__/repository-dirs.test.ts`: `primary` is at `.kb-repositories/primary/<kb>.git`. A new test checks that a folder outside the rule (`.kb-repository/<kb>.git`) is not answered as itself.
- `spaces/__tests__/repository-folders.test.ts`, `version-control/git/__tests__/node-git-runner.repositories.test.ts`, `spaces/__tests__/space-source-change.pg.test.ts`: the first repository is at `backups/.kb-repositories/primary/...`.
- `workspace/__tests__/app-saves-without-checkout.pg.test.ts`: `repositoryDirFor(workspacesRoot, KB, config.backupsRoot)`, as the composition root now passes it.
- `shared/__tests__/git-branch-args.test.ts`: had no stale path, so it is unchanged.
- 13 more files hard-coded `workspaces.repository/knowledge-base.git`; they now use `.../.kb-repositories/primary/knowledge-base.git`:
  - the store-reads suites: `diff.service`, `skills.service`, `workspace.service`, `workspace.tools`, `git.service`, `version-control.tools`
  - `workspace.service.floating-reads`, `workspace.tools.draft-search`, `store-locking-filesystem`
  - `diff.service.draft-review`, `git.service.merge-in-store`
  - `kb-startup-runner.store`, `kb-startup-runner.worktrees`
- Helper `src/__tests__/workspace-service.ts`: `testKbRepository` marked the folder one level above the repository for clean-up, which is now `.../.kb-repositories/primary`. That would have left a `<root>.repository` folder behind in tmp after each suite. It now marks `<root>.repository`.

## B. New suite: `modules/workspace/startup/__tests__/repository-folder-move.test.ts`

9 tests. Real git in a temp folder, through `KbStartupRunner` (`newKbStartupRunner`). The repository is made at `formerRepositoryDirFor(...)`, with checkouts of `main` and `alice/a` under the workspaces root. `alice/a` holds an edited tracked file and an untracked file.

1. **Old layout moved.** This is tested both without an override and under a backups root (`.kb-repository/`). After the phase:
   - The folder is at `.kb-repositories/primary/<kb>.git`.
   - The old folder is gone, and so is the empty `.kb-repository` folder.
   - `git status` works in both checkouts.
   - The uncommitted change is still there.
   - A commit in `alice/a` afterwards lands in the moved repository.
2. **Second run.** Nothing changes on disk: the repository folder, the `.git` files and the workspaces root are the same. Nothing about a move or a repair is logged.
3. **Folder already moved, checkouts still naming the old place.** This is a start that crashed between the two halves. Before the run the checkouts are broken; the run repairs them.
4. **Both folders present.**
   - Nothing moves, and the checkouts still name the old place.
   - The uncommitted change is kept.
   - The warning `the repository folder "<former>" was not moved` is logged.
5. **A checkout of another repository.** The checkout is of `~docs~main`, and its `.git` names `.kb-repositories/docs/...`.
   - It is never passed to `worktree repair`, which still runs for the first repository's checkouts.
   - Its `.git` file, its record in the docs repository and its untracked file are unchanged.

There are also three tests of the values `repositoryDirFor` and `formerRepositoryDirFor` give, taken from `modules/workspace/index.ts`, with and without an override. A further check is that `repositoryDirOf(first, 'primary') === first`.

## C. `RepositoryFolders.remove`

It still refuses `primary`, and `.kb-repositories` is now in the refusal list as well. It still removes another repository's folder: the test now also checks that `backups/.kb-repositories/docs` is gone while `.kb-repositories/primary/...` and `docs-2` are kept.

## Pins

None. No checkout and no uncommitted change was lost in any case tested.

## Production fixes for the lead to review

None. No test failed because of production.

One cosmetic note, not fixed because no test shows it: in `modules/workspace/startup/kb-startup-runner.ts`, `moveRepositoryFolder` was inserted directly under the doc comment of the method that follows it (the one ending "...and put back when it is not."). That comment now sits above the new method, so the method has two doc comments.

## Not run

- The full package runs, which another agent does.
- The composition root as a whole server: the move is tested through `KbStartupRunner`, not through `create-core-services`.
