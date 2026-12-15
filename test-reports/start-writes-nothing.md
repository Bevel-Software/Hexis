# Test report: start-writes-nothing

Branch `test/start-writes-nothing`, from `origin/feat/spaces-and-nodes` at `6a13f07e6`. Tested head: `3cfa8c327` (the commit after it adds only this line).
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
- B5: a starter pack's knowledge space gets the first-run note although the first repository's root `.bevelignore`
  names `Sales/` and `*.md`; a page of the person's ends it (whole server). Unit: `first-run.test.ts` "reads no rule
  at the repository root" (a root rule naming a page or the knowledge folder changes nothing). Passed.
- B6: a draft's tree of a repository holding `README.md`, `roles.yaml`, `Archive/` and `Customers/Other`,
  `Customers/Loose.md` beside its spaces lists none of them; a space `Customers/Acme` (made through the space store
  and the directory's `changed()`) shows `Customers/` with only `Acme`; the default branch's tree hides the same. Passed.

## C. The start (`startup/__tests__/kb-startup-runner.writes-nothing.test.ts`, 6 tests; whole server in
`spaces-whole-server.pg.test.ts`, describe "the start writes nothing into a repository")

- C1 empty remote: one commit "Start the repository", empty tree, the same on every protected branch; a second
  start changes no ref. Passed (runner; also the adapted test in `kb-startup-runner.test.ts`). Not through the
  whole server: its harness always seeds a commit.
- C2 0.46 layout: two starts, no ref moves, no file changes, the default branch's working copy clean (also with
  `--ignored`). Whole server: the only commits after the seed are the distribution's and the access mirror's;
  every seeded file is byte for byte the same; the default working copy is clean; `GET /api/plugins` lists `sales`.
  Passed.
- C3 no root `.bevelignore` / `.gitignore`: the start adds neither (remote and working copy). Passed.
- C4 legacy plugin folder without `plugin.json`: none written (runner, two starts; whole server), not listed. Passed.
- C5 a distribution step (`kbStartupSteps`) runs after the roles import (it sees the Admin role) and its write is
  committed; whole server through `createCoreServices(config, { kbStartupSteps })`. Passed.
- C6 roles and groups imported once from `roles.yaml` / `groups.yaml`; after the file changes on the host a second
  start leaves them (same stamp) and writes nothing. Passed (runner; groups through the whole server).

## D. What else writes into a repository at start

Confirmed: a distribution's steps; the fold-in "Keep the changes saved before the upgrade" (also for a DEFAULT
branch's working copy: any file no commit holds is committed and pushed at every start, `foldInDraftWorkingCopies`,
kb-startup-runner.ts ~l.870); the access mirror's `access.md` ("Update access.md from the access settings").

Not on the lead's list:
1. The node projection's id repair (D87, `modules/node-projection/id-repair.ts`): right after the start, every
   Markdown file with no `id` gets one, a commit each, "Give <file> an id of its own", by the platform. Shown by the
   test "gives a Markdown file with no id one after the start, in a commit of its own".
2. Not a write, but a consequence: the template's root `access.md` granted `write` and `download` to `role/Admin`.
   Nothing grants them now, so on a new or seeded repository whose space has no `access.md` the admin gets
   `403 Download permission required` from `GET /api/workspace/:id/folder/zip`. The B tests seed an `access.md`
   with that grant. Worth a decision.

## Pins (`it.fails`)

1. `core/__tests__/spaces-whole-server.pg.test.ts` > "ignore rules of a space, through the whole server" >
   "request_file_download finds a file of a space kept in a repository of its own". `request_file_download` with
   `branch: 'main'` and `paths: ['knowledge-base/Team Handbook/Shown.md']` answers
   `{"files":[],"folders":[],"refused":[{"path":"knowledge-base/Team Handbook/Shown.md","reason":"not found"}]}`,
   while `read_file` reads it. Source: `modules/workspace/workspace.tools.ts`, `requestFileDownload`:
   `const workspaceId = workspaceIdForBranch(branch);` is used for every path, never the space's repository.
   Predates this feature; not fixed (the fix is a per-path workspace choice, not a few lines).

## Production fixes for the lead to review

None.

## Lint

`pnpm lint:check --base origin/dev`: nothing from my files. It still reports 4 files I did not touch
(`version-control.service.facade.test.ts`, `version-control.service.folder-proposals.test.ts`,
`version-control.service.releaseLock.test.ts`, `workspace.service.store-reads.test.ts`: unused imports/vars).

## Final run (2 workers)

Suites: `core/__tests__/spaces-whole-server.pg.test.ts`, `modules/workspace/startup/__tests__/*` (7 files),
`modules/workspace/__tests__/first-run.test.ts`, `__tests__/packaged-assets-ship.test.ts`,
`tenancy/__tests__/static-tenant-source.test.ts`: 219 tests, 211 passed (1 of them the pin), 8 failed. The 8 are
the `repository-folder-move` (6), `qualified-checkout-folders` (1) and store fold-in (1) failures above, which fail
the same way at `6a13f07e6~1`. Part A's other touched suites (the 14 Postgres whole-server suites and
`workspace.service.several-repositories`) were run once in part A (287 passed, 14 failed, all 14 pre-existing).

Not run: no full package run (by instruction); C1 through the whole server (harness has no empty remote).
