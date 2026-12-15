# Test report: start-writes-nothing

Branch `test/start-writes-nothing`, from `origin/feat/spaces-and-nodes` at `6a13f07e6`.
Feature: `f8aadc176` (ignore rules start at a space's root) and `6a13f07e6` (the start no longer shapes a repository).

Pushing: plain `git push` has no GitHub credentials in this container; every push goes through the
knowledge-base `git_push` tool (it passes `--force-with-lease`; only new commits are ever pushed, nothing is rewritten).

## A. Mechanical (test files that no longer loaded)

29 files touched (28 changed, 1 deleted):

- One shared seed helper, `src/__tests__/existing-deployment.ts`: `seedNewDeployment` (an empty folder) and
  `seedExistingDeployment` (`KnowledgeBase/`, `Skills/`, `Plugins/`, one `.gitkeep` each; no template).
  Every `cp(defaultKbTemplateDir(), …)` uses it now (5 suites and `core/__tests__/personal-platform.ts`).
- `kbTemplateDir` removed from 14 config objects; `templateDir` / `buildSeedTree` from 8 runner option sets.
- `__tests__/workspace-service.ts`: `templateFilesStep` deleted (it had no caller left).
- Deleted: `modules/access-model/__tests__/template-access.test.ts` (it tested only the template's `access.md`);
  the template test in `first-run.test.ts`.
- `packaged-assets-ship.test.ts`: four asset folders, no `kb-template`; new check that the Dockerfile's runtime
  stage copies exactly those four (plus `dist`) from this package.
- `kb-startup-runner.test.ts`: the empty-remote test now checks one empty commit on every protected branch; the
  seed race test gets its window from a git runner that lets the winner push just before the seed's commit
  (it had used `buildSeedTree`).
- `kb-startup-runner.store.test.ts`: the deleted core steps are replaced by a test-local, idempotent distribution
  step that reads, writes, moves and removes on every draft; the store-vs-checkout comparison is unchanged.
- `first-run.test.ts`: the test that expected the repository-root `.bevelignore` to be read is now two tests:
  the space's own rule hides, and a root rule (naming a page or the folder itself) changes nothing.

Run (2 workers): the 26 touched suites, 287 passed, 14 failed. All 14 also fail at `6a13f07e6~1` (run there in a
worktree), so they come from earlier commits on the feature branch, not from this feature; not pinned, listed below.

### Failures that predate this feature (fail identically at `6a13f07e6~1`)
- `repository-folder-move.test.ts`: 6 tests, `expected '' to be '?? main-unsaved.md'` (the default branch's
  untracked file is now committed at start, since `dc0ef05c8` "The old commit queue is removed").
- `qualified-checkout-folders.test.ts`: 1 test.
- `workspace.service.several-repositories.test.ts`: 3 tests, `BranchNotFoundError: There is no branch named alice/x.`
- `kb-startup-runner.store.test.ts`: "does not bring back a draft deleted on the host…": `Error: Expect test to fail`
  (an `it.fails` whose bug is now fixed).
- `one-change-queue-whole-server.pg.test.ts`: 2 tests (merge out of the default branch with a waiting write).
- `app-saves-without-checkout.pg.test.ts`: 1 test.

## B. Ignore rules through the whole server (`core/__tests__/spaces-whole-server.pg.test.ts`, describe "ignore rules of a space")

Views: the app's tree (`GET /api/workspace/:id/files`), the folder zip (`GET /api/workspace/:id/folder/zip`), and the
folder size (`request_file_download`'s folder `bytes` and `files`, checked against the bytes of the files shown).
Each check runs on the default branch and on a draft.

- B1, B2, B4 (one platform): a repository-root `.bevelignore` naming files of the `KnowledgeBase` space hides
  nothing; the space's own root file hides `Secret.md`, a sub-folder's file hides only below it, a deeper
  `!Secret.md` brings one back; `access.md`, `.gitkeep`, `.gitignore`, `.gitattributes`, `.github/`, `.claude/` are
  hidden at every depth; `!access.md` in the `Skills` space's file shows its `access.md` files again. Passed.
- B3 + B4 in a repository that never had a root `.bevelignore`: a space kept in its own repository (folder `''`)
  keeps its root `.bevelignore`; the platform's files are hidden there too. Passed through the tree and the zip;
  the size could not be checked there (pin 1).

Note: the space's `access.md` must be seeded with `download: role/Admin` for the admin to download a folder at all
(see D: nothing grants download in a new space any more).
