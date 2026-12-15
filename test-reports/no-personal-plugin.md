# Test report: no personal plugin (commit 671cdeb4f)

Branch `test/no-personal-plugin` from `feat/spaces-and-nodes` @ `671cdeb4f`.

## Part 1: typecheck
- `pnpm exec tsc --noEmit -p .` in `packages/core-frontend`: 24 errors in 9 test files before, 0 after (needs `packages/shared` built first).
- Deleted tests of the removed row/page/filter: `personalPluginName` (LibraryCard), own-space no-menu (card-row-menu), `ungrouped` round-trip (library-paths), `ungrouped` filter asserts (link-membership, status x2), "opens its change request from your own space" + `renderYours` (pending-tools).
- Fixed: plugin-entries (no `personalLabel`, no `null` row; Everything/Owned by me now assert no personal row), owner-pill (Owned by me count drops the personal row: 3 -> 2), PluginsSidebar (Everything instead of `ungrouped`).

## Part 2: suites (`vitest run --maxWorkers=2` on modules library, onboarding, toolbar)
- Before: 9 failed / 1304 (5 LibraryRoutes, 1 library-paths, 3 onboarding), all asserting the old row/page/exit.
- After: 78 files, 1308 tests pass (at the time 2 were `it.fails` pins, since replaced by plain tests). ECONNREFUSED 127.0.0.1:3000 log noise is pre-existing (space-file fetches), not failures.
- Changed: LibraryRoutes (Everything/Owned by me/loading/Private assert no personal row; `/yours` test is now the redirect; `your own space` title-ink case deleted), library-paths (old personal folder named like a plugin), onboarding (Done, skip link and registry fallback land on `/personal/skills`).

## Part 3: new tests (rendered)
- Everything and Owned by me: no "Personal plugin" row or text (LibraryRoutes).
- `/skills-and-tools/yours` lands on `/personal/skills` (LibraryRoutes).
- Welcome page default exit (Done and skip link, with and without a registry) lands on `/personal/skills` (onboarding).
- An item in no plugin (`Skills/scratch`) is a card on Everything and a row on its space's page (`/skills-and-tools/Skills`), with no personal row (LibraryRoutes: spaces).
- `library/__tests__/no-personal-plugin.test.ts`: search and an item's way home never say "Personal plugin" or `/yours`.

## Pins: accepted by the lead, now plain tests (`no-personal-plugin.test.ts`)
Folders from before personal spaces move into the personal space when it is first made, so these answers stand:
1. `Plugins/personal-u1/...` with no catalog plugin: search says "Skills & Tools"; the item page's way home says "personal-u1" (`/skills-and-tools/plugins/personal-u1`).
2. `Plugins/personal/u1/...` with no resolved identity: the way home is `/skills-and-tools/plugins/personal`, labelled "personal".

## Production changes
- `refactor:` commit `29615f239` (for review like a fix): deleted `PersonalAddDialog.tsx` and its test, `isUngrouped` and its use in `link-membership.test.ts`, the null branch of `countKind` (now `plugin: string`); renamed `utils/personal-plugin.ts` to `utils/display-first-name.ts` (export in `library/index.ts`); fixed the stale comments in plugin-entries, status, PluginRows, PluginIndexRow, PluginsSidebar, LibraryLayout, plugin-page-parts, library-paths, NewSkillPanel, toolbar/search/sources, WelcomePage. Typecheck clean; library, onboarding, toolbar suites green (1300).
- Kept on purpose: `isPersonalPluginFolder` in `plugin-summary.ts:30` (gives answer 1 above) and `LibraryLayout.tsx:161`; `isPersonalPluginDir` in `GetStartedColumn.tsx`; the RenamePluginDialog reserved-name sentence; the `yours` segment in `space-address.ts`.

## Deleted files of a personal space (56e89d2e6, on merged head aca6cf32d)
`spaces/__tests__/PersonalSpacePage.removed.test.tsx`, 7 tests through the rendered page, with the routes stood in for via `spacesServer`: closed until asked (no read of `/removed` before the button); not shown while a file is open; the empty-list sentence, and a second click closes it; a list with path and "deleted …" per file; Restore posts `/api/spaces/:id/removed/<encoded id>/restore`, then reads the tree and the list again (the file leaves the list and joins the tree); a 409 shows its sentence in the page alert and the file stays listed; a failed read shows "The deleted files could not be read.". All pass (3 runs). No fault found; no production change.
- Suites after all of this: spaces, library, onboarding, toolbar: 88 files, 1475 tests pass. Typecheck clean.

## Not run
- Backend (the restore routes and `bringBack` were not run; they need a database), e2e, and the frontend suites outside spaces, library, onboarding, toolbar. `packages/shared` had to be built before tsc resolved it.
