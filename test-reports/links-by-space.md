# Links by space (plan D31): test report

Branch `test/links-by-space`, from `feat/spaces-and-nodes` @ 32e1287b3, with `ecdb4d1a5` merged in. Vitest ran with at most 2 workers; Postgres 16 ran in Docker.

## Counts (new tests)
| File | Tests | Pass | Pins (`it.fails`) |
|---|---|---|---|
| core-backend `modules/workspace/__tests__/md-links-rooted.test.ts` (shared `md-links`) | 13 | 12 | 1 (P1) |
| core-frontend `modules/workspace/routing/__tests__/links-by-space.test.tsx` (`useFileNav`) | 14 | 13 | 1 (F1) |
| core-frontend `FileExplorer.test.tsx`, new describe "Copy path by its space" | 2 | 2 | 0 |
| core-frontend `KbPageHeader.test.tsx`, new describe "Copy path by its space" | 3 | 3 | 0 |
| core-frontend `modules/workspace/hooks/__tests__/links-by-space-readers.test.tsx` | 3 | 1 | 2 (R1, R2) |
| core-backend `core/__tests__/links-by-space-move.pg.test.ts` (whole server, `move_file`) | 10 | 6 | 4 (B1 ×2, P1 ×2) |

Full core-frontend suite before the merge: 4656 pass and 13 fail. The 13 failures were `HeaderAlignment` (12) and `md-links-parity` (1). Both are repaired below, and both files now pass.

## What passes
- **Shared, `rewriteMdLinks` with `rooted`:**
  - A space-form root link is followed and kept in the space form.
  - A repository-form root link is followed and rewritten into the space form.
  - The anchor and angle brackets are kept.
  - Root links to other files (both forms) are left alone, and so is a root link into another space.
  - Relative links behave as before, with or without `rooted`.
  - When the page itself moves, its relative links are re-based and its space-form root link is left alone.
  - An app-address link is not passed through `rooted`.
  - An image root link in the space form is followed.
- **Shared, without `rooted`:** behaves as before. `htmlLinksAffectedByMove` with `rooted` reports the space-form, repository-form and relative links; without `rooted` the space form is missed.
- **Frontend, rooted link to a space of another repository:**
  - `/knowledge-base/Team Handbook/…` (also `%20`-encoded) opens on that space's default branch, read from main and from a draft.
  - The anchor is kept, and `openLink` in a new tab goes to the same address.
  - It works for a Skills-app space too.
- **Frontend, rooted link to a space of the same repository:**
  - From a draft, the draft is kept (`?draft=`).
  - From main, it opens on main.
  - A draft of another repository is not carried over.
- **Frontend, first part names no space:**
  - A repository-form root link opens as before (folder space, and whole-repository space on its draft).
  - A path that is in no space at all gives `null`.
- **Frontend, not taken as space links:**
  - A relative link that resolves to a path starting with a space's name stays in the reader's repository.
  - A relative link that climbs to a space name gives `null`.
  - App-address links are left as they are.
- **Copy path:**
  - In the tree and in the page header, a folder space whose name differs from its folder gives `/knowledge-base/Sales Team/deal.md`.
  - A whole-repository space gives `/knowledge-base/Everything/sales/deal.md`.
  - The page header gives the same on a draft, and for another repository's space.
- **Backend `move_file`, whole server:** `Sales` is a space with its own repository. `Wiki` is the folder `KnowledgeBase` renamed, so its name differs from its folder.
  - On the draft, the space-form and repository-form root links both come out as `/knowledge-base/<Space>/New/Plan.md`.
  - The relative link comes out as `../New/Plan.md`, and an unrelated link is untouched.
  - On main, the space-form and relative links are rewritten the same way.
  - A root link into `Eng` (another repository) is left alone on both branches.

## Pins
- **P1, still open after `ecdb4d1a5`: a bare `knowledge-base/<Space>/…` link is not followed.** The fix was checked through `rewriteMdLinks` and through `move_file` on a draft and on main, for both kinds of space.
  - Before the move: `[bare](knowledge-base/Sales/Old/Plan.md)` and `[bare](knowledge-base/Wiki/Old/Plan.md)`.
  - After moving `Old` → `New`: unchanged on the draft and on main. It should name `New/Plan.md`.
  - Cause: `resolveMdLink` resolves the bare form against the page's folder, giving `knowledge-base/Pages/knowledge-base/Sales/Old/Plan.md`. `stripJunkBeforeKbDir` cuts only at a kb segment past index 0, and `indexOf` finds index 0, so nothing is cut. `rooted.read` then gets a path it does not know.
  - Suggested fix: for the bare case in `inCallersPaths`, read `resolveMdRelativePath('', <decoded location>)`, the written path from the root, instead of `resolved.path`.
