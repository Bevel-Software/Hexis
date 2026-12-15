# CI green 2: feat/spaces-and-nodes

Branch `test/ci-green-2`. Earlier rounds of this report are in its git history.

## 0. Current state

**Latest finished CI run: Test #4696 (run 49562103767), on 7d5c1f0e6.**
- lint and both hexis-mcp jobs passed.
- In the `test` job, mcp-core (502) and hexis-mcp (348) passed.
- core-frontend **failed on 1 of 4690 tests**: `workspace/hooks/__tests__/links-by-space-readers.test.tsx`. That file belongs to the links-by-space session; I left it alone.
- core-backend was not reached.
- Run #4697 (05f06b287) was in progress.

**On this branch since 7d5c1f0e6:**
- **The 9 tool-catalogue pins are ordinary tests again** (92768175a). They pass after 8013ad667: 256/256 across the 5 files.
- **`access.tools.test.ts` (9): setup, fixed (a948e834a).**
  - The suite mounted the tools with no space directory. Since 61efda926 the handler no longer turns the plain default name into `~primary~main`, so get_access and set_access asked the workspace of no branch and answered "You cannot read".
  - The suite now passes `fixedSpaceDirectory(kb, SPACES)` (Sales, Secret, Home) as `registerWorkspaceTools`' space directory, as the composition root does.
  - 12/12 pass, with no case refusing a readable path, so nothing is pinned.
- **`allowed-email-domains-live.pg.test.ts` (1): setup, fixed (fe51d3675).**
  - The panel's token was minted for `roles.yaml` at the repository root. That is in no space since 61efda926, so the embed placed it on the empty branch: `"Invalid branch name \"\": empty name"` from `EmbedService.placeOf` → `ReleasedPlaces.of`.
  - The suite also started with `boot: false`, so it had no space at all. `POST /api/spaces` then failed in `SpacesService.refuseNameOfFirstRepositoryEntry` (`git ls-tree` in a repository folder never cloned); that is setup too.
  - It now boots and mints for `KnowledgeBase/Panel.md`. 2/2 pass.
- **`bundle-dialect.e2e.test.ts` (1): setup, fixed (6699f65da).**
  - The plugin's servers expand through `configs/mcp/registry.json`, a top folder the suite gave no space. `compileMarketplace` gates `.mcp.json` on `readable(plugin.mcpServersPath)` → `ReleasedPlaces.ask`, which closes a path in no space.
  - A deployment from before spaces gets one space per top folder, so the suite now declares `configs` among its spaces. 3/3 pass.
- **Full core-backend pass on this head: running.** I'll add its results here, expecting listing tests to follow 0ca8a15e4.

**Left to their sessions:** `embed.tools.test.ts`, `branch-declaration.test.ts`, `agent-tool-space-paths*`, `FileExplorer*.test.tsx`, `md-links-rooted.test.ts`, `links-by-space-readers.test.tsx`, and the test files of no deployment default branch, personal skills in the marketplace, retention, restoring a deleted file, and pictures by space.

**Known load-only flakes in core-frontend (pass alone):** `AppChrome.test.tsx` "closes a manually opened sidebar after a narrow-screen navigation", and `ChangeRequestDialog.brings-itself-up-to-date.test.tsx` "on a deleted file". I have not found a cause.
