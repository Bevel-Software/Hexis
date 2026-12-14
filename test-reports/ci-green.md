# CI green: pull request #655 (`feat/spaces-and-nodes`)

Owner: test agent on `test/ci-green`. Updated each round.

## How the CI jobs run

- `test` (`.github/workflows/test.yml`): `pnpm build`, `pnpm typecheck`, then
  `pnpm -r --reporter-hide-prefix run test`. pnpm runs the packages' `test`
  scripts concurrently (mcp-core, core-backend, core-frontend, hexis-mcp,
  server) and stops at the first package that fails. In run 49342626313
  (`48c543cfb`) core-frontend failed first, so core-backend was cut off
  before it reported. After that come the browser tests and `pnpm ds:check`.
- `lint`: `pnpm test:scripts`, then `pnpm lint:check --base origin/dev` (the ratchet).
- `hexis-mcp` (Node 22 and 24): mcp-core and hexis-mcp tests. Passing.

## Round 4 (feature head `8b7d71cc3`; this branch at `e75590385` + this report)

### What CI would now say
| Job / step | Result |
|---|---|
| `lint` > `test:scripts` | passes (10) |
| `lint` > ratchet against `origin/dev` | passes |
| `test` > `pnpm typecheck` | passes |
| `test` > core-frontend | passes (300 files, 4624 tests) |
| `test` > core-backend | fails until `test/staged-files` is merged: `workspace/__tests__/workspace-tmp.tools.test.ts` (31), `workspace.service.store-reads.test.ts` (1), `code-mode/__tests__/file-bodies.test.ts` (2), `kb-fs/__tests__/repo-path.test.ts` (1), all fixed on that branch. `spaces/__tests__/space-source-change.pg.test.ts` > "a space the deployment was set up with" fails and is left to `test/first-spaces-ordinary`. Everything else passes. |
| `test` > mcp-core, hexis-mcp, server | pass |

`test/ci-green` and `test/staged-files` merge without a conflict (`git merge-tree`).

### Done this round
- `9b0cb4429`: `kb-context.default-branches` asks `defaultBranch !== ''` where it asked
  `isBranchModelConfigured()`; the `isComplete` describe in `setup.routes.test.ts` is deleted.
- `d23935d8d`, `github-app.test.ts` (26): every round trip ends on `/deployment`; the
  repositories an installation reaches are asked of `connection.repositories()` (what
  `GET /spaces/repositories` uses) instead of the removed route; `repository` is out of the
  status; `answered()` lines and the "on a deployment that is set up" test are deleted;
  `githubRepository` is a former setting (internal, never on the screen).
- `setup.routes.test.ts` "does not take the former setting githubRepository": the test sent
  no value for it (an empty save, 200); it sends `acme/kb` now and gets the 400.
  `repository-source.test.ts`: six former settings.
