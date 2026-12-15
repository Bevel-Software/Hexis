# Every file is in a space: test report

Branch `test/every-file-in-a-space`, from `feat/spaces-and-nodes` at `971e13e84`. `feat/spaces-and-nodes` at `4fa0b2562` was merged in (`1000e6232`). Commits covered: `f2ab77619`, `971e13e84`, `a99a25c6f`.

## Production fix for review

- `7d45bb682` **fix: a move into a path in no space names that, not another space** (`modules/workspace/database-space-tools.ts`, `move`).
  - Before the fix: `move_file` from a space on its default branch to a path in no space answered `400 cross_space_move`, "A file moves inside its space only. To put it in another space, write it there and delete it here.". Every other tool, and the same move on a draft, answers `404 space-not-found`.
  - What the fix does: when the destination resolves to nothing, the move over nodes now throws the resolver's own `space-not-found` refusal. Other resolver errors are left alone, and so is a `Nodes/` destination.
  - The test that showed it: `core/__tests__/every-file-in-a-space.pg.test.ts` > "a path in no space is refused by every file tool > on the default branch".

## Pins

- `modules/workspace/__tests__/app-saves-without-checkout.pg.test.ts` > "with the spaces started: an agent reads the default branch's news on the draft, and the removal of it is kept by the bundle" (`it.fails`).
  - What happens: once the first spaces are started, the draft deletes `KnowledgeBase/News.md`, a file the default branch added after the draft left it. The bundle (`POST /workspace/:id/workflow/branches`) then brings the file back.
  - The last assertion reads `'---\nid: news\n---\n# News\n'` where `null` is expected.
  - Cause (likely, not traced to a function): the nodes' first sync gives `News.md` an `id` and commits that to main. Main's change and the draft's deletion then meet in the bundle's merge of main, and main's version wins.
  - The same steps with no spaces keep the removal (the test before it passes).
  - This is not this feature's code. It showed because the suite now has to start spaces for an agent path to exist.

## Suites run (failures only printed)

Final counts on the merged head, before the last two test commits. Pinned tests count as passed.

| Suite | Passed | Failed | Pinned | Changes for this feature |
|---|---|---|---|---|
| modules/spaces | 148 | 0 | 0 | 3 failing tests rewritten. New tests: refusal on 7 branches of 3 repositories, prefix and folder names, no space at all, root on any branch, `spacePathOf` null in the first repository, refusal in each path input. |
| modules/agent-guide | 56 | 0 | 0 | none |
| modules/version-control/agent-tools | 189 | 2 | 0 | none. Both failures are for the drafts session. |
| modules/embed | 230 | 0 | 0 | none |
| modules/skills | 126 | 2 | 0 | none. Both failures are for the drafts session. |
| modules/plugins | 231 | 0 | 0 | none |
| modules/tool-manuals | 323 | 0 | 0 | none |
| modules/mcp | 508 | 0 (1 skipped) | 0 | `read-only-hint.pg`: 1 test moved into a space (reads `Skills/open-skill/SKILL.md`, not the root `access.md`). |
| modules/workspace | 1642 | 610 | 1 | `app-saves-without-checkout.pg`: 2 tests moved into a space (opt-in `spaces: true` start); 1 pin added. All 610 failures are for the drafts session. |
| core | 522, then 224/224 on the two files I re-ran | 3, then 1 | 0 | `tools-over-nodes`: 2 tests deleted (their subject was the fallback: "a path in no space keeps the old behaviour…" and "a repository path in no space is still listed from the working copy…"). `personal-space-catalogue`: 1 test now seeds the root file in git instead of writing it through a tool. `tool-document-not-kept`: 1 test moved into `KnowledgeBase/`. `agent-description-whole-server`: its pin passes on the merged head, so it is a plain test again. New file `every-file-in-a-space.pg.test.ts`: 16 passed. The 1 remaining failure is for the drafts session. |

The new file `core/__tests__/every-file-in-a-space.pg.test.ts` (16 tests) covers:

- **Tools on the default branch and on a draft:** every path tool refuses a path in no space with the exact text, and nothing reaches git. That is `read_file`, `file_stat`, `list_files`, `grep`, `write_file` (including a root file), `write_files` (alone and mixed), `edit_file`, `delete_file`, `delete_folder`, `mkdir`, `move_file`/`copy_file` (from and to no space), `unzip` (path and destination) and `apply_file_upload`.
- **Still answered:** a member is refused the same way, and a space path, `Nodes/…` and `__tmp__/…` still work.
- **App routes on the default branch and on a draft (`a99a25c6f`):** GET `file` and `file/raw` answer 404 for `roles.yaml`, `Archive/old.md`, `Agents/support.md` and `access.md`. PUT, DELETE and POST `directory` in no space also answer 404, while a space path is served. The default branch's `/files` tree holds no file or folder outside a space.
- **Root listing:**
  - Admin: the 4 spaces of 2 repositories, sorted, then `Nodes`, never another person's personal space.
  - A member who reads one space of two: that space, then her personal space.
  - Unchanged on a draft of the first repository and on a branch of the other repository.
  - A deployment with no team space (template start) lists none and refuses `access.md`.
