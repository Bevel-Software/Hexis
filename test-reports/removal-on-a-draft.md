# Removal on a draft, backend leftovers, links on a move

Branch `test/removal-on-a-draft`, cut from `feat/spaces-and-nodes` at `44ee705a9`. Postgres 16 in docker; vitest at most 2 workers.

## Job 1: a draft's removal of a file only the default branch has (`1592bb893`)

File: `packages/core-backend/src/modules/workspace/__tests__/app-saves-without-checkout.pg.test.ts`.

- Harness race fixed: `mainMovesOn` retries its push (after `pull --rebase`, up to 10 times) on `fetch first`, `non-fast-forward`, and also `cannot lock ref` / `failed to update ref` (the same race seen once as a ref-lock refusal while the server pushed).
- `mainMovesOn(files, { bySync: true })`: takes the commit in by `kbSyncService.sync` instead of `gitService.pull`. Found: after a plain `gitService.pull` the nodes do not follow (no `fs-tree-changed`), so a new page is **never** given an id; a sync after that pull answers `up-to-date` and does not project either. Only a sync that moves main projects and stamps.
- Pin 'with the spaces started: …' turned (`it`).
- New `describe` 'with the spaces started, the removal of a file only the default branch has' (each waits for the start's id stamps on the remote before anyone else pushes to main; without that wait the server's own `pull` hit `PullRebaseConflictError` on `Old.md`):
  - (a) base mismatch: the draft reads `# News` unstamped and removes it; main then stamps it and edits it once more (the stamp alone can land before the removal reads the file: in one run (a) passed on the old bundler). Lands over a merge; the draft reads nothing; `main..draft` holds one commit removing the file.
  - (b) conflict + `settle` (a branch made from the draft): the removal stays a save (`uncommittedPaths` = `[News.md]`), the draft reads nothing, no removal commit. The person takes main's `Old.md`; the next branch made bundles it: one removal commit, draft reads nothing.
  - (c) an edit putting `Guide.md` back to the draft's base under the same conflict: committed as it is, no save left, the draft reads main's guide (the log says "…follow the default branch: KnowledgeBase/Guide.md").
- Routes told apart: with the bundler of `1592bb893^`, the turned pin, (a) and (b) fail (the removal is lost) and (c) passes; with the head's bundler all pass. Whole file 18/18, 4 runs in a row.

What else moved (`draft-bundler*`, `*without-checkout*`, every `*draft*` suite: 17 files, 121 tests):
- `draft-bundler.test.ts` 'keeps such a save a save while the merge has a conflict…' and `draft-bundler-queue.pg.test.ts` 'holds a save made before the default branch moved…' were red at the head: both asserted the old drop (`settle` commits the removal "as it is" and removes the save). Updated to the new rule: `{ kind: 'held', paths: ['KnowledgeBase/Added.md'] }`, the save and its queue entry (`waiting`, 1 item) stay. The second test's title said "settles it before a checkout"; renamed. Both files 27/27.
- Everything else in that set passed unchanged.
- Not asserted, noted: in (b) the child branch is cut from the draft's commits, which never held `News.md`, so the held removal is not in the child.

## Job 2: the backend hunt's leftovers

### Unit tests with plain workspace ids
- `workspace.routes.delete.test.ts` 'refuses a reserved top-level folder…' now deletes on `~primary~feature-branch`; `workspace.routes.read-gate.test.ts` 'keeps the structural root folders visible…' and 'legacy layout: root-level Knowledge/…' read `/files` on `~primary~target-company-state`. All three green (they were red at the head).
- The other side, added: in `~docs~main` a top folder `KnowledgeBase`, `Skills` or `Plugins` is deleted (200, its file goes through `deleteFile`), and the tree filter forces no name visible (`KnowledgeBase` shown because its rules allow it; `Data`, `Agents`, `Workflows`, `Plugins`, `Skills`, `Knowledge` hidden by the deny). Both files 26/26.

### Through the server on a new deployment
File `packages/core-backend/src/core/__tests__/new-deployment-leftovers.pg.test.ts` (`startPersonalPlatform({ existing: false })`, spaces `Docs` and `Field Tools`, each its own repository). 4/4, 3 runs.
- Change requests (`c371c926c`): `Docs/Team/Plan.md` (Rita may write) and `Docs/Loose.md` (owner denied to Admin) changed on a draft. `open_change_request` answers `files`, `approvals`, `mergeBlockedReasons` ("Waiting on approval for Docs/Loose.md from Admin; admin@example.com." …) and `unownedPaths: ["Docs/Loose.md"]` by space; `get_change_request` the same sentences; `list_change_request_files` the space paths; after Rita's approval `list_change_request_reviews` names `["Docs/Team/Plan.md"]` and one sentence is left. Each path is taken by `read_file`. With `c371c926c` reverted the test fails.
- Note: by default every file has an owner (the Admin role resolves to the admin's email); `unownedPaths` only came after `set_access deny owner Admin` on the file.
- `open_page` (`becfa1dfb`): `knowledge-base/Nowhere/x.md` gives 404 `space-not-found`; a personal page gives 400 "A page of a personal space is not shown in a chat. Read it with read_file." (`read_file` reads it).
- A folder written a moment ago (`bef2c7c9a`): five `write_file`s to `Docs/Fresh`, then at once `request_file_download` lists all five, and the zip holds them. With `bef2c7c9a` reverted the test fails.
- `GET /workspace/<id>/files` is 404 for `main`, `~nope~main` and `no-such-workspace` (the hunt saw 500 for `main`; already 404 at the head).

Also moved: `no-deployment-default-branch.pg.test.ts` pins on `open_page` (old deployment). 'path in no space' was stale (body passes since `becfa1dfb`), now a test. 'personal page reads it, branch ''' asserted a behaviour `becfa1dfb` decided against; now a test of the 400. File 15/15.

## Job 3: links on a move (B1, `links-by-space-move.pg.test.ts`)

- Turned as asked, B1 passed for **a space with its own repository** only. For **a folder space whose name differs from its folder** it still failed after `becfa1dfb`: `move_file` on main left `[repo](/knowledge-base/KnowledgeBase/Old/Plan.md)` where the draft writes `[repo](/knowledge-base/Wiki/New/Plan.md)`.
- Cause: the space was renamed `KnowledgeBase` → `Wiki`. `spaces.resolve` matches a **former** name (`spaceNamed`, `viaFormerName`), so in `planLinksOf` (`database-space-tools.ts`) `rooted.read` took the link as a space path and returned it untouched; it never matched the moved folder.
- Pinned in `8b0ea20eb`, then fixed alone in the next commit (`fix:`, 8 lines): a link through a former name is read as the same file by the space's current name. B1 turned, both kinds.
- Also turned: `move-links-on-nodes.pg.test.ts` A3 for a space of its own repository (the pin was stale since `becfa1dfb`; 'Expect test to fail' at the head).
- Link and move suites (17 files, 272 tests) with the fix: everything else passed except two failures that are there without it:
  - `md-links-rooted.test.ts` 'an image root link in the space form is followed too' (`/knowledge-base/Sales/img/a.png` not rewritten). Already noted by the hunt as red since `8e7dc4f5d`. Not touched.
  - `personal-folder-move.pg.test.ts`: once 401 "Invalid or expired token" inside the 17-file run; alone 2/2 green. A flake under load.
