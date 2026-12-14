# Test report: the file tools over nodes (`test/tools-over-nodes`)

Feature under test: `f47a75533` "The file tools read and change a default branch through nodes", plus `d9817426e`
"write_files and copy_file over nodes; a folder change reaches git" (merged into this branch on the lead's word).
Everything runs through the whole server on Postgres 16 (port 55432) with real git, at most 2 vitest workers.

Head of the branch: the commit that adds this report (on top of `aa26244fd`); see `git log origin/test/tools-over-nodes`.

## Suites run (last run of each, on the code of this branch)

| Suite | Passed | Pinned (`it.fails`) | Failed |
|---|---|---|---|
| `src/core/__tests__/tools-over-nodes.pg.test.ts` (new) | 80 | 0 | 0 |
| `src/core/__tests__/spaces-whole-server.pg.test.ts` | 16 | 0 | 0 |
| `src/core/__tests__/personal-space-tools.pg.test.ts` | 18 | 0 | 0 |
| `src/core/__tests__/personal-space-routes.pg.test.ts` | 9 | 0 | 0 |
| `src/modules/skills/__tests__/personal-skills.pg.test.ts` | 6 (1 of them the pin) | 1 | 0 |
| `src/modules/tool-manuals/__tests__/personal-tools.pg.test.ts` | 14 | 0 | 0 |
| `src/core/__tests__/personal-space-catalogue.pg.test.ts` | 10 | 0 | 0 |
| `src/core/__tests__/only-default-protected.pg.test.ts` | 4 | 0 | 0 |
| `src/modules/workspace/__tests__/app-saves-without-checkout.pg.test.ts` | 14 | 0 | 0 |

Before any change on this branch, at `f47a75533`, `spaces-whole-server` and `personal-space-tools` had 10 failures
between them (listed below under the stale tests and the production fixes).

The new suite runs every case for two spaces: one kept by Hexis in a repository of its own ("Hand Book"), and
`KnowledgeBase`, a folder of the first repository of an existing deployment (`seedExistingDeployment`). A personal
space has a block of its own. `personal-platform.ts` (test helper) gained a `seeded` option and returns
`repository`, `backupsRoot` and `workspacesRoot`.

What it covers, for both repository spaces:
- Each of the nine tools on the default branch: the answer, the node after it, and the commit in git by the caller
  (`Wes Writer <wes@example.com>`, a member with a write grant), with its subject.
- Three writes in a row to one file: three commits, in order (content of each), all by the caller, no queue entry
  left `conflict`/`failed`. Three writes at once to three files: all arrive. After each block: every node equals git.
- A folder `delete_folder` and a folder `move_file`: one commit each, nodes equal git, and `git status` of the
  server's checkout is clean.
- Read-your-write: `write_file`, then straight away `read_file`, `list_files` and `grep` (also a `grep` from the top
  of the space) see it.
- Access, for a member with no rule, with read only and with write, on a folder and on a file: `read_file`,
  `list_files` (only readable files, each with its own `canWrite`), `grep` (skips what may not be read; also from
  the KB root, the space and a folder above), `write_file`, `edit_file`, `delete_file`, `mkdir`, `move_file` (write
  at both ends), `delete_folder` and folder `move_file` (write on every file below). Nobody learns of a file they
  may not read through `list_files` or `grep`.
- A draft: the tools on a draft branch are answered by the handlers; the default branch's node does not change and
  nothing is queued; after `merge_change_request` the node has the merged text and the nodes equal git.
- A document and an image (pushed through git for the Hexis space, seeded for the first repository): the node keeps
  no text; `read_file` answers the extracted text and the picture; `file_stat` answers as the handler does;
  `edit_file` and a text `write_file` over them are refused; a move keeps the bytes in git.
- Personal space: the note "applies at once" is still given; a Markdown file gets its `id:`; nothing is queued.

## Faults found

1. **An `access.md` could be written, edited, deleted and moved** by a person or an agent on a default branch of a
   space in a repository (before `f47a75533` the lock refused it with 409 `access-file-not-edited`). Shown by
   `spaces-whole-server` "commits a generated access.md after a grant through set_access, and nothing more when
   written again" (`write_file` answered 200). Fixed in `aa26244fd`.
2. **Text could be written over a `.docx` or a `.png`** on a default branch (the handler refused it with 415
   `binary_not_writable`): `write_file` of text over `memo.docx` was accepted and queued, so git would have had the
   document replaced by text. Fixed in `aa26244fd` (`write_file` and `write_files` ask `assertNotDocumentEdit`).
3. **Node and git ended different** after a folder `copy_file` of a folder holding a generated `access.md`
   (`d9817426e`): the copy wrote `SharedCopy/access.md` into the node, git never took it ("only in the nodes:
   SharedCopy/access.md"). Fixed in `aa26244fd` (a folder copy into a repository space leaves `access.md` out).
4. **A folder `delete_folder` and a folder `move_file` changed the nodes but reached git with no commit** at
   `f47a75533` (my test waited in vain). Fixed by the lead in `d9817426e`; covered now, passing.
5. **A missing path lost its lead** in `delete_file`, `delete_folder` and `move_file` ("There is no file ..." instead
   of "Nothing to delete: ..." / "Nothing to move: ..."), so a hidden personal space answered differently from a
   missing place. Shown by `personal-space-tools` "delete_folder / move_file / delete_file answers a hidden place
   exactly as a missing place ...". Fixed in `aa26244fd`.

No lost or reordered commit, no read or listing that showed a file to someone who may not read it, and no draft write
that reached the default branch were seen.

Observed once, not reproduced: an upload (`apply_file_upload`) of `Up/race.txt` straight after a `write_file` of
the same path, in the space kept by Hexis, answered 500 `git commit failed: ... git commit --author=admin ...
-m Apply upload of 1 file(s) --pathspec-from-file=-`. The node and git still ended equal ("by upload"). The next two
runs answered 200. The upload path and the queue runner both commit to the same checkout; worth a look by whoever
owns the runner (`test/write-path`).

## Pinned

- `src/modules/skills/__tests__/personal-skills.pg.test.ts`, "reads a space whose top holds SKILL.md as one skill
  named after the space". Produced: `{ name: 'skill', path: 'Solo-Skill', description: 'The whole space.' }`,
  expected `name: 'Solo-Skill'`. Cause: since `f47a75533`, `SpaceFiles.write` (`space-files.ts`, `withItsId`) gives
  a top-level `SKILL.md` the front-matter `id: skill`, and `PersonalSkills` (`personal-skills.ts`, via
  `resolveDeclaredId`) takes a declared id before the space's name. A skill space with its SKILL.md at the top is
  now named "skill". Not fixed: the fix is a choice (no id for a SKILL.md at a space's top, or the reader ignoring
  an id that only `withItsId` gave), which is the lead's.

## Production fixes for the lead to review

- `aa26244fd` "fix: the file tools over nodes keep the refusals the lock gave a default-branch write"
  (`database-space-tools.ts`, `workspace.tools.ts`): faults 1, 2, 3 and 5 above, for spaces in a repository only;
  personal spaces are unchanged. It also makes `edit_file` ask read as well as write. Correction to that commit
  message: the test it cites for the read check ("a member who may write a file but not read it is refused its
  edit") passed before the fix too, because `canWrite` is already false when read is denied. The read check is
  harmless but not shown by a test; drop it if you prefer. Per your note, this code is interim for repository spaces.

## Item 6: what the tools still on (or partly on) the old handler do on a default branch now

- `write_files`: over nodes since `d9817426e` when every path is in a space on its default branch. Node equals git
  afterwards in every run. One deviation from your description: a batch where only ONE file's text changed (the
  other given its current text) was committed as `Update 2 files`, not `Update Batch/one.txt` (git showed one file
  changed). A batch with a draft path goes whole to the handler and leaves the default branch alone. Not tested
  further, per your note.
- `copy_file`: over nodes for text. A source with a document went to the handler and answered
  `{ src, dest, copied: true }`; its node followed and node equals git. A `dryRun` went to the handler (its answer
  carries `access.before/after`). A copied `.md` gets the next free id (`one` to `one2`) at once, and no later
  commit changes it. See fault 3 for `access.md`.
- Upload (`request_file_upload` + `apply_file_upload`): the handler. Answers `{ destination, count, total, files }`.
  Puts nothing in `change_queue`. The node holds the new text when the call returns; git gets the commit shortly
  after, not before the call returns. A Markdown upload gets its `id:` in both the node and git. An image upload's
  node follows. Node equals git afterwards. A `.zip` upload lands as its entries (both reach git and the nodes).
- `unzip`: not exercised. An upload of a `.zip` lands as its entries, so no `.zip` reached the repository through
  the tools to unzip. It would need a zip pushed through git first.
- `file_stat`: the handler for repository spaces, as before: `.docx` gives `contentMode: 'document',
  textEditable: false`, `.png` gives `contentMode: 'binary'`, a folder gives `type: 'directory'`. For a personal
  space the node answers.
- Binary writes: `write_file` of text over a document or an image answers 415 `binary_not_writable` (with
  `aa26244fd`). `edit_file` of a document answers 400 with kind `binary_not_writable` from the node path; the
  handler's refusal was 415.

## Tests of replaced behaviour

None of the suites run asserted pending commits or locks taken by a default-branch write through the nine tools.
Default-branch locks in `app-saves-without-checkout` are taken on drafts and are unaffected. What I changed:
- `personal-space-tools.pg.test.ts` "refuses any other file tool with code database_space": `copy_file` and
  `write_files` are no longer refused in a personal space. Rewritten as "copy_file and write_files change it at
  once", and the refusal is now tested with `unzip`.
- `spaces-whole-server.pg.test.ts` (access.md case): its comment says the write is "refused at the lock"; it is now
  refused by the node path with the same 409. The assertion is unchanged and passes; the comment is left.

## Stale tests updated

- A Markdown file now carries its `id:` from its first save: `personal-space-tools` (write, read/grep line numbers,
  edit, hidden-place cases), `personal-space-routes` (three tests, sizes and contents), `spaces-whole-server` (the
  skill read back with `id: site-visit`).

## Wording that may change (asserted as it is now)

In `tools-over-nodes.pg.test.ts`: the `write_file`/`edit_file`/`delete_file`/`mkdir` answers with no `note`; the
move message "Moved. Links that name its old path are not rewritten."; "Deleted the folder and 2 file(s)."; the
403 sentences "You don't have permission to read/write ..." and "..., which is in ..."; the commit subjects `Add`,
`Update`, `Move ... to ...`, `Delete ...`; the missing-path sentences with their leads; 409
`access-file-not-edited`; 415 `binary_not_writable`. In `personal-space-tools`: `note` "no drafts" / "applies at
once", and the `copy_file` answer `{ src, dest, copied: true }` with `id: other2`.

## Not run

- `read-only-hint.pg.test.ts` and `approval-survives-head-move.pg.test.ts`: they call the file tools only on drafts
  or at the KB root, which this feature does not answer.
- `space-files.pg.test.ts` and the `ChangeRunner` suites: `test/write-path`'s.
- `unzip` through the tools (see item 6).
