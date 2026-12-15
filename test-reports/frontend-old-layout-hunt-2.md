# Frontend old-layout hunt 2 — `packages/core-frontend`

Branch `test/frontend-old-layout-hunt-2`, cut from `feat/spaces-and-nodes` @ `42093f2e9`.
Fixture: a NEW deployment — two spaces of their own repositories (Knowledge "Field Notes" `~field-notes~main`, Skills & Tools "Team Tools" `~team-tools~main`, folder `''`), no `primary`. Spaces are put in the address registry as `SpacesProvider` does (`configureSpaceAddresses` / `configureSpaces`). Note for anyone writing more of these: the global test setup preloads the old `primary` spaces, and a test that forgets to replace them sees every path of a new space as "no address" (rows vanish for the wrong reason).

Status: hunt done for the suspects below; 7 faults pinned, 1 fixed on this branch (awaiting review).

| Feature | Works in a space of its own repository | Test file (under `packages/core-frontend/src/modules/`) |
|---|---|---|
| Search palette: pages of the space on screen | yes | `toolbar/components/__tests__/SearchPalette.own-repository.test.tsx` |
| Search palette: pages when the space has a top folder named `Skills` (or `Plugins`, `Data`, `Agents`, `Workflows`, `KnowledgeBase`) | **no** (F1) | same |
| Tool page back link: tool loose at the top of a space | yes | `library/__tests__/ToolPage.own-repository.test.tsx` |
| Tool page back link: tool in a plugin of a space | **no** (F2); **yes after the fix** `dc1ed986f` | same |
| Tool page back link: space named "Plugins" | **no** (F3) | same |
| Tab name of a plugin's `plugin.json` ("Plugin settings") | **no** (F4) | `workspace/components/__tests__/EditorTabs.own-repository.test.tsx` |
| Tab name of an ordinary file in a space | yes | same |
| Review panel: open the changed file beside the diff (page of a Knowledge space) | yes | `review/components/__tests__/shouldOpenBesideDiff.own-repository.test.ts` |
| Review panel: skill of a Skills & Tools space on its default branch | **no** (F5) | same |
| Review panel: page under a folder called `Plugins` in a Knowledge space | **no** (F5) | same |
| File tree: move by drag between two folders of a space | yes | `workspace/components/__tests__/FileExplorer.test.tsx` (describe "in a space of its own repository") |
| File tree: move by drag out of a folder called `Skills` | **no** (F6) | same |
| Skills & Tools tree: "New plugin" on a folder of a space | yes | `library/__tests__/LibraryLayout.own-repository.test.tsx` |
| Skills & Tools tree: "New plugin" on a folder called `personal-finance` | **no** (F7) | same |

## Faults

1. **Search loses pages of a space with a top folder named like an old root.** `workspace/utils/fileTree.ts:169` (`walkKnowledge`, behind `knowledgeFiles`). In "Field Notes" with `Welcome.md`, `Clients/`, `Skills/`, typing `welcome` lists no page, and `interviewing` (`Skills/Interviewing.md`) lists none either. Without the `Skills` folder both are found. The server's hits for the repository on screen are dropped as doubles (`toolbar/components/SearchPalette.tsx:387`), so these pages cannot be found at all. Two `it.fails`.
   Suggested fix: read the split layout only in the old `primary` repository (pass the workspace branch and split only on `~primary~…`). In a space of its own repository, walk the whole checkout and skip no folder for its reserved name.
2. **Tool page back link misses the tool's plugin in a space.** `library/utils/plugin-summary.ts:22` (`pluginNameForPath`) returned null whenever `pluginOfPath` (top `Plugins/` only) did, before it consulted the plugins list. Catalogue paths in a space are `<Space>/<path>` (`spaces/utils/catalogue-place.ts`), so a tool at `Team Tools/gtm/heyreach.tool`, with plugin `gtm` listed at `Team Tools/gtm`, rendered `‹ Everything` where it should render `‹ GTM`. The same function feeds the palette's item location (`toolbar/search/sources.ts:114`) and the cards' plugin (`library/state/library-data.tsx:20`).
   **Fixed** in `dc1ed986f fix: name a tool's plugin from the plugins list first` (ask `pluginHoldingPath` first, then fall back to the folder). Library and toolbar suites: 1032 tests pass. The pin was flipped to `it` in the next commit, `30fa8a5aa`. Revert both if the fix is rejected.
3. **A space named "Plugins" reads as the old plugins root.** `library/routes/library-paths.ts:266` (`libraryHomeForItemPath`) and `plugin-summary.ts:29` take the first folder under `Plugins/` as a plugin. In a new deployment, a Skills & Tools space a person named "Plugins" has catalogue paths `Plugins/notes/…`. Its tool page renders `‹ notes` and links to `/skills-and-tools/plugins/notes`, a page for no plugin. The skill page shares `libraryHomeForItemPath`. One `it.fails`.
   Suggested fix: fall back to the folder name only when the path is in the old `primary` layout (`cataloguePlaceOf(path)?.branch` starts `~primary~`). Otherwise the plugins list alone decides.