- **F1 (frontend, same cause as P1): `resolveKbHref` marks `knowledge-base/<Space>/…` as `rooted` but resolves its path against the page's folder.** From `knowledge-base/KnowledgeBase/Team/Foo.md`, the link `knowledge-base/Team Handbook/guide/access.md` opens `/knowledge/KnowledgeBase/Team/knowledge-base/Team%20Handbook/guide/access.md`. The page's own space gets taken as the space the link names. The fix: anchor the path at the root when it is `rooted` by the kb prefix, or drop that case. Left unfixed because it is a design choice.
- **B1 (backend): on the default branch a root link in the repository form is not followed, so draft and main write different text.**
  - Main leaves `[repo](/knowledge-base/Old/Plan.md)` (Sales) and `[repo](/knowledge-base/KnowledgeBase/Old/Plan.md)` (Wiki) stale.
  - The draft rewrites them to `/knowledge-base/<Space>/New/Plan.md`. Every other line matches.
  - Commit 32e1287b3 says a repository-form root link "is still followed", but on main it is not. In the app such a link still opens, because its first part names no space, so the move breaks a working link.
- **R1 (frontend, image reader):** `useWorkspaceImageResolver` reads a root `src` as a repository path. `/knowledge-base/Sales Team/img/a.png` loads `knowledge-base/Sales Team/img/a.png` instead of the file in folder `sales`. A draft move now rewrites image root links into the space form (see the shared test), so after such a move those images break.
- **R2 (frontend, embed host `embed-host.ts`):** `resolveToAppUrl` turns `/knowledge-base/Sales Team/deal.md` into `/workspace/main/knowledge-base/Sales%20Team/deal.md`, a repository path that does not exist.

## Other places that read or write a root link in the repository form (not pinned)
- HTML pages: their links open through `useFileNav.openLink`, so they follow D31. `htmlLinksAffectedByMove` only reports links, it does not rewrite them.
- An old `/workspace/<branch>/knowledge-base/…` link that the app treats as a mangled path is now `rooted: true`. If its first part ever named a space, it would be read by that space.
- A link is ambiguous when a whole-repository space has a top folder named like another space. D31 reads the space, so the repository folder cannot be linked from the root. This comes from the rule itself.
- Plugin links: no separate reader found. They go through the same `resolveKbHref`.

## Tests repaired (broken by 26396f25d, test-only edits, no production change)
- `kb-routes.test.tsx`: 4 `resolveKbHref` expectations gained `rooted`.
- `md-links-parity.test.tsx`: 1 expectation gained `rooted: true`.
- `KbPageHeader.test.tsx` and `HeaderAlignment.test.tsx`: the header now calls `useSpaceLocation`, so it needs a Router. It is now rendered under `MemoryRouter`. In the app it always sits under one (`FileViewer`).
- `FileExplorer.test.tsx`: the 2 Copy path expectations now include the space (`Everything/`).

## Production fixes
None. Every fault found is a design choice, so each is pinned rather than fixed.

## Could not run
- The browser (Playwright) suite was not run.

## Neighbouring suites (after the merge)
- core-backend `md-links`, `move-links`, `agent-tool-space-paths.pg`, `move-links-on-nodes.pg` and `draft-saves-whole-server.pg`: 126 pass, 7 fail.
  - All 7 failures are older `it.fails` pins outside this feature that now pass (vitest reports "Expect test to fail"), so the pins are out of date. Not changed here.
  - 6 are in `agent-tool-space-paths.pg.test.ts`, under "2. request_file_download" and "3. a refusal names each path".
  - 1 is in `move-links-on-nodes.pg.test.ts`: "B compare_file … tool, plain names".
- `tsc --noEmit`: core-backend is clean. core-frontend has 24 errors, all in `modules/library/__tests__` from the merged library changes. None are in files this branch touched.