- `c4fe85ba9` in `src/core/` (not on the first-spaces session's list): `spaces-whole-server`
  expects `source: 'mirror'`; `personal-spaces` finds the space through an Admin, since a
  space is listed only for whoever may read its folder.
- `workspace-paths-inside-the-repo`: `stagedFilesRoot = path.resolve(workspacesRoot, '..',
  'staged-files')` (`89a210ce6`) is not a workspace path; exempted by name. Not touched by
  the staged-files branch.
- Docs (`028ed3665`): no script test checks them; `test:scripts` passes.

### For the lead
- Still open from round 3: a read right after `merge_change_request` in a second repository
  answered 404 for a moment; `personal-folder-move` "a file that is not text" sometimes sees
  HEAD move (did not fail in rounds 3 and 4).

### Pins
None open. Production fixes: none this round. Production lint problems: none.

### Not run
Browser tests (`test:browser`), `pnpm ds:check`, `notices:check`.

## Round 3 (feature head `bdcbc38d1`; this branch at `7d615f12d` + this report)

### What CI would now say
| Job / step | Result |
|---|---|
| `lint` > `test:scripts` | passes |
| `lint` > ratchet against `origin/dev` | passes: "No changed file gained an ESLint problem." |
| `test` > `pnpm typecheck` | fails, only in core-frontend `modules/setup/__tests__/*` (46 errors in 4 files), owned by `test/deployment-page` |
| `test` > core-frontend | 6 files fail: `setup/__tests__/setup{,.github,.oidc,.deployment-rows}.test.tsx`, `settings/components/__tests__/DeploymentPage{,.rows}.test.tsx`; all six are fixed on `test/deployment-page` (not merged yet). 294 other files pass. |
| `test` > core-backend | passes, run per folder with 2 workers on Postgres 16 |
| `test` > mcp-core | passes (25 files, 502 tests) |
| `test` > hexis-mcp | passes (30 files, 348 tests) |
| `test` > server | passes (4 files) after `7d615f12d` |
| `hexis-mcp` job | passes (same suites) |

`test/ci-green` and `test/deployment-page` merge without a conflict (`git merge-tree`). Both
change `static-tenant-source.test.ts`; this branch carries that branch's version byte for byte.

### Done this round
- Lead's item 1 (`a22f9267c`): the 4 MiB pin is an ordinary test, with a page one byte
  over refused. `space-files-write-many.pg.test.ts` > "numbering cannot carry a text past the
  size limit" asserted the removed second check; it now asserts that a text at the limit
  whose id is numbered is kept one byte longer, and one more byte as sent is refused.
- Lead's item 2 (`434523725`): the six files build `KbContext` with the wanted values.
  Deleted as their subject is gone: plugins.tools ×2 ("…whatever layout is applied after
  registration"), branch-declaration "follows a default branch renamed in the settings on the
  next call", start-session.default-branch "names the branch in effect when called…",
  agents-file "says the same thing after a layout is applied…", and kb-context's
  `applyBranchModel` describe (its checks that still hold are construction tests now).
- Lint (`a82ab4b8a`): `draft-saves-into-queue.pg.test.ts:118` unused `_id`;
  `repository-source.test.ts:6` unused import `MANAGED_REPOSITORY_DIR`.
- Stale tests: `state-chokepoints` (lists the deleted `core/applied-everywhere.ts`);
  `static-tenant-source` (no default username in the row); `spaces.service.pg` (the first
  repository's row is read from the settings once, `dbb02f371`); `server-workers.pg` (no
  setup screen: a new deployment is open on every worker from its start).
- Timing: `plugins-on-nodes.pg` `change()` leaves out the access mirror's entry (a plugin was
  "listed twice"); `version-control.several-repositories.pg` waits for the merged page in the
  nodes (failed 1 run in 2 alone).

### For the lead (not changed in production)
- `version-control.several-repositories.pg.test.ts`: right after `merge_change_request`, the
  second repository's remote has the page, but `GET` of the file on its default branch
  answered 404 (read as `null`) for a moment. The test now waits for it. If a person must
  see a merge at once, that is a production gap.
- `personal-folder-move.pg.test.ts` > "…stays exactly as it was > a file that is not text":
  HEAD sometimes moves after the personal space is made (failed once in four folder runs
  since round 2, did not fail in round 3). The commit that moves it is not identified.

### Pins
None open.

### Not run
Browser tests (`test:browser`), `pnpm ds:check`, `notices:check`.

## Round 2 (merged `bb6b85e84`, then `4b36db4f2`; head after merge `0b03930eb`)

The results below are from before the merge of `4b36db4f2`.

### lint (would pass)
- Local ratchet at `05875cbce`: "No changed file gained an ESLint problem."
- Fixed (test files, `05875cbce`): `plugins-on-nodes.pg.test.ts:300` no-useless-escape;
  unused `vi` in `plugin-creation-display-name.test.ts:7` and `second-repository-space.test.ts:3`.
- Every test file changed since was linted clean with eslint.
- Production lint problems for the lead: none.

### test, per package
| Package | Result |
|---|---|
| core-frontend | passed: 307 files, 4768 tests (with fix `1f20684cc`) |
| core-backend | passed per folder, 2 workers, Postgres 16, except the flaky whole-server tests in `src/core/` (below); 1 pin |
| mcp-core, hexis-mcp | passed in CI (`hexis-mcp` job) |
| server | not run locally |

core-backend folders that failed at `bb6b85e84` and are now fixed (stale tests):
- `plugins/__tests__/plugin-provision.service.test.ts` (30): the service takes no commit
  driver since `7ee4d0d26`; every later argument had shifted. It writes and deletes
  through the workspace now: assertions on `writeFile`/`deleteFile`.
- `onboarding/__tests__/starter-pack.service.test.ts` (30): one `writeAbsent` per space
  since `3067537c2`, no lock-and-commit pipeline.
- `space-files/__tests__/space-files.pg.test.ts` (9): ids written on first save (`d9817426e`).
- `workspace/__tests__/workspace.tools.test.ts` (5), `start-session.default-branch.test.ts` (1):
  the first-run check calls `kindAt` and `defaultBranchFiles` (`a24436c34`); the fakes lacked them.
- `core/__tests__/personal-spaces.pg.test.ts`: id repair (`e152e6f8d`) may stamp the page.
- `change-queue/__tests__/change-runner.pg.test.ts` "three times…": failed entries are
  retried at every slow look (`8f6178d1f`). `personal-folder-move` pin unpinned (fixed by `8f6178d1f`).
- The lead's three named change-queue tests (`reviveApplying`, two "drainAll takes back…")
  pass at `bb6b85e84` without change.

### Pins
- `space-files/__tests__/space-files.pg.test.ts` > "keeps a page of exactly 4 MiB as sent,
  though the id it adds makes it longer" (`it.fails`). Produced: refusal 413
  `space-file-too-large`, `"edge.md" is larger than 4 MiB.` From `space-files.ts`
  `writeMany`: `withItsId(path, text)` runs before the size check, so a caller's text within
  the limit is refused. For the lead to decide whether that is intended.

### Production fixes for the lead to review
- `1f20684cc` fix: `useToolSource` mounted open on a path in no space stayed `idle`
  (shown by `useToolSource.test.tsx` > "fails without a read for a path no space holds…").
  Merged by the lead.

### Whole-server tests in `src/core/` (failed on every folder run, passed alone)
Cause: the access mirror writes each space's root `access.md` (`KnowledgeBase/`, `Skills/`,
`Plugins/`) once, as a change of its own, whenever its job gets to it. Under load those
commits landed inside the window the tests counted. Not a production fault. Fixed in the tests
(`e23a1ce8b`), which now count only their own commits and queue entries:
- `spaces-whole-server.pg.test.ts` "commits a generated access.md…" (6 where 4 was expected).
- `write-path-whole-server.pg.test.ts`, two tests (18 for 15; 12 for 14 and 15).
- `folders-whole-server.pg.test.ts`, folder DELETE and plugin rename (4 and 3 for 1).

After the fix, two runs of the whole folder: one passed, one failed on this test only:
- `personal-folder-move.pg.test.ts` > "…stays exactly as it was > a file that is not text":
  HEAD moves after the personal space is made (about 1 run in 3, also when run alone).
  Settling before taking HEAD did not cure it. The commit that moves HEAD is not identified
  yet. Still open.
- `plugins-on-nodes.pg.test.ts` > "a plugin made in the first repository's Skills space is
  listed at once, every time" (listed twice) failed once at `bb6b85e84` and not since.

### Owned elsewhere
- The frontend files under `modules/setup/__tests__`, `settings/components/__tests__/MarketplaceSection.test.tsx`,
  and the frontend typecheck: stale since `53a05f5cb`, `49b2cd200` and `4b36db4f2`. The
  `test/deployment-page` session owns them; expected red on CI until that branch is merged.

### Not run
- `server` package tests, browser tests (`test:browser`), `pnpm ds:check`, `notices:check`.
