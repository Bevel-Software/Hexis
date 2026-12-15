# Frontend old-layout hunt 2 — `packages/core-frontend`

Branch `test/frontend-old-layout-hunt-2`, cut from `feat/spaces-and-nodes` @ `42093f2e9`.
Fixture: a NEW deployment — two spaces of their own repositories (Knowledge "Field Notes" `~field-notes~main`, Skills & Tools "Team Tools" `~team-tools~main`, folder `''`), no `primary`. Spaces are configured into the address registry as `SpacesProvider` does (`configureSpaceAddresses` / `configureSpaces`); the global test setup otherwise preloads the old `primary` spaces.

Status: IN PROGRESS.

| Feature | Works in a space of its own repository | Test file |
|---|---|---|
| Search palette: pages of the space on screen (plain space) | yes | `modules/toolbar/components/__tests__/SearchPalette.own-repository.test.tsx` |
| Search palette: pages when the space has a top folder named `Skills` (or `Plugins`, `Data`, `Agents`, `Workflows`, `KnowledgeBase`) | **no** | same |
| Tool page back link, tool loose at the top of a space | yes | `modules/library/__tests__/ToolPage.own-repository.test.tsx` |
| Tool page back link, tool in a plugin of a space | **no** | same |
| Tool page back link, space named "Plugins" | **no** | same |

## Faults

1. **Search loses pages of a space with a top folder named like an old root.** `modules/workspace/utils/fileTree.ts:169` (`walkKnowledge`, behind `knowledgeFiles`). In "Field Notes" with `Welcome.md`, `Clients/`, `Skills/`: typing `welcome` lists no page, nor does `interviewing` (`Skills/Interviewing.md`); without the `Skills` folder both are found. The server's hits for the repository on screen are dropped as doubles (`SearchPalette.tsx:387`), so these pages are unfindable. Tests: two `it.fails`.
   Fix: read the split layout only for the old `primary` repository (e.g. pass the workspace branch and split only when it is `~primary~…` and has `KnowledgeBase/`); in a space of its own repository walk the whole checkout and skip no folder by reserved name.
2. **Tool page back link misses the tool's plugin in a space.** `modules/library/utils/plugin-summary.ts:22` (`pluginNameForPath`) returns null when `pluginOfPath` (top `Plugins/` only) does, before it consults the plugins list. Catalogue paths in a space are `<Space>/<path>` (`catalogue-place.ts`), so a tool at `Team Tools/gtm/heyreach.tool` with plugin `gtm` listed at `Team Tools/gtm` renders `‹ Everything` instead of `‹ GTM`. The same function feeds the search palette's item location (`toolbar/search/sources.ts:114`) and the cards' plugin (`library-data.tsx:20`). Test: `it.fails`.
   Fix: ask `pluginHoldingPath` first, and only then fall back to the folder name (fix commit on this branch if present: `fix: name a tool's plugin from the plugins list first`).
3. **A space named "Plugins" reads as the old plugins root.** `modules/library/routes/library-paths.ts:266` (`libraryHomeForItemPath`) and `plugin-summary.ts:22` take the first folder under `Plugins/` as a plugin. In a new deployment a Skills & Tools space a person named "Plugins" has catalogue paths `Plugins/notes/…`; the tool page renders `‹ notes`, linking to `/skills-and-tools/plugins/notes`, the page of no plugin. Test: `it.fails`.
   Fix: fall back to the folder name only when the path is in the old `primary` layout (no space of that name of its own repository, i.e. `cataloguePlaceOf(path)?.branch` is `~primary~…`); else the plugins list alone decides.

## Suspects still to check

- `modules/workspace/utils/display-file-name.ts:66` — "Plugin settings" only under a top `Plugins/`.
- `modules/review/components/ReviewPanel.tsx:46` — `isPluginItemPath` needs a top `Plugins/`.
- `modules/library/state/library-data.tsx:25` (`isSharedPath`), `modules/toolbar/search/sources.ts:51,116`.
- `modules/workspace/utils/treeConfirm.ts:98`, `modules/workspace/components/FileViewer.tsx:85`, `modules/onboarding/components/GetStartedColumn.tsx:80,220`.

## Cleared

- `isPlatformFile` (shared) ignores the layout — names only; `platformFileMoveRefusal` is fine in a space.
- `core/registry.ts:420` `rootClaims` — app root claims, not file placement.
