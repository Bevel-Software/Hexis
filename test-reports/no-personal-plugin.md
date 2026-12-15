# Test report: no personal plugin (commit 671cdeb4f)

Branch `test/no-personal-plugin` from `feat/spaces-and-nodes` @ `671cdeb4f`.

## Part 1: typecheck
- `pnpm exec tsc --noEmit -p .` in `packages/core-frontend`: 24 errors in 9 test files before, 0 after (needs `packages/shared` built first).
- Deleted tests of the removed row/page/filter: `personalPluginName` (LibraryCard), own-space no-menu (card-row-menu), `ungrouped` round-trip (library-paths), `ungrouped` filter asserts (link-membership, status x2), "opens its change request from your own space" + `renderYours` (pending-tools).
- Fixed: plugin-entries (no `personalLabel`, no `null` row; Everything/Owned by me now assert no personal row), owner-pill (Owned by me count drops the personal row: 3 -> 2), PluginsSidebar (Everything instead of `ungrouped`).

## Part 2: suites (`vitest run --maxWorkers=2` on modules library, onboarding, toolbar)
- Before: 9 failed / 1304 (5 LibraryRoutes, 1 library-paths, 3 onboarding), all asserting the old row/page/exit.
- After: 78 files, 1308 tests pass (2 of them are `it.fails` pins below). ECONNREFUSED 127.0.0.1:3000 log noise is pre-existing (space-file fetches), not failures.
- Changed: LibraryRoutes (Everything/Owned by me/loading/Private assert no personal row; `/yours` test is now the redirect; `your own space` title-ink case deleted), library-paths (old personal folder named like a plugin), onboarding (Done, skip link and registry fallback land on `/personal/skills`).

## Part 3: new tests (rendered)
- Everything and Owned by me: no "Personal plugin" row or text (LibraryRoutes).
- `/skills-and-tools/yours` lands on `/personal/skills` (LibraryRoutes).
- Welcome page default exit (Done and skip link, with and without a registry) lands on `/personal/skills` (onboarding).
- An item in no plugin (`Skills/scratch`) is a card on Everything and a row on its space's page (`/skills-and-tools/Skills`), with no personal row (LibraryRoutes: spaces).
- `library/__tests__/no-personal-plugin.test.ts`: search and an item's way home never say "Personal plugin" or `/yours`.

## Pins (`it.fails`, in `no-personal-plugin.test.ts`)
1. Search and the item page name an old personal folder differently. Item `Plugins/personal-u1/skills/notes` with no catalog plugin: search location is "Skills & Tools" (`pluginNameForPath` in `utils/plugin-summary.ts:30` still returns null for `isPersonalPluginFolder`), the item page's back link says "personal-u1". The commit says it is "named like any plugin"; only the item page does.
2. An item under the new personal dir (`Plugins/personal/u1/skills/notes`, no resolved identity): `libraryHomeForItemPath` sends it to `/skills-and-tools/plugins/personal`, labelled "personal". `personal` is the folder holding everyone's personal folders, not a plugin, so the item page's breadcrumb (SkillPage.tsx:650, ToolPage.tsx:96) leads to a plugin page nothing answers. Before the commit it went to `/yours`. Where it should go now (personal space?) is a product call, so pinned, not fixed.

## Production fixes
- None. No small fault I was certain of; the two above are pinned.

## Still naming a personal plugin / dead code (for review, not changed)
- Dead: `PersonalAddDialog.tsx` (only user was `PersonalPluginPage`; its copy "It lands in ${name}. Yours alone until you add it to a plugin." would still reach a person if reused) and its test `PersonalAddDialog.test.tsx`.
- Dead: `isUngrouped` (`utils/status.ts:300`), used only by `link-membership.test.ts`; its doc at status.ts:284/296 still speaks of the ungrouped view.
- Dead branch: `countKind(..., plugin: null, ...)` in `utils/plugin-entries.ts:112`; every caller passes a name. Type could be `string`.
- `utils/personal-plugin.ts` now only holds `displayFirstName`: misnamed file (exported from `library/index.ts:29`).
- `isPersonalPluginFolder` uses: `plugin-summary.ts:30` (cause of pin 1), `LibraryLayout.tsx:161` (refuses "Create plugin" in personal folders; still valid as the endpoint refuses them). `isPersonalPluginDir` in `GetStartedColumn.tsx:81` still valid (server may list personal plugins).
- Stale comments describing the removed row/page: `plugin-entries.ts:49,51,108`, `PluginRows.tsx:24,106`, `PluginIndexRow.tsx:35`, `PluginsSidebar.tsx:310`, `LibraryLayout.tsx:57`, `plugin-page-parts.tsx:17,164`, `library-paths.ts:257`, `toolbar/search/sources.ts:81`, `WelcomePage.tsx:44,124` ("own shelf").
- `RenamePluginDialog.tsx:49` tells a person `"personal" and "personal-" are reserved for personal folders`: still accurate (server reserves them), noted only.
- `space-address.ts:61` still reserves the `yours` segment: needed for the redirect.
- Test helper `TEST_PERSONAL_GROUP = 'Personal plugin'` kept, comment updated: tests now assert it is absent.

## Not run
- Backend, e2e, and the whole frontend suite (only the three modules). `packages/shared` had to be built before tsc resolved it.
