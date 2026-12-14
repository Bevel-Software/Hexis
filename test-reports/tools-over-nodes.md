# Test report: the file tools over nodes (`test/tools-over-nodes`)

Feature under test: `f47a75533` (the nine file tools read and change a default branch through nodes), `d9817426e`
(`write_files` and `copy_file` over nodes, a folder change reaches git, id numbering) and `169deb625` (the workspace
service, so the app's file routes, over nodes). `origin/feat/spaces-and-nodes` is merged in up to `40bf61b0b`
(with `test/personal-folder-move`, `test/write-path`, `test/repository-folder`, `test/branch-form` and `3067537c2`).
The conflict in `src/core/__tests__/personal-platform.ts` is resolved keeping both sets of changes (`existing`,
`repository` from `test/personal-folder-move`; `seeded`, `backupsRoot`, `workspacesRoot` from here).

Everything runs through the whole server on Postgres 16 (port 55432) with real git, at most 2 vitest workers.

Head of the branch: the commit that adds this version of the report, on top of `96a005608`.

## Suites run (last run of each, on this branch after the last merge)

| Suite | Passed | Pinned (`it.fails`) | Failed |
|---|---|---|---|
| `src/core/__tests__/tools-over-nodes.pg.test.ts` (new) | 128 | 6 (3 cases, in each of the 2 spaces) | 0 |
| `src/core/__tests__/spaces-whole-server.pg.test.ts` | 16 | 0 | 0 |
| `src/core/__tests__/personal-space-tools.pg.test.ts` | 18 | 0 | 0 |
| `src/core/__tests__/personal-space-routes.pg.test.ts` | 9 | 0 | 0 |
| `src/modules/skills/__tests__/personal-skills.pg.test.ts` | 5 | 1 | 0 |
| `src/modules/spaces/__tests__/tool-space-paths.test.ts` | 10 | 0 | 0 |
| `src/modules/workspace/__tests__/app-saves-without-checkout.pg.test.ts` | 14 | 0 | 0 |
| `src/modules/version-control/__tests__/version-control.several-repositories.pg.test.ts` | 2 | 0 | 0 |
| `src/core/__tests__/personal-space-catalogue.pg.test.ts` | 10 | 0 | 0 |
| `src/core/__tests__/only-default-protected.pg.test.ts` | 4 | 0 | 0 |
| `src/modules/tool-manuals/__tests__/personal-tools.pg.test.ts` | 14 | 0 | 0 |
| `src/core/__tests__/personal-folder-move.pg.test.ts` (not mine; run because it shares the helper) | 5 | 0 | **6** |

`personal-folder-move` fails on the merged branch: see "Faults found", 8. I did not change that suite.

## What the new suite covers

Every case runs for two spaces: one kept by Hexis in a repository of its own ("Hand Book"), and `KnowledgeBase`, a
folder of the first repository of an existing deployment (`seedExistingDeployment`). A personal space has its own
block. Members: Wes (write grants), Rita (read grants, a deny on one file), Nora (no rule).

1. Each of the nine tools on the default branch: the answer, the node after it, the commit in git by the caller
   (author and subject). Three writes in a row: three commits in order (the text of each), by the caller. Three
   writes at once to three files: all arrive. After each block every node equals git (`nodesAgainstGit`, which waits
   out the moment the nodes take to follow a commit made in git). A folder `delete_folder` and a folder `move_file`:
   one commit each, and `git status` of the server's checkout is clean.
2. Read-your-write: `write_file`, then at once `read_file`, `list_files` and `grep` (also from the top of the space).
3. Access, for no rule, read only and write, on a folder and on a file, for each tool, including `grep` from the KB
   root and from a folder above. Nobody learns of a file they may not read through `list_files` or `grep`.
4. A draft: the tools on a draft branch are the handlers'; the default branch's node does not change and nothing is
   queued; after `merge_change_request` the node has the merged text.
5. A document and an image: the node keeps no text; `read_file` answers the extracted text and the picture;
   `file_stat` answers as the handler does; `edit_file` and a text `write_file` over them are refused; a move keeps
   the bytes.
6. `write_files` over nodes: answer, nodes at once, one queue entry and one commit by the caller, a refused path is
   its own outcome, `access.md` and text over a document refused, a batch with a draft path goes whole to the
   handler, last writer wins in node and git. `copy_file` over nodes: file, folder, `exists` (409), read on every
   source and write on the destination, into another space, a document source and a dry run (to the handler). Id
   numbering: a copy, and a `write_file` of a page whose id is taken, get the next number (`one2`, `shared-id2`) in
   text, node and git, and no later commit changes it. An upload, a zip upload and `unzip` (of a zip pushed through
   git): node equals git.
7. The app's routes (`169deb625`): `PUT` a new page (GET and `read_file` answer it at once with its `id:` line, git
   has one commit touching it by the caller, the route answers after the commit); `ifAbsent` over a file and a stale
   `ifMatch` are 409 and change nothing; the right `ifMatch` (the text GET answered, with its `id:` line) saves; two
   `PUT`s at once with the same `ifMatch` give one 200 and one 409; `PUT` refused without write and for `access.md`;
   `DELETE` of a file (one commit) and of a folder (gone from GET, `list_files` and git); the three routes on a draft
   change no node and queue nothing; app saves and `edit_file` in turn give one history in git, in order; `PUT` with
   the `ifMatch` an `edit_file` just wrote saves.

