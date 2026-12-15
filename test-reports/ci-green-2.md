# CI green 2: feat/spaces-and-nodes

Branch `test/ci-green-2`, cut from `feat/spaces-and-nodes` at 32e1287b3.

## 0. Where CI stands (read first)

**Latest finished run: Test #4691 (run 49555153005), on bf3b12e5c.** lint and both hexis-mcp jobs passed. In `test`, mcp-core (502) and hexis-mcp (348) passed. **core-frontend failed: 8 of 4665 tests, in 4 files**, so core-backend was not reached:
- `PersonalSpacePage.test.tsx` (5): passes on the head I merged (7e42ad219). It was fixed upstream.
- `useCreatePage.test.ts` (1) and `CoreAppShell.root-claims.test.tsx` (1): both follow 1965e8ef5 ("the interface has no first repository"). **Updated (20fde8ef4):**
  - With no space in the address, a new page goes to the first Knowledge space of the repository the workspace is on.
  - An app claims a root folder by its name in whichever repository holds it, so a space of another repository over `Agents` opens in the agents app.
- `links-by-space-readers.test.tsx` (1): belongs to the links-by-space session; left alone.
- **Locally on 7e42ad219 plus my commits: core-frontend 4689/4690 pass.** The one failure is `links-by-space-readers`.

Runs #4692–#4694 were still in progress. Runs #4687–#4690 had also failed.

### A production fault on the head, pinned: the released tool catalogue is empty (since 61efda926)
- **Where:** `ToolManualService.scanDisk(branch = '')` calls `workspaceService.getOrCreateForBranch('')` first. That throws on the empty name, and the catalogue path (`workspaceFailure: 'empty'`) answers it as an empty scan.
- **What a person sees:** `GET /api/tools` answers `{"tools":[],"invalid":[]}` even with a `.tool` in every Skills & Tools space, and stays empty 60 s later. Tools in plugins answer "No such tool."
- **How I know:**
  - In a worktree, the parent aca6cf32d passes and 61efda926 fails; so do 2dbd47c85 and b424768e8 after it.
  - With `wsId = branch === '' ? '' : …` as a temporary local change, all 9 failures pass: tools-over-nodes ×2, plugins-on-nodes ×3, personal-space-catalogue ×2, tool-document-not-kept ×1, read-only-hint ×1.
- **Why I didn't fix it:** `inClaimOrder(wsId, …)` dates a namespace clash with `history.heldSince(wsId, …)`. The released catalogue spans every repository, and which workspace that should be is a design choice, so the fix is not certain.
- **What I did:** pinned the 9 with `it.fails`, the call and answer in each comment (34839dbe6). This is the no-deployment-default-branch session's commit.

### Also broken by 61efda926, not mine, not changed
All four pass at aca6cf32d and fail at 61efda926:
- `access.tools.test.ts` (9): get_access/set_access answer "You cannot read …" (403) on paths the caller can read.
- `embed.tools.test.ts` (11): the session updated this suite in 776911a46.
- `allowed-email-domains-live.pg.test.ts` (1).
- `bundle-dialect.e2e.test.ts` (1).

### Mine, fixed this round
- `git.service.worktrees.test.ts` (7), which I had missed (e4dd0bcb2):
  - `testKbContext()` says `main`, so the suite's own default branch `current-company-state` was read as a draft.
  - Five cases opened drafts as worktrees, which 4fa0b2562 removed, so they go.
  - The administrator case now runs on the default branch's worktree and keeps its rule.

**First run of PR #655 whose `test` job gets past core-frontend: Test #4671 (run 49544744550), on 8b161ccfe**, at 12:54Z.
- mcp-core: 25 files, 502 tests, all passed. hexis-mcp: 30 files, 348 tests, all passed. core-frontend: **310 files, 4667 tests, all passed.**
- **core-backend: failed. 59 of 607 files failed: 359 failed, 9750 passed, 40 skipped (10149).** apps/server was not reached.
- 8b161ccfe had my branch only up to the core-frontend fixes, so most of those 359 are the core-backend failures fixed on this branch since then (sections 2 and 4). A full core-backend pass on the current head is the next step.
- Runs #4672–#4675 (2dbd47c85, ea43297b0, 2e88a86a3, 7b4d2d09a) finished as failures; I have not read their logs yet.

