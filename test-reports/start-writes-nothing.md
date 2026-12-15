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