## Faults found

1. **`access.md` could be written, edited, deleted and moved** on a default branch through the nodes (the lock
   refused it before). Shown by `spaces-whole-server` "commits a generated access.md after a grant through
   set_access, ..." (a 200). Fixed in `aa26244fd`.
2. **Text could be written over a `.docx` or `.png`** on a default branch, and would have replaced the document in
   git. Fixed in `aa26244fd`.
3. **Node and git ended different** after a folder `copy_file` of a folder holding a generated `access.md`: the node
   got `SharedCopy/access.md`, git never did. Fixed in `aa26244fd`.
4. **A folder `delete_folder` / `move_file` gave no commit** at `f47a75533`. Fixed by the lead in `d9817426e`;
   covered, passing.
5. **A missing path lost its lead** in `delete_file`, `delete_folder`, `move_file` (so a hidden personal space
   answered differently from a missing place). Shown by `personal-space-tools`. Fixed in `aa26244fd`.
6. **`unzip` named its `extracted` files by the repository's paths**, not the space's, in a space kept by Hexis
   (`knowledge-base/Unzip/out/c.md`, a path in the first repository). Fixed in `731f7b0ce`.
7. **The node goes back to older text for a moment** (pinned, see below): after a write and an `edit_file` right
   behind it, the node reads `two`, `one`, `two`. While it reads `one`, `read_file` and GET answer the older text,
   and a conditional write is judged against it. Seen in about 2 rounds in 5, in both spaces.
8. **`personal-folder-move` (6 tests) fails on the merged branch**: the moved file gets `id: ana-notes2` (also
   `dan-old2`, `eve-plan2`, `fay-page2`, `jo-skill2`) where the suite expects the id kept. The id numbering of
   `d9817426e` (`SpaceFiles.writeMany`: an id another node has gets the next number) runs while the old folder's
   node still holds the id, because the move writes the new file before the old one is removed. Not my suite; for
   the lead and `test/personal-folder-move`.
9. **A folder `move_file` deadlocked once** (500, nothing moved, rolled back): Postgres "deadlock detected" between
   `SpaceFiles.move` (`update nodes set path ...` for the folder) and an `upsertFile ... for update`, most likely
   the projection that follows a commit (`NodesFollow`), which does not take the queue's advisory lock. Seen once in
   about 8 runs of that case (first repository, the folder-change test); not reproduced since.
10. **Seen once each, not reproduced:**
    - An upload right after a `write_file` of the same path answered 500 `git commit failed: ... -m Apply upload of
      1 file(s)` (space kept by Hexis). Node and git still ended equal.
    - In one full run, after two concurrent `PUT`s with the same `ifMatch`, the node held the winner (`from a`) but
      git still held `base` once the queue was drained (first repository). Not seen in 8 isolated runs or the next
      full run. The test now prints the queue rows and the file's log if it happens again (`RACE`).

No reordered commit, no read or listing that showed a file to someone who may not read it, and no draft write that
reached the default branch were seen.

## Pinned

- `tools-over-nodes.pg.test.ts`, "after a write and an edit_file, the node never goes back to the older text (10
  rounds)" (both spaces). Produced: rounds whose node reads `["two\n", "one\n", "two\n"]`. Where: when the runner's
  commit of `one` lands, `NodesFollow` (`node-projection/nodes-follow.ts`, `projectRepository`) reads the default
  branch into the nodes and writes the older text over the newer one still in the queue (fault 7).
- `tools-over-nodes.pg.test.ts`, "DELETE a folder reaches git in one commit" (both spaces). Produced: two commits,
  `Delete AppRoutes/Del2/b.txt` and `Delete AppRoutes/Del2/a.txt`. Where: the route (`workspace.routes.ts`,
  `DELETE /workspace/:id/file`) still deletes a folder file by file, each through `workspaceService.deleteFile`,
  which over nodes removes and drains. The folder is gone from nodes and git; only the "one commit" is missing.
- `tools-over-nodes.pg.test.ts`, "a batch in which one file changed is committed under that file's path" (both
  spaces). Produced: subject `Update 2 files` with one file changed in git. Where: `SpaceFiles.writeMany` counts a
  file whose text did not change as changed (its node went from version 2 to 3 with the same text), so two items
  are queued.
- `personal-skills.pg.test.ts`, "reads a space whose top holds SKILL.md as one skill named after the space".
  Produced: `name: 'skill'`, expected `'Solo-Skill'`. Where: `SpaceFiles.write` (`withItsId`) gives a top-level
  `SKILL.md` `id: skill`, and `PersonalSkills` (`resolveDeclaredId`) takes that id before the space's name.