## 1. Failing CI job (first look)

Last completed run: Test #49531600439 on 4c15a73d9 (runs on 26396f25d and 32e1287b3 were still in progress when I read this).
Jobs: lint passed, hexis-mcp (Node 22) passed, hexis-mcp (Node 24) passed, **test failed** at step `pnpm -r --reporter-hide-prefix run test`.

In the test job, by package and in CI order:
- packages/mcp-core: 25 files, 502 tests, all passed
- packages/hexis-mcp: 30 files, 348 tests, all passed
- **core-frontend: FAILED.** 2 of 308 files failed; 191 of 4682 tests failed:
  - `src/modules/workspace/components/__tests__/FileExplorer.test.tsx`: 183 failed (e.g. "Unable to find an element with the text: brief.md", "no `file-explorer-file-input`", "no Add files button")
  - `src/modules/workspace/components/__tests__/FileExplorer.spaces.test.tsx`: 8 failed (e.g. "expected space-list to be null", "Unable to find text: Data / Knowledge")
- Never reached: core-backend, shared, apps, and anything after core-frontend.

Both failing files are `FileExplorer*.test.tsx`, which another session owns, so I leave them alone.
In that run, `LibraryRoutes.test.tsx` and `FileViewer.test.tsx` did NOT fail.

## 2. Local reproduction (at 32e1287b3 + my commits, 2 workers, postgres 16)

### core-frontend (CI's failing package)
Full run at head: 6 of 308 files failed, 53 of 4650 tests failed.
- `KbPageHeader.test.tsx` 33/33 failed and `HeaderAlignment.test.tsx` 12/17 failed. Both threw `useLocation() may be used only in the context of a <Router>`. Cause: since 26396f25d (an intended change), KbPageHeader calls `useSpaceLocation()` so that Copy path gives the space form, and the tests rendered it with no router. **Fixed (test):** both now render inside `MemoryRouter` (7221afe17). Result: 33/33 and 17/17 pass, and typecheck is clean.
- `ChangeRequestDialog.brings-itself-up-to-date.test.tsx`: 1 failed in the full run but passes when run alone, so it is load-flaky. Not changed.
- `kb-routes.test.tsx` 4 failed (`resolveKbHref` …: "expected { kind: 'workspace', …(4) } to deeply equal …(3)"), and `md-links-parity.test.tsx` 1 failed. These are link tests in the `test/links-by-space` scope, so I left them alone.
- `FileExplorer.test.tsx` 2 failed. Another session owns this file, so I left it alone.
- `LibraryRoutes.test.tsx` and `FileViewer.test.tsx` both PASS at this head; they were already fixed upstream.

