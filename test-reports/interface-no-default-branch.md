# Test report: the interface reads no deployment-wide default branch (58406b1ac)

Branch `test/interface-no-default-branch`, from `origin/feat/spaces-and-nodes` at `58406b1ac`. `9826fddee` and `cefc9f8ee` were merged in later at the lead's request and are in scope. Package `packages/core-frontend`.

## A. Typecheck
14 errors, all in tests, brought to the new signatures:
- `change-requests/__tests__/knowledge-branch.test.ts`: passes the home branch (`~<key>~main`) instead of configuring the branch model.
- `change-requests/__tests__/propose.test.ts`, `propose.concurrent.test.ts`: pass `homeBranch` (`~primary~main`); the target carries `targetBranch`.
`pnpm exec tsc --noEmit -p .`: no error.

## B. Stale tests brought to the model
- `ChangeRequestDialog.{access-rules,moved,hidden-lines,unreadable}.test.tsx` (11 tests): the before-side was answered on `~primary~target-company-state` (the old deployment default) while the request's `base` was `~primary~main`. The dialog now reads `cr.base`, so the fixture reads on the base.
- `workspace/components/__tests__/FileViewer.test.tsx` (9 tests): the harness defaulted the workspace branch to the bare name `'main'`, which is no reference. It now defaults to the branch git status reports. The starter-pack suite stands on the default branch (`branch` and `workspaceBranch` both `~primary~target-company-state`). "Knowledge with no space" now uses `workspaceBranch=""`, which is what a deployment with no space has. The proposal test also expects `homeBranch`.
- Deleted tests: none. No test used `useDefaultBranchFile` / `useDefaultBranchFileRead`.
- Flaky under load: `ChangeRequestDialog.brings-itself-up-to-date.test.tsx` > "on a deleted file …" failed once on a 1 s `findByText` timeout while the module ran. It passed alone, in its file and in every later run. No change made.
- Stale comments (production, not changed): `change-requests/hooks/useCrFileDiffs.ts:126` and `library/hooks/useToolSource.ts:20` still name the removed `useDefaultBranchFile`.

Full frontend suite after A+B: 301 files, 4628 passed, 0 failed.

## C. New tests (all pass)
1. `spaces/__tests__/default-branch-near.test.ts` (23): `defaultBranchNear`, `isDefaultBranchOfItsRepository`, `anyDefaultBranch` with two repositories × two spaces, drafts of each, a repository no space is in, `null`, `undefined`, `''`, and no space at all (given and configured).
2. `change-requests/__tests__/propose.other-repository.test.ts` (2): with A's space first, a proposal on B's file makes `~beta~suggestions/…`, created from `~beta~trunk` on B's default workspace, and the change request targets `~beta~trunk`. Nothing names A. The reset of a leftover branch also goes through B.
   `FileViewer.test.tsx` > "FileViewer: a file of a space in another repository" (2): the viewer proposes into B and seeds from B's suggestions branch. It also proposes into the repository the workspace is on now, after it moved from A to B on the same path (see fix 1).
