# Frontend: decide by space, not folder name (`packages/core-frontend`)

Branch `test/frontend-by-space`, cut from `feat/spaces-and-nodes` @ `44ee705a9`. Follows `frontend-old-layout-hunt-2.md` (F1, F2, F5 were fixed before this branch).

| Item | Status | Commits / note |
|---|---|---|
| F3 `libraryHomeForItemPath`, `pluginNameForPath` fallback | fixed | `266b74f7b` fix, `1049fa2de` pin turned |
| F4 `isPluginManifest` / `displayFileName` ("Plugin settings") | fixed | `a5e5e6512` fix, `a56c62b90` pin turned (+ reverse case) |
| F6 `moveWarnings` / `rootOf` | fixed | `b924ba1dc` fix, `0fcc69100` pin turned |
| `pageLocation` says "Knowledge" at a space's top | fixed | `c46de5430` fix, `b89780e21` tests |
| Copy path on a whole-repository space's row | cleared (works) | `e34351b94`: offered, gives `/knowledge-base/<Space>` |
| F7 "New plugin" on `personal-…` | accepted | pin kept, comment says ACCEPTED (`177a302bb`) |
| SHARED badge (`isSharedPath`) | accepted | no pin existed; none added |
| `access.md` wording (`FileViewer.tsx`) | accepted | no pin existed; none added |
| `treeHasVisibleEntries` / `KB_ROOT_DIRS` | cleared | `b1f5c204e` (rendered sidebar) |
| `GetStartedColumn.tsx:80` `isTeamPlugin` | **fault, pinned** | `8881de8ac` `it.fails` |
| `GetStartedColumn.tsx:220` guide path | cleared | existing test "leaves the guide step out…" |
| `toolbar/search/sources.ts` `itemLocation` (`Skills/`) | cleared | `f35584c3d` (rendered palette) |

## Notes

- F3: the folder-name fallback stays only for a path of a space kept in a folder of a shared repository (the old `Plugins/` root). 15 old-layout tests rely on it (`LibraryRoutes`, `PluginPage`, `ToolPage`): catalogue-derived plugin rows while the plugins list is loading or failed, or when it does not list a folder. In a space that is its whole repository the list alone decides. Every caller has the list at hand. `ToolPage` passes `undefined` only while the tool has no path yet.
- F4: the branch is passed by the tab, tree, file view, history preview and page header (the header uses the branch its address names). Callers with no branch keep the raw `plugin.json` name: the change-request file lists (`FileChangeBoxes`, `CrFileTree`) and the search page titles. Side effect: in the old layout, a `plugin.json` in the `Skills` space (also Skills & Tools) now reads "Plugin settings" too.
- F6: the note now names the two spaces ("out of KnowledgeBase into Data — the two spaces are handled differently"). In the old layout, `Data/` is no longer warned about unless a space holds it. Two old-layout tests were updated to configure a `Data` space.
- `pageLocation`: in the old layout, a page at the top of `KnowledgeBase/` now says "KnowledgeBase" (its space's name), not "Knowledge". One old palette test was updated for that.
- `isTeamPlugin` (new fault, same class as F3/F7): it reads a first segment `Plugins` as the old root. So in a Skills & Tools space named "Plugins", a team plugin in a folder `personal-finance` does not tick "Create a plugin for your team". A control with folder `finance` ticks it. Not fixed.
- `treeHasVisibleEntries`: only `EmptyTreeNotice` reads it, and only `SkillsTree` (the old `Skills/` tree) draws that notice. With `rootPath` null it is reached only when there is no checkout, and then it returns before `KB_ROOT_DIRS` is asked. A space's Knowledge sidebar draws no such notice.
- Flaky on the base too, not from this branch: `ChangeRequestDialog.brings-itself-up-to-date.test.tsx` "on a deleted file…" failed 1 of 3 runs without these changes.
