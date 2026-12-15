# Test report: no personal plugin (commit 671cdeb4f)

Branch `test/no-personal-plugin` from `feat/spaces-and-nodes` @ `671cdeb4f`.

## Part 1: typecheck
- `pnpm exec tsc --noEmit -p .` in `packages/core-frontend`: 24 errors in 9 test files before, 0 after (needs `packages/shared` built first).
- Deleted tests of the removed row/page/filter: `personalPluginName` (LibraryCard), own-space no-menu (card-row-menu), `ungrouped` round-trip (library-paths), `ungrouped` filter asserts (link-membership, status x2), "opens its change request from your own space" + `renderYours` (pending-tools).
- Fixed: plugin-entries (no `personalLabel`, no `null` row; Everything/Owned by me now assert no personal row), owner-pill (Owned by me count drops the personal row: 3 -> 2), PluginsSidebar (Everything instead of `ungrouped`).
