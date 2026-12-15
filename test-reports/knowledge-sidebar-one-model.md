# Knowledge sidebar one model: test report

Base: `feat/spaces-and-nodes` @ `a5201603f`, with `084174cf4` merged (the rows' personal-folder code removed).
Branch: `test/knowledge-sidebar-one-model`. Frontend only (`packages/core-frontend`, vitest, `--maxWorkers=2`).

## Counts

Scope: `src/modules/workspace`, `src/modules/library`, `src/modules/spaces`, `src/core`.

| Run | Tests | Passed | Failed |
| --- | --- | --- | --- |
| `a5201603f`, tests as they were | 2458 | 2249 | 209 |
| This branch (after `084174cf4` and the test changes) | 2426 | 2408 | 18 |

- Every one of the 18 remaining failures also fails at `a5201603f^`, so none come from this change. They are outside the sidebar:
  - `library/__tests__/LibraryRoutes.test.tsx`: 9 tests in "LibraryRoutes: spaces", all with `TypeError: Cannot read properties of undefined (reading 'startsWith')`.
  - `workspace/components/__tests__/FileViewer.test.tsx`: 9 tests (3 in "proposing a change without write access", 6 in "starter-pack question" / "Knowledge with no space").
- Before the change, `FileExplorer.test.tsx` (208) and `FileExplorer.spaces.test.tsx` (20) passed in full at `a5201603f^`.
- `FileExplorer.test.tsx` is now 176 tests: 45 deleted, 13 new, and the rest rewritten or unchanged. `FileExplorer.spaces.test.tsx` has 20 tests, all passing.
- That includes 1 `it.fails` pin, which passes because the behaviour it describes is still missing.

## What changed in the tests

**Harness (`FileExplorer.test.tsx`)**
- `renderExplorer` now provides a `SpacesContext` whose list is known, holding one space that is the whole repository (`Everything`, `folder ''`). Options: `spaces`, `spacesKnown`.
- A space's top folders are drawn closed. The harness opens them by clicking their rows, so the rows under test are on screen. `openTopFolders: false` turns this off.
- The suite's own harnesses (chevron collapse, unreadable document) get the same spaces context.
- Without a spaces provider the new sidebar draws nothing, which is why 183 tests failed at first.

**Deleted (removed behaviour)**
- Toolbar: 8 tests of the flat root row's Add files / Add folder pickers, and the root-level background drop.
- "sections: root folders": 7 tests (Data/Agents/Workflows sections, Pipelines folded into Knowledge, claimed roots in the old layout, Plugins and the flat-tree fallback).
- "an empty tree says why": the whole block, 8 tests (`EmptyTreeNotice` under the Knowledge tree).
- "the root is the checkout": 3 tests (no folding into Knowledge, background drop into the checkout, "empty, not missing").
- "the Personal entry": the whole block (Personal section, `ensurePersonalKnowledgeFolder`, `tree-personal-error`, the private mark).

**Rewritten (the intent still holds, now asserted on the space row and its tree)**
- Chevron: "keeps a space's top folders closed, and what is below them, when no file is open". It replaces the old `depth < 2` test.
- Misplaced platform file: a drop on the whole-repository space row lands in the clone. The dialog now names the space ("Move notes.md to Everything?") instead of "the top level".
- Folder menu: a deployment's entries are offered on the space's own row.
- "the root is the checkout": with no checkout, the space row is drawn, with no tree, no notice and nothing from beside the checkout.
- Narrowed tree: also asserts there is no space list.
- `FileExplorer.spaces.test.tsx`:
  - Data, which is in no space, is not drawn.
  - An empty list draws the list with nothing in it.
  - A list that failed or was refused draws neither the list nor the old layout.
  - A loose root file is not listed with no spaces either.
  - A first repository with files at its top shows no tree beside an empty list.

**New tests ("FileExplorer: Knowledge is its spaces")**
1. Space list with no space (known): the list is drawn with 0 rows, and no checkout folder, Knowledge, Personal or empty notice.
2. List unknown: no list and no old layout.
3. A space that is a whole repository: its row is the checkout (`data-tree-path=knowledge-base`) under the space's name, open, with every top entry in it.
4. A space in a nested folder (`Teams/Sales`): its row is at that path, and only its contents are drawn. Its folders start closed, and siblings and parents are not drawn.
5. A space absent on the branch: an empty row at the path it will have, open with "Empty", and no Download.
6. A space kept in another repository while the workspace is in this one: the row is drawn closed, with no tree.
7. The workspace in another repository: this repository's space row is drawn, with no tree and no checkout files.
8. Narrowed `roots`: only the named folders, in the given order and in any case, a missing one skipped, and no space list.
9. A claimed top folder hides its space (claim in another case, nested space under the claimed folder too). The other spaces stay.
10. A drop on the background: no `dispatchUpload`, no `moveEntry`, no dialog, and dragover is not prevented.
11. A create in a space's tree calls `createFile` with the row's own path (`knowledge-base/Teams/Sales/brief.md`).
12. An upload dropped on a folder of the space calls `dispatchUpload` with that folder's path.
13. A move dragged onto a folder of the space, once confirmed, calls `moveEntry(src, folder/name)`.

Check that the new tests catch the old behaviour: run against the explorer of `a5201603f^`, 8 of the 13 fail (1–6, 10, 11). Tests 7–9, 12 and 13 hold on both.

## Pins

- `it.fails` **"does not offer Copy path on the row of a space that is the whole repository"** (`FileExplorer.test.tsx`, "rows: the prototype tree").
  - The whole-repository space's row is the checkout, the tree's root. The old flat root row (`root`) offered no Copy path.
  - The space row is drawn without `root`, so its menu offers Copy path (it copies `/knowledge-base`) and Pin to top for the checkout folder.
  - Unsure whether this is meant. Passing `root` would also bring back the Add files / Add folder pickers, so it was not changed.

## Production fixes

None. I found no fault small and certain enough to fix.

## Observations for review (not pinned)

- **No "Files" heading over the spaces.** When `lead` (an app's `nav`) is given without `roots`, `hasFolders` is now only `narrowedRoots.length > 0`. The "Files" heading is therefore never drawn over the spaces; before, it was drawn when there was a checkout. The space list has its own "Spaces" heading, so this may be intended.
- **No Add files button in Knowledge.** The only upload ways left are a drop on a row or the hover create buttons.

## Dead code noticed (only served the removed layout)

The lead already knows of the personal-folder items, and `084174cf4` removed them.

`FileExplorer.tsx`, in `FileTreeNode`:
- The root-row pickers. They are reached only when `root` is set or `entry.relativePath === '.'`, and no caller now passes `root` or draws a `.` row:
  - `pickerButtons`
  - `rootFileInputRef` / `rootFolderInputRef`
  - `handleRootUploadClick`, `handleRootFolderClick`, `handleRootFileChange`, `handleRootFolderChange`
  - the `root` prop itself
  - `pickTarget`'s `'.'` case
- In the move drop:
  - the `droppedOn === ''` → `kbDirName` redirect
  - the `'the top level'` label
  - Both are reachable only from a root row, since file rows take no drops.

`FileExplorer.tsx`, in `FileExplorer`:
- `const listedSpaces = knowledgeSpaces;` is an alias with no purpose now.

Stale comments:
- The long comment above `narrowedRoots`, which describes the Knowledge/Data/Agents sections, stray folders folded into Knowledge, and loose files below a divider.
- "With none … everything below draws as it did before spaces existed" above `knowledgeSpaces`.
- "The drop target" on `data-testid="file-explorer-root"`.
- "the sections are" in the pinned-entries comment.
- `EmptyTreeNotice`'s doc ("folder is folded into Knowledge"). `EmptyTreeNotice` itself is still used by `SkillsTree`.

`spaces/state/spaces-context.ts`:
- The `known` and `NO_SPACES` docs still say the surfaces "draw what they drew before spaces existed". Knowledge now draws nothing then.

`utils/fileTree.ts`:
- `KB_ROOT_DIRS` and the split/fold walk are still used by `treeConfirm.ts` and `knowledgeFiles` (search). They are not dead, but they hold the old named-roots model.
- `resolveWorkspacePath` is exported with no caller outside its own file (not checked against history).

## Could not run

- `tsc --noEmit`: `@bevel-software/platform-shared` has no built types in this clone, so every file errors on the import. Vitest resolves it, so the tests ran.
- Playwright browser tests (`test:browser`): not run.
- Frontend suites outside the four folders: not run.