## Production fixes for the lead to review

- `aa26244fd` "fix: the file tools over nodes keep the refusals the lock gave a default-branch write"
  (`database-space-tools.ts`, `workspace.tools.ts`): faults 1, 2, 3, 5, for spaces in a repository; personal spaces
  unchanged. It also makes `edit_file` ask for read. Correction to its message: the test it cites for that ("a member
  who may write a file but not read it is refused its edit") passed before the fix too, because `canWrite` is already
  false when read is denied. The read check is not shown by a test; drop it if you prefer.
- `731f7b0ce` "fix: unzip names what it extracted by the caller's paths ..." (`tool-space-paths.ts`: `extracted`
  added to `ANSWERED_PATH_KEYS`): fault 6.

One change tried and NOT kept: making `WorkspaceService.assertContentMatches` read the node (as `readFile` does).
The test written for it passed without it, so it is not on the branch.

## Item 6: what the tools still on the old handler do on a default branch

- Upload (`request_file_upload` + `apply_file_upload`): answers `{ destination, count, total, files }`. Puts nothing
  in `change_queue`. The node holds the new text when the call returns; git gets the commit shortly after, not before
  the answer. A Markdown upload gets its `id:` in both node and git. An image upload's node follows. A `.zip` upload
  lands as its entries. Node equals git afterwards.
- `unzip`: the handler. Answers `{ destination, extracted, skipped }`. Puts nothing in `change_queue`. The node has
  the text at once; git a moment later. A Markdown entry reached node and git with an `id:` in the space kept by
  Hexis, and without one in `KnowledgeBase`; in both, node equals git.
- `file_stat`: the handler for repository spaces, as before (`.docx`: `contentMode: 'document', textEditable: false`;
  `.png`: `contentMode: 'binary'`; a folder: `type: 'directory'`). The node answers for a personal space.
- Binary writes: `write_file`/`write_files` of text over a document or an image are refused with
  `binary_not_writable` (415 for `write_file`), with `aa26244fd`. `edit_file` of a document: 400, kind
  `binary_not_writable`, from the node path; the handler's refusal was 415.
- `copy_file` of a source holding a document, and `copy_file` with `dryRun`, in a repository space: the handler
  (answered `{ src, dest, copied: true }`; the dry run's answer carries `access.before/after`). Node equals git
  afterwards.
- `write_files` with any path on a draft or in no space: the handler, whole.
- The app's `PUT /file` on a default branch still takes and releases the editor lock. The release queues a row in
  `pending_commits` that drains on its own within seconds and makes no second commit.

## Tests of replaced behaviour

None of the suites run asserted pending commits or locks taken by a default-branch write through the nine tools, or
a default-branch app save through the old lock-and-commit pipeline. `app-saves-without-checkout` saves on drafts and
passes unchanged; the route and service unit tests do not wire `useDefaultBranchContent` and are unaffected. Changed:
- `personal-space-tools.pg.test.ts` "refuses any other file tool with code database_space": `copy_file` and
  `write_files` now work in a personal space. Rewritten as "copy_file and write_files change it at once"; the refusal
  is now tested with `unzip`.
- `spaces-whole-server.pg.test.ts` (access.md case): its comment says "refused at the lock"; the node path now
  refuses it with the same 409. The assertion is unchanged; the comment is left.

## Stale tests updated

A Markdown file now carries its `id:` from its first save: `personal-space-tools` (write, read and grep line numbers,
edit, hidden-place cases), `personal-space-routes` (three tests: sizes and contents), `spaces-whole-server` (the
skill read back with `id: site-visit`).

## Wording that may change (asserted as it is now)

In `tools-over-nodes.pg.test.ts`: the answers of `write_file`, `edit_file`, `delete_file`, `mkdir` with no `note`;
"Moved. Links that name its old path are not rewritten."; "Deleted the folder and 2 file(s)."; the 403 sentences
"You don't have permission to read/write ..." and "..., which is in ..."; commit subjects `Add ...`, `Update ...`,
`Update 2 files`, `Move ... to ...`, `Delete ...`; the missing-path sentences with their leads; 409
`access-file-not-edited`; 415 `binary_not_writable`; `write_files`'s `{ count, files }` with `error: 'exists'` and
the 403 message per path; `copy_file`'s `{ src, dest, copied: true }` and 409 `code: 'exists'`. In
`personal-space-tools`: the `note` ("no drafts", "applies at once") and the copy with `id: other2`.

## Not run

- `read-only-hint.pg.test.ts`, `approval-survives-head-move.pg.test.ts`: they call the file tools only on drafts or
  at the KB root.
- `space-files*.pg.test.ts`, `change-runner*.pg.test.ts`, `write-path-whole-server.pg.test.ts`: `test/write-path`'s.
- The starter-pack suite (`3067537c2`): `test/branch-form`'s.
