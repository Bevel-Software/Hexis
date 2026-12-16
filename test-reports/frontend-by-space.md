# Frontend: decide by space, not folder name — `packages/core-frontend`

Branch `test/frontend-by-space`, cut from `feat/spaces-and-nodes` @ `44ee705a9`. Follows `frontend-old-layout-hunt-2.md` (F1, F2, F5 fixed there).

| Item | Status | Commits / note |
|---|---|---|
| F3 `libraryHomeForItemPath`, `pluginNameForPath` fallback | fixed | `266b74f7b` fix, `1049fa2de` pin turned |

## Notes

- F3: the folder-name fallback is kept for a path of a space kept in a folder of a shared repository (the old `Plugins/` root): 15 old-layout tests rely on it (catalogue-derived plugin rows while the plugins list is loading, failed, or does not list a folder; `LibraryRoutes`, `PluginPage`, `ToolPage`). In a space that is its whole repository the list alone decides. No caller is without the list: `ToolPage` passes `undefined` only while the tool has no path.