4. **"Plugin settings" only under a top `Plugins/`.** `workspace/utils/display-file-name.ts:66` (`isPluginManifest`). In "Team Tools", the tab for `gtm/plugin.json` reads `plugin.json` (and so do the tree row and page header, which share `displayFileName`). It works the other way too: a `plugin.json` under a person's `Plugins/` folder in a Knowledge space would be renamed. One `it.fails`.
   Suggested fix: decide by the space of the workspace branch (a Skills & Tools space, path inside it: `<plugin>/plugin.json` not under a `skills/` segment). That needs the branch passed to `displayFileName`, so it is not a few-line fix.
5. **The review panel judges "would switch apps" by a top `Plugins/`.** `review/components/ReviewPanel.tsx:46` (`isPluginItemPath`, used by the exported `shouldOpenBesideDiff`). A changed skill of "Team Tools" on `~team-tools~main` opens at `/skills-and-tools/Team%20Tools/…`, which switches the shell and hides the review. The rule says to open it. The reverse also happens: a page under `Plugins/` in a Knowledge space stays in Knowledge, yet the rule refuses to open it. Two `it.fails`, tested on the already-exported rule, as `isPluginItemPath.test.ts` does (the picker cannot be opened under the harness).
   Suggested fix: `switchesApp = isDefaultBranchOfItsRepository(branch) && isLibraryLocation(kbFileUrl(branch, path) ?? '')`, judging by where the file actually opens.
6. **The move dialog warns of old roots between two folders of a space.** `workspace/utils/treeConfirm.ts:98` (`rootOf`, used by `moveWarnings`). Dragging `Skills/interviewing.md` onto `Data` in "Field Notes" shows the note "This moves it out of Skills/ into Data/ — the two roots are handled differently.", which is false there. One `it.fails` (in the existing `FileExplorer.test.tsx`, nested under "move").
   Suggested fix: `rootOf` answers only for the old `primary` repository (pass the branch); in a space of its own repository it answers null.
7. **"New plugin" refused on a folder named like an old personal shelf.** `library/components/LibraryLayout.tsx:161` (`isGroupingFolder`) refuses any folder at any depth that `isPersonalPluginFolder` matches (`personal`, `personal-…`). In "Team Tools", the right-click menu of `personal-finance` has no "New plugin", while `Sales` has it. One `it.fails`. The comment there says the endpoint refuses personal folders too; the backend's rule should be checked with the backend hunt's results.
   Suggested fix: apply the personal-shelf rule only to `isPersonalPluginDir(<repo path>, layout)` in the old `primary` repository.

## Not pinned (judgement calls for the lead)

- `toolbar/search/sources.ts:51` (`pageLocation`): a page at the top of the space on screen says "Knowledge", where other spaces' hits say their space name ("Sales Handbook / Deals"). A top folder a person called `KnowledgeBase` is also stripped from the location. This is a leftover wording, not a broken path.
- `library/state/library-data.tsx:25` (`isSharedPath`): a skill of a new-deployment space named "Skills" gets the SHARED badge in the Add-skill panel (`LinkSkillPanel.tsx:119`), and a skill loose at the top of any other space gets no badge. This is the same class as F3; not rendered in a test.
- `workspace/components/FileViewer.tsx:85`: an `access.md` at the top of a space says "everything in this knowledge base", not the space's name. It is accurate for a whole-repository space.

## Cleared

- `isPlatformFile` (shared) ignores the layout (names only), so `platformFileMoveRefusal` is fine in a space.
- `core/registry.ts:420` `rootClaims`: app root claims, not file placement.
- `onboarding/components/GetStartedColumn.tsx:80` `isTeamPlugin`: `isPersonalPluginDir` is false for any `<Space>/…` folder, so a space plugin counts as a team plugin, which is correct. `:220` (starter guide path) is documented as old-deployment only and is harmless when absent.
- `library/components/SkillsTree.tsx`, `PluginsSidebar.tsx`: render the old `Skills/` and `Plugins/` roots by design. A space is drawn by `LibraryLayout` through `PluginsTree dir={space.folder}` (works: "New plugin" on `Sales`).
- `change-requests/components/ChangeRequestDialog.tsx:54`, `library/services/*.ts`: comments only.

## Not reached in this run

The Share dialog, breadcrumbs and Copy link in both apps, the pending list for a skill or tool proposed in a space, and the embed view were not driven. The existing `FileExplorer.test.tsx` "Copy path by its space (D31)" already covers Copy path in spaces.