- **`grep` at the root** (no path, `''`, `knowledge-base`, `/knowledge-base`):
  - Admin: spaces in name order across 2 repositories, never `Archive/` or `Agents/`, nor another person's personal space.
  - `max_results` 1, 2 and 3: `truncated` is true, true, then false at exactly 3.
  - Member: not a space she may not read at its top, not a file denied to her inside a readable space, and her own personal space included.
  - On a draft: the root search does not see the draft's change; naming the space does.

## For the drafts session (`4fa0b2562`; left as they are)

These failures came with the merge. Each says "<branch> is a draft: it has no working copy on disk", or "There is no branch named <draft>", or checks that no checkout is made:

- **workspace:** `git-internals.security` (389), `unzip-lands-as-one-commit` (48), `agent-downloads` (26), `workspace.service.worktrees` (22), `workspace.service.list-under` (21), `workspace-paths-inside-the-repo` (17), `workspace.service.read-filter` (13), `workspace.service` (12), `workspace.service.store-reads` (12), `workspace.routes.folders` (12), `workspace.service.move-never-overwrites` (11), `workspace.service.unknown-branch` (8), `workspace.tools.branch-errors` (5), `workspace.service.ensure-remotes-fetched` (4), `workspace.routes.folder-zip-access` (4), `workspace.service.several-repositories` (3), `workspace.tools.store-reads` (1), `workspace.tools.draft-search` (1), `app-saves-without-checkout.pg` "shows an agent's changes…" (1: it expects a checkout to be made).
- **version-control:** `version-control.tools.store-reads` (1), and `version-control.tools` > "compare_file diffs one commit…" (1). The second gets `"@@ ~~main..~~me/draft"` where `"@@ main..me/draft"` is expected; it appeared with the merge and `a99a25c6f` does not touch those files.
- **skills:** `skills.service.store-reads` (2).
- **core:** `only-default-protected.pg` (1: "Merge failed: "target" is a draft: it has no working copy").

## Production code that still reads or writes a path in no space on its own

- `readFormerDescriptionFile` (`agent-instructions/read-preamble.ts`) reads `mcp-description.md` at the first repository's root.
  - On `971e13e84` it ran while the services were built (`void agentDescription.importOnce(...)` in `create-core-services.ts`). It checked out the default branch through `getOrCreateForBranch` while the start-up runner's own `addWorktree` (`kb-startup-runner.ts`) made the same checkout.
  - The loser's rollback in `cloneProcessMapForBranch` (`fs.rm(targetDir)`) removed the winner's checkout. "template-files" then failed (`ENOENT scandir …/~primary~main/knowledge-base`), and nearly every whole-server test failed to start.
  - That was not this feature's change. I ran the core suites with a local, uncommitted switch that turned the import off. The merged head calls the import later, and it passes without the switch.
- `TemplateFilesStep.run` / `requiredFiles` (`startup/steps/template-files.step.ts`) seed `.bevelignore`, `.gitignore` and `mcp-description.md` at the first repository's root at every start. A template start also leaves the template's root `access.md`.
- The roles import (`startup/steps/roles-groups-import.step.ts`) reads `roles.yaml` and the groups file at the root. `AccessImporter` (`access/access-importer.ts`) checks `holdsAtRoot(space, 'roles.yaml')`.
- `DefaultBranchLockingFilesystem` (`workspace/default-branch-locking-filesystem.ts`): "A path in no space is the working copy's", which writes it and commits it the old way. Neither the tools nor (since `a99a25c6f`) the routes reach it with such a path any more, but the code path is still there.
- I met only the description import as a failure. The others are from reading the code.

## Sentences that still tell an agent a path outside a space exists

- `list_files` description: "Omit `path` for the workspace root, which holds the repository as the `knowledge-base/` folder: every content path is under it (e.g. `knowledge-base/KnowledgeBase`)". Its `path` input says "(default: the workspace root, where the repository is the `knowledge-base/` folder)".
- `agent-guide/directory-structure.md`:
  - The tree shows `├── access.md ← the access rules of a folder, written by Hexis` directly under `{{kbDirName}}/`, and the root never lists it now.
  - "Only those three folders are structural, and `Data/`, `Agents/` and `Workflows/` are reserved names on every deployment."
- `agent-guide/how-agents-find-things.md`: "this knowledge base's own description, which an admin writes in `mcp-description.md` at the repository root (on the app's external agent page)". This is also stale because the file is no longer read.
- `request_file_download` description: "per folder a zip at full repository paths (`apply_file_upload` it at `knowledge-base/` to put them back)". For a space kept in a repository of its own, repository paths lack the space's name, so the zip's entries would be refused.
- `get_access` output (`roster`): "Paths start with the repository folder."

## Observed, not pinned

- `toWorkspaceArgs` turns the root on any branch into the deployment's default branch. So a tool given the root path on a draft (for example `file_stat knowledge-base`) runs on the default branch, not on the draft. No tool writes at the root, so I saw no harm.

## Not run

- No full package run, as instructed. The frontend is not run.
