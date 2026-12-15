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

## 2. Local reproduction

(in progress)
