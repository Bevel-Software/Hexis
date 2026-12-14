# Test report: a person's old personal folder moves into their personal space (c26e52ce7)

Branch `test/personal-folder-move`, made from `origin/feat/spaces-and-nodes` (c26e52ce7) with `origin/test/branch-form` (10730a558) merged in.
The tests are in commit 6a63e5c5d. This report is in the commit after it, which is the head of the branch.

## New suite

`packages/core-backend/src/core/__tests__/personal-folder-move.pg.test.ts` runs the whole server on Postgres 16 with real git.
The old folders are made through the routes that still make them (`POST /api/plugins/personal`, `POST /api/knowledge/personal`), with their private rules. Their files are written with `write_file`, or committed on the git host and synced in when `write_file` cannot carry them (a binary file, the `personal-<id>` layout).

- A1: a personal plugin with a skill (`SKILL.md` plus `reference.md`) and a `.tool`. After `POST /api/spaces/personal {app:'skills'}`:
  - the 3 files are in the space at the same paths with the same bytes;
  - `plugin.json` and `access.md` are not moved;
  - the old folder is deleted in exactly one commit, which deletes every tracked file below it and nothing else, and the git host has that commit;
  - `list_skills` lists the skill for its owner from the space;
  - Bob and Admin do not see it (`list_skills`, and `read_file` answers 404);
  - the log says `moved 3 file(s) ...` with no warning.
- A2: the same for the older `Plugins/personal-<id>/` layout.
- A3: a personal knowledge folder moves through `POST /api/spaces/personal {app:'knowledge'}` and, separately, through the `my_knowledge_folder` tool. `.gitkeep` is not moved. The plugin case also passes through the `my_plugin` tool.
- A4: with an `mcp.json`, or with a binary `logo.png`:
  - nothing is committed (HEAD unchanged), `git status` is clean, and the old tree is byte for byte the same;
  - the space is made and empty;
  - the skill is still listed from the old folder;
  - one warning names what was in the way.
- A5: a second call (the space exists, an old folder is there again) answers the same space. Nothing is committed or moved, and `my_plugin` behaves the same.
- A6: Bob's old plugin and knowledge folder are checked after every test. Their tree is unchanged, no commit touches them, and his skill is still listed for him.
- A7: the removal commit is refused by a `pre-commit` hook. The space is still answered, and the warning `what "<space>" held before spaces could not be moved into it:` is logged. No commit is made, and the folder is back on disk byte for byte (see the observations below).
- B: making both personal spaces logs no warning or error. This holds for a person with no old folders in a deployment that has the old roots, and in a deployment that started with spaces (`startPersonalPlatform({ existing: false })`).

`personal-platform.ts` (test helper) now also answers `repository` (the git host) and takes `existing?: boolean`.

## Suites run (TEST_DATABASE_URL on a postgres:16 container, at most 2 workers)

| Suites | Passed | Pinned | Failed |
|---|---|---|---|
| `core/__tests__/personal-folder-move.pg.test.ts` (new) | 11 | 0 | 0 |
| `core/__tests__/personal-*.pg.test.ts` (tools, catalogue, spaces, routes) | 50 | 0 | 0 |
| `core/__tests__/spaces-whole-server.pg.test.ts` | 16 | 0 | 0 |
| `modules/plugins/__tests__/*`: C, `deletePlugin` (`plugins.routes`, `second-repository-space`, `plugin-provision.service`), unchanged | 234 | 0 | 0 |
| `modules/spaces/__tests__/*` | 131 | 0 | 6 |

The 6 failures are not this feature's: 5 in `space-source-change.pg.test.ts` and 1 in `repository-folders.test.ts`. Each fails with `refusing to remove "<backups>/<name>": it is not a folder of the other repositories`, from `repositoryDirOf` / `RepositoryFolders.remove` (`modules/spaces/repository-folders.ts:50`). That is the first repository's folder on disk, which another agent owns. They fail the same way without my changes.

## Pins

None. Nothing lost content, and nothing showed one person's content to another.

## Production fixes for the lead to review

None.

## Observations (not pinned)

1. A refused removal commit leaves the files in both places. They were written into the personal space before the commit was tried, so the space holds copies while the old folder stays.
   - `list_skills` then lists the skill once, from the old folder.
   - Because the space now exists, a later call never tries the move again. The person keeps both copies until someone cleans up.
2. After a refused removal commit the folder is back on disk, but git's index still has every file of it staged as deleted, beside the same files untracked:
   `D  Plugins/personal/<leaf>/...` and `?? Plugins/personal/<leaf>/...`.
   - So `git status` is not as it was. This comes from `removeFolder` in `modules/plugins/plugin-provision.service.ts`: after `fs.rename(parkedDir, folderDir)` nothing unstages the `git add` that `commitFile` made. `deletePlugin` had the same steps before this commit.
   - Nothing was lost in the test. A save elsewhere, a save inside the folder, and a merged change request all kept the folder on HEAD and on the git host, and the merge left the index clean.
   - A fix would unstage the folder (`git reset -- <folder>`) when putting it back. The provisioning service has no git dependency for that, so it is not a small fix and I did not make it.
3. Not tested: the plugin lookup trusts the folder name alone, unlike the knowledge one, which also checks the folder's rules.
   - `findPersonalFolder` with a single matching leaf, and the `personal-<id>` fallback, do not check that the folder's rules name the person as owner.
   - So a folder that someone with write access below `Plugins/` names after another person's id would be moved into that person's space and removed from where it was.
   - `ensurePersonalPlugin` already hands such a folder over in the same way, so this is not new. Worth a look.
4. While the old folders were being set up (not during a move), the access mirror's push was once refused (`an unshared commit on it changes a file you may not read`). It recovered on its own and is not this feature.

## Could not run

Everything asked was run. As instructed, I did not run the full package suite.