3. `git/__tests__/BranchSwitcher.repositories.test.tsx` (2): on `~beta~alice/fix`, the switcher's "propose into…" list leads with B's default, marked default (A's is not), and the open-change-request dialog preselects B's default and marks it "(default)".
4. `review/components/__tests__/isPluginItemPath.test.ts`: the old tests set a bare `target-company-state` branch model and passed only because it leaked into the setup's spaces. They now configure spaces in two repositories. New cases: a plugin item on B's default does not open beside the diff; on a draft of B it does; on a repository no space is in, and with no space, it opens.
5. No space: `FileViewer.test.tsx` > "a deployment with no space" (`anyDefaultBranch()` is `''`, and the starter question is offered). `admin/__tests__/AddMemberInput.no-space.test.tsx` and `library/__tests__/library-data.no-space.test.tsx` both found requests to `/api/workspace//…`. Fixed (fix 2).
6. `library/__tests__/SkillsTree.repositories.test.tsx` (7): on B's default branch the tree marks the file at `/skills-and-tools/Playbooks/…`, does not mark the same path in A's space, and opens a row at B's address, also after the workspace moved from A to B. The tree finds a nested folder by its path, draws an absent nested folder empty under its last segment (`Deep`), and takes `''` as the checkout root.

Lead's later scope (`9826fddee`, `cefc9f8ee`): `library/__tests__/LibraryLayout.repositories.test.tsx` (10):
- The open space is in another repository: `setPersistenceBranch(~field~main)` is called. The reading tree (read through `getOrCreateWorkspace`) shows until `workspaceBranch` is in that repository, then the editable one. It does not move again.
- With unsaved text there is no move, and the reading tree stays. A space of the workspace's own repository is edited at once.
- The editable tree for `folder ''`, a nested folder (`Plugins/Teams`) and a top folder (`Tools`). An absent nested folder is drawn empty.
- "New plugin" in a whole-repository space: a folder gives `Field Skills/Sales`; the root gives `Field Skills` (fix 3).
- The space page lists files for a first-repository space.
- Stale: `LibraryRoutes.test.tsx`'s workspace without a file tree had no `workspaceBranch` / `setPersistenceBranch` / `hasUnsavedFileChanges`. LibraryLayout threw `Cannot read properties of undefined (reading 'startsWith')` (9 tests). Completed the fixture. No existing test asserted the old "editable only for a top folder of the first repository" rule directly.

## Production fixes for the lead to review
1. `642f0044` fix: the file viewer proposes into the repository the workspace is on now. `FileViewer.tsx`: `workspaceBranch` added to the deps of `handleEnterPropose` and of the send callback. Shown by "proposes into the repository the workspace is on NOW…": it got `homeBranch: "~alpha~main"`. This was also one of the lint check's three new warnings.
2. `5fc8aaa3` fix: no request to an empty workspace id on a deployment with no space. `AddMemberInput.tsx` skips the suggest request, and `useLibraryData.ts` gives no access verdicts (fail closed). Shown by the two no-space tests: `/api/workspace//access/suggest?q=alice` and `/api/workspace//access/batch` ×2.
3. `16a7c839` fix: the root of a space that is a whole repository offers New plugin. `SkillsTree.tsx` `repoRelative` answers `''` for the checkout root, where it answered null. Shown by "names its root by the space alone" (no "New plugin" menu item on the root row).

Pins: none. Deleted tests: none.

## D. What still treats one repository as special
- `CoreAppShell.tsx:275`: app root claims (an app hosting a folder) apply only to a space of the first repository. A space of another repository is never claimed by an app, even on the same folder name.
- `useCreatePage.ts:127`: on a page of no space, a new page goes to the first repository's `KnowledgeBase` folder when a space shows it. With only other repositories' spaces there is no place, and the create action is unavailable.
- `FileExplorer.tsx:2568`: a space hidden because an app claims its folder is checked only in the first repository. Another repository's space with a claimed folder name stays listed.
- `FileExplorer.tsx:2579` (`isFirstRepositoryBranch`): `elsewhere` is true only when the workspace is off the first repository. Then only spaces are drawn, never the named roots (Knowledge / Data / Agents / Workflows / Personal / loose files). A second repository never gets those sections.
- `FileExplorer.tsx:2717`: only first-repository space folders are kept out of the synthetic "Knowledge" row. In the first repository's checkout, a top folder that is a space of another repository is not in play.
- `FileExplorer.tsx:2757`: on a first-repository checkout with sections, first-repository spaces are drawn as the named sections and only other repositories' spaces as space rows. Another repository's space is always a plain space row.
- `FileExplorer.tsx:2763`: only a first-repository space whose folder is `KnowledgeBase` stands for the "Knowledge" row. Another repository's `KnowledgeBase` space never does.
- `spaces/utils/space-location.ts:64` `defaultBranchOfRepository(spaces, branch, firstDefault)`: no production caller is left, but it is still exported and answers `firstDefault` for any first-repository branch.
- Not `isInFirstRepository`, but related: `SkillPage.tsx:147` and `ToolPage.tsx:130/139` fall back to `anyDefaultBranch()` (the first space's repository) when the item's place is unknown. `library.api.ts:228` `proposeChange` does the same when `homeBranch` is not given.
- `LibraryLayout.tsx` and `SpacePage.tsx` no longer call it after `9826fddee`.

## Other notes
- Stale comments (not changed): `useCrFileDiffs.ts:126` and `useToolSource.ts:20` name the removed `useDefaultBranchFile`.
- Flaky once under load: `ChangeRequestDialog.brings-itself-up-to-date.test.tsx` > "on a deleted file …" (1 s `findByText`). It passed on every rerun.
- Lint: before fix 1 and `cefc9f8ee`, `pnpm lint:check --base origin/dev` failed on 3 new warnings in the lead's files. Now: "No changed file gained an ESLint problem."

## Final
- Typecheck: no error.
- Full frontend suite: 308 files, 4682 passed, 0 pinned, 0 failed (`--maxWorkers=2`).
- Not run: nothing in scope. No backend; no database needed.
