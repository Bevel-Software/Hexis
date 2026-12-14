# test/branch-form: round report

Rewritten each round. Owner: the branch-form test agent.

## Where this round stands

- Branch head: see the commit that carries this file (`git log -1 test-reports/branch-form.md`).
- Feature head merged in: `c26e52ce7` (`feat/spaces-and-nodes`).
- CI read: pull request 655, workflow "Test", run 49311950099, on `c26e52ce7`.
  That head does not hold this branch's last commits (`10730a558` and after);
  they reach CI when the lead merges this branch.

## What CI said on run 49311950099

| Job | Result | Where it stopped |
|---|---|---|
| test | failure | `pnpm typecheck`, in `apps/server`, so no test suite ran |
| lint | failure | `pnpm lint:check --base origin/dev` |
| hexis-mcp (Node 22) | success | |
| hexis-mcp (Node 24) | success | |

### typecheck

`apps/server/src/shell.ts(18,7): error TS2344: Type '"patternMatcher" | ... | "pluginJoinRequestJobs"' does not satisfy the constraint 'keyof ShutdownDeps'.`
`ddb7853ac` ("Access rules live in the database") took the plugin join-request
jobs out of the stop sequence; the shell still named the key. Fixed in
`a71e90b1d` (production, below) and its test in the next commit.

### lint (the ratchet against `origin/dev`)

Every file that gains a problem is production code; none is a test file.
Left to the lead:

- `packages/core-backend/src/modules/access/access-resolver.ts`
- `packages/core-backend/src/modules/plugins/plugin-links.ts`
- `packages/core-backend/src/modules/plugins/plugin-rename.service.ts` (`'kb' is assigned a value but never used`, line 163)
- `packages/core-backend/src/modules/plugins/plugins.service.ts`
- `packages/core-backend/src/modules/secrets-vault/secrets-vault.routes.ts`
- `packages/core-backend/src/modules/version-control/git/git.service.ts` (`PRIMARY_REPOSITORY_KEY` unused, line 85; five `bevel/no-worker-local-state`, lines 388, 389, 391, 408, 410, 4838)
- `packages/core-frontend/src/modules/library/components/skill-page/SkillPage.tsx` (five `react-hooks/exhaustive-deps` warnings: `homeBranch`)
- `packages/core-frontend/src/modules/library/hooks/useToolSource.ts` (`react-hooks/set-state-in-effect`, line 68)

Run locally with `node scripts/lint-ratchet.mjs --base origin/dev` (14 errors, 5 warnings).

## Production fixes for the lead to review

- `a71e90b1d` fix: the server shell names no join-request jobs to stop.
  One line out of `apps/server/src/shell.ts` (`ShellGraph`). Shown by CI's
  typecheck on run 49311950099. Its test, `apps/server/src/__tests__/shell.test.ts`
  ("…release order"), no longer gives the shell join-request jobs nor expects
  `jobs.stopSweeping` / `jobs.drain` in the order.

## Fixed in tests this round (and the round before, not yet on CI)

- First-run note: the three tests of an older deployment expect the space path
  (`KnowledgeBase/`), intended (`90d60151f`).
- `b9c99e07e`: "a page saved without its id gets the same id back" is an
  ordinary test; the `taken` fakes take the file and leave its own node out;
  two new `id-repair` tests.
- `2161b6d50`: "uses again the space an interrupted try made, and asks the
  question again" is an ordinary test. Its last assertion (line 758) failed
  because the harness did not discard a failed batch's new files, as the reset
  to HEAD does; the fake `releaseLockNoCommit` now does. A failed record leaves
  the question open, and the same choice completes it.
- `16f385de2`: pack texts carry their ids; `withItsId` tested through the
  module index.
- `864690236` and `b34e9d7a8`: `useCreatePage`, `useKnowledgeWriteTarget(null)`,
  `GetStartedColumn` (no storage step; pack judged by the server; no
  Knowledge space draws without "Write your first page"; mid-switch it offers
  no New page), `FileExplorer` (only a checkout with nothing outside the
  spaces loses its tree), `FileViewer` ("Create your first space.").
- eslint over the backend test files: 0 errors (was 201 in 81 files).

## Pins that still hold

1. `packages/core-backend/src/modules/tool-helpers/__tests__/can-write.tools.test.ts`,
   "judges the files as COMMITTED on the default branch: a bundled file deleted
   on disk but not committed still counts". Kept by the lead's decision.
2. `packages/core-backend/src/modules/workspace/startup/__tests__/kb-startup-runner.worktrees.test.ts`,
   "leaves both folders of a cut-short conversion alone when the worktree's link
   cannot be read (EACCES is not absence)". An earlier session's pin: the
   startup warning prints a branch reference where the git name is expected.
   Runs only off Windows and not as root (`it.skipIf(...).fails`).
3. Same file, "names a working copy whose link cannot be read, leaves it as it
   is, and looks again at the next boot". An earlier session's pin, no comment
   in the file; same conditions.

## Skipped

- `packages/core-backend/src/modules/mcp/__tests__/mcp.e2e.test.ts`,
  "per-request overhead (reported, not asserted) › measures tools/list and
  tools/call latency against a warm process": `describe.runIf(process.env.MCP_PERF === '1')`,
  a measurement that asserts nothing, run on request only.

## Left to other test agents

- `test/repository-folder` (`db8175826`): at the last local run 81 tests in 18
  backend files failed on the first repository's folder: `shared/__tests__/repository-dirs.test.ts`,
  `version-control/git/__tests__/node-git-runner.repositories.test.ts`,
  `version-control/git/__tests__/git.service.store-reads.test.ts`,
  `version-control/git/__tests__/git.service.merge-in-store.test.ts`,
  `version-control/agent-tools/__tests__/version-control.tools.store-reads.test.ts`,
  `spaces/__tests__/repository-folders.test.ts`, `spaces/__tests__/space-source-change.pg.test.ts`,
  `diff/__tests__/diff.service.draft-review.test.ts`, `diff/__tests__/diff.service.store-reads.test.ts`,
  `skills/__tests__/skills.service.store-reads.test.ts`, `workspace/__tests__/app-saves-without-checkout.pg.test.ts`,
  `workspace/__tests__/store-locking-filesystem.test.ts`, `workspace/__tests__/workspace.service.floating-reads.test.ts`,
  `workspace/__tests__/workspace.service.store-reads.test.ts`, `workspace/__tests__/workspace.tools.draft-search.test.ts`,
  `workspace/__tests__/workspace.tools.store-reads.test.ts`, `workspace/startup/__tests__/kb-startup-runner.store.test.ts`,
  `workspace/startup/__tests__/kb-startup-runner.worktrees.test.ts` (4 of its tests).
- `test/default-branch-map` (`7463d4d81`) and `test/personal-folder-move`
  (`c26e52ce7`): nothing seen yet; CI ran no suite on their head.

## Next

CI's suites have not run on this feature yet (typecheck first). Once the lead
merges this branch, the next run is read for test failures.