### core-backend: the known items
- `version-control.tools.store-reads.test.ts` (1 test) failed at `expect(await exists(checkoutDir())).toBe(true)` after `ws.getOrCreateForBranch(DRAFT)`. A draft has no working copy (intended), so the comparison against a checkout could never run. **Updated (test, 479c2ff13):** opening the draft's workspace makes no checkout, and every read answers the same as before. 1/1 pass.
- `drafts-without-working-copy.pg.test.ts`, "retires the source branch of a change request merged into a draft…": this was a stale `it.fails` ("Expect test to fail"). The fault was fixed in production in 5a55c8104 (retireMergedSourceBranch uses the repository's default branch when the target is a draft). **Unpinned (b1463dbde).** It passes.
- `spaces-whole-server.pg.test.ts`, the 0.46 repository test: it expected the commits `[…marker, Seed]` but got `["Reorganise Plugins/ to the Agent Plugins layout", Seed]`. Cause: 1b95fb408 deliberately brought back the one-time layout migration at the first start on this release (UPGRADING.md). In one commit it writes `Plugins/Old Kit/plugin.json`, moves `kit/` and `prospecting/` under `skills/`, and includes the distribution's marker. **Updated (test, 656e84e90):** it now asserts that migration, the seed bytes at their new paths, both plugins listed, and the marker note in the commit body. The 2 pg files: 46/46 pass.

### core-backend: other groups
- `src/__tests__ contracts shared state-* supervisor tenancy`: 59 files, 643 tests, 1 failed: `shared/__tests__/git-blob-sha.test.ts` "is the only shipped code that builds a blob header" got `['shared/git-blob-id.ts']`. b21ca365b added a second, SHA-1-only blob-header builder. **Fixed (production, `fix:` 624e5c050):** `gitBlobIdOf` now delegates to `gitBlobSha`, with the same SHA-1 id. Guard and merge-texts tests: 12/12 pass; tsc and eslint are clean.
- `src/core` (2 workers): 43 files, 22 failed in 9 files. `agent-tool-space-paths` (6) belongs to another session, and `spaces-whole-server` (1) is fixed above. The rest are being rerun (below).

Merged the new head of `feat/spaces-and-nodes` (91b114482) into this branch (87a4dc9e7); it merged cleanly.

### core-backend: src/core, rerun of the 7 files with failures (2 workers): 16 failed, all reproducible
- `plugins-on-nodes.pg.test.ts` (2): `POST /api/plugins/personal` and `POST /api/knowledge/personal` both answered 404. Those routes were removed on purpose (replaced by `/…/personal-space`). **Deleted the 2 cases (a0f142684).**
- `first-repository-whole-server.pg.test.ts` (2):
  - "a new deployment keeps its first repository itself": expected a `primary` row and got null. 2d63217bf ("A new deployment makes no repository") changed this on purpose. **Updated (a0f142684):** the test now expects no row and no `backups/managed-repository` folder, and still checks setup is complete with no host attempts.
  - "keeps its own repository on main when the settings name one on a host without a default branch, and says why": **PINNED with `it.fails` (a0f142684), possible fault.** The start runs with `settingsEnv { GIT_MODE: 'token', KB_REPO_URL: <host>/kb.git, GIT_TOKEN }`, with no row and no managed folder. Answer: `firstRow` is null, and the warning "…without a default branch…; the deployment keeps its own repository…" is never logged (only "The environment still sets …" is). Cause: `create-core-services.ts` `fromBeforeSpaces` = row exists || `formerRepository.facts.source === 'external'` || managed folder exists. Settings that name a host repository with no default branch are not `external`, so the deployment counts as new. 2d63217bf says "its settings name a repository on a host" marks a deployment from before spaces. Whether that should include this case is for the lead to decide.
- `grep-documents-on-nodes.pg.test.ts` (4): C1 eml and C4b in both kinds of space were stale `it.fails` (they pass now). **Unpinned (f77f4be13).**
- `save-meets-git-whole-server.pg.test.ts` (4): the two "PINNED: … a change request from the draft into main is opened" cases were stale (they pass now), and **I unpinned them**. Their two neighbours asserted `requests == []` and the log line "no change request could be opened…". **Updated** them to expect the draft's change request (`~primary~<draft>`). 31/31 pass (f77f4be13).
- `tools-over-nodes.pg.test.ts` (2): grep on `Docs` expected no match in `memo.docx`. a598a8957 ("A search on a default branch looks inside documents again") changed this on purpose. **Updated (03ae3e077):** the test now expects matches, only in memo.docx, containing the memo text. 216/216 pass.
- `move-links-on-nodes.pg.test.ts` (2): B "tool, plain names" in a space kept by Hexis was a stale pin, and **I unpinned it**. A2 "a folder moved" failed now and then with `expected 9 to be 8`. The extra commit is "Update access.md from the access settings" (bevel-workflow), the access mirror's own commit from an earlier case's grant, landing between the count and the move. This is a race in the test, not in move_file. **Fixed (test):** `commitCount` leaves the mirror's commits out. 35/35 pass, twice (f55e18996).
- Left alone: `agent-tool-space-paths.pg.test.ts` (6 failed) belongs to another session.

## 3. CI again, at aca6cf32d (after the lead merged this branch)
Run 49540008151: lint and both hexis-mcp jobs passed; `test` failed in core-frontend (16 failed of 4670 tests, 3 files); later packages were not reached.
- `HeaderAlignment.test.tsx` (12): "You cannot render a <Router> inside another <Router>". The links-by-space fix (a `MemoryRouter` around `PageHeader`) and mine (a router on every render in the file) both landed. **Fixed (test, e1004bb43):** I removed the inner one. 17/17 pass.
- `header-band.test.ts` (3): it still listed `modules/library/components/PersonalPluginPage.tsx`, which 671cdeb4f removed on purpose (ENOENT, and the list was 9 where 8 exist). **Fixed (test, e1004bb43):** removed it from `HEADER_ROWS`. Passes.
- `AppChrome.test.tsx` "closes a manually opened sidebar after a narrow-screen navigation" (1): fails only under load. In CI and in my full local run it says "expected expanded, received collapsed" right after the Toggle sidebar click (line 125). It passes alone, and 8 runs alongside a load run did not reproduce it. **Cause not found; not changed.** One hypothesis (late happy-dom media-query events re-running AppChrome's collapse effect) does not hold: happy-dom only sends `change` when the match differs.
- Full core-frontend locally on d3a093920 + e1004bb43: 310 files, 2 failed of 4668: the AppChrome test above, and `ChangeRequestDialog.brings-itself-up-to-date` "on a deleted file" ("Unable to find /This request DELETES this file/"), which is also load-only and passes alone.

## 4. core-backend src/modules (2 groups, 2 workers), at d3a093920
First pass: group A (access…kb-sync) 154 failed of 2208, in 7 files, all under `diff/`; group B (marketplace…write-access) 76 failed of 6611, in 19 files. All of them reproduced when rerun alone. Causes and fixes:
- **The review against a backup folder was removed (3758ff149)**, along with `rejectOne`, `resetBackup`, `syncFromDisk`, `markUserDeleted` and DiffService's backup root (a4e3546b4):
  - Deleted `diff.service.test.ts`, `diff.service.seed-atomicity.test.ts`, `diff.service.worktree.test.ts` and `diff.service.store-reads.test.ts`, which tested only that review.
  - `diff.service.draft-review.test.ts` now builds DiffService as production does. Its "removes copies left from when the draft had a checkout" case is now "forgets a draft that is deleted".
  - **Note for the lead:** nothing removes old `backups/<workspace>` copies any more, so they stay on disk on upgraded deployments.
  - `diff.routes.rejectPathsLocked.test.ts` is rewritten around the `draftWriter` parameter: the plan goes to the writer as one batch, there is no writer on a default branch, the holder is named whole, and other failures are one VersionControlValidationError.
  - `git-internals.security.test.ts`: the route half had a stale constructor. In the service half, DiffService now refuses before resolving on a default branch, so it now runs as on a draft, reading the real folder with its links. A path the git-folder rule let through would be read, and the test checks that no read happens. 144/144 pass.
- **The old personal folders were removed (8ca490cb6)** (5bcd1db6b):
  - Deleted the `ensurePersonalPlugin` / `ensurePersonalKnowledgeFolder` / `POST /plugins/personal` / `/knowledge/personal` cases in personal-folders, plugin-creation-display-name, plugin-provision, plugins.routes, plugins.tools and plugin-creation-refusal.
  - The bot-connection cases now probe `my_plugin` at `/plugins/personal-space`. 209/209 pass.
- `branch-declaration.test.ts` (5): its harness was not wired the way the composition root is since 6fe5da209. Production checks existence only for a branch reference, reads drafts from the repository's objects, and writes them through `draftWrites`. **Wired the harness the same way and named branches by reference** (94028d22c). A missing branch is still 404, and the answer names it plainly. 25/25 pass.
  - Side note: `tool-context.ts` says that without `draftWrites` a draft write "makes its checkout first, as before". It now throws instead. Production always passes `draftWrites`, so only that comment is stale.
- Store-read suites (skills ×2, git.service ×3) and `merge-in-store` (2): they compared answers against a draft checkout, which no longer exists. **Updated** them to expect no checkout and the same answers (62ed2feb7).
- `apply-failure.test.ts` (4): the `/for-me` route asks `workspaceService.landingBranch()` first (2d63217bf), and the stub lacked it, so it answered 500. Added it to the stub. `tool-manuals.service.test.ts` (1): `listDeclaredOnlyOnBranch` opens a draft as a read since fab5d0547, which makes nothing, so the test now asserts only the empty answer (412054fe5).
- `workspace.service.test.ts` (2): the diff-baseline case went with the removed review, and the unzip case now checks the file landed. `app-saves-without-checkout.pg` (1): opening the draft makes no checkout. `folder-zip-access` (2): `access.md` is never content (PLATFORM_HIDDEN, 6a13f07e6), so archives no longer carry it (d26ff6ae9).
- `qualified-checkout-folders` (1) and `repository-folder-move` (6): since fab5d0547 the start commits a default branch's uncommitted files, which the tests expected to stay untracked. **Updated:** they now find the file in HEAD (ea2225d0c).
- Left alone: `workspace/__tests__/md-links-rooted.test.ts` (1 failed, "an image root link in the space form is followed too"), which belongs to the links-by-space session.

## 5. apps/server, mcp-core, hexis-mcp
- mcp-core: 25 files, 502 tests, all passed. hexis-mcp: 30 files, 348 tests, all passed.
- apps/server: 7 of 27 failed, all in `server-workers.pg.test.ts`. Every write to `KnowledgeBase/...` answered `space-not-found` because a deployment has no space until one is made (2d63217bf). **Fixed (test, efe733808):** `connect()` makes the Knowledge space "KnowledgeBase" with `POST /api/spaces` through one worker. 10/10 pass, so a space made through one worker is read and written through all three.
- packages/shared has no test script.

## 6. Since the lead's decisions (head 969829ca8)
- **Pin replaced (f9c0f8f3c).** "makes no repository when the settings name one on a host without a default branch and nothing was kept, and says the settings are ignored": no row, no `backups/managed-repository`, exactly one warning ("The environment still sets what used to name the deployment…"), no token in the logs, setup complete, no attempt on the host. The file's 6 tests pass.
- **`fix:` 41826203e (comment only):** `tool-context.ts` now says that without `draftWrites` a tool call on a draft fails, a read as well as a write, because a draft has no working copy.
- **The file-body commit (969829ca8):**
  - **`refactor:` 833798539.** The `placeOf` closure in `create-core-services.ts` moved, unchanged, to `code-mode/file-bodies.ts` as `spaceFilePlaces(releasedPlaces, kbDirName)`, so it can be tested against the real `ReleasedPlaces`.
  - **Tests (d93b6b8a8).** The stub now gives `placeOf`. New cases:
    - a space that is a repository of its own reads in that repository's default branch at its path there;
    - a folder space of the shared repository named "Handbook" over folder `KnowledgeBase` reads under the folder, and `KnowledgeBase/...` itself is refused;
    - a path in no space is refused, with nothing asked or read;
    - a personal space is refused, with nothing asked or read;
    - a closed file is refused exactly as a missing one, and is never read.
  - 22/22 pass, and `code-mode` plus the MCP file-body e2e pass 61/61.
  - **Note:** personal spaces are kept in the database only (D33, `repositoryKey: null`). So a person cannot send a file of their own personal space as a tool call's body: they get the "not a file you can read" refusal. That is what the commit specifies; I'm flagging it in case it is not what you want.
- Leaving these to their sessions: `branch-declaration.test.ts`, and the test files of 61efda926 (no deployment default branch), personal skills in the marketplace, retention, restoring a deleted file, and pictures by space (ea43297b0).
