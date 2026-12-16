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
