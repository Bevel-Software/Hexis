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

## Round 2 (merged `bb6b85e84`, then `4b36db4f2`; head after merge `0b03930eb`)

The results below are from before the merge of `4b36db4f2`. Round 3 reruns everything on it.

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
