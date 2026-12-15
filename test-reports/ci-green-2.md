# CI green 2: feat/spaces-and-nodes

Branch `test/ci-green-2`, cut from `feat/spaces-and-nodes` at 32e1287b3.

## 1. Failing CI job (read first)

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
