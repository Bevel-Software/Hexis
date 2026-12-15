# Backend old-layout hunt (Spaces and Nodes)

Branch `test/backend-old-layout-hunt`, cut from `feat/spaces-and-nodes` @ `8e7dc4f5d`.
New deployment = `startPersonalPlatform({ existing: false })`, no `primary` folders. Spaces made with `POST /spaces`: `Field Tools` (Skills & Tools, repository `field-tools`) and `Docs` (Knowledge, repository `docs`), each at the root of its own repository. Public surface only: REST routes and agent tools.

Test file: `packages/core-backend/src/core/__tests__/new-deployment-off-old-layout.pg.test.ts` (16 tests, all green with the fix commit; the 2 fault tests were `it.fails` pins in `e72492faf` and are plain tests after the fix). Run: `TEST_DATABASE_URL=postgres://… npx vitest run src/core/__tests__/new-deployment-off-old-layout.pg.test.ts --maxWorkers=1`.

| Feature | Works on a new deployment | Test |
|---|---|---|
| First-run / setup status (admin and member) | yes | same file |
| Plugin made, listed, MCP server edited (PUT) and removed (DELETE) | yes | same file |
| `.tool` listed, user secret set, connection check | yes | same file |
| Skill on a draft: unmerged, pending, CR, merged, listed | yes | same file |
| `.tool` on a draft listed as pending tool of its CR | yes | same file |
| CR in Knowledge space: opened, listed, `for-me`, merged | yes | same file |
| File history (`list_file_changes`) and `compare_file` (at, from/to) | yes | same file |
| `grep` and document search (`/spaces/files?q=`) | yes | same file |
| Upload (`request_file_upload` + `apply_file_upload`) and download | yes (see note 1) | same file |
| Embed page: load and propose onto the space's repository | yes | same file |
| Access rule on a folder, enforced for a second user (agent tools) | yes | same file |
| Access rule on a folder, enforced in the app tree | **no** at head (fault 1); yes with the fix | same file |
| App delete of a top folder named `Plugins`/`Skills`/`Agents`… in a space | **no** at head (fault 2); yes with the fix | same file |
| Marketplace (git clone of `/git/…` with a connection key) | yes | same file |
| Teams (`GET /teams`) | yes | same file |
| Starter pack: offered, spaces in own repositories, skills listed | yes | same file |

## Faults

1. **A denied folder shows in the app tree when it is named like an old root.** Person sees: Rita, denied `Docs/Skills`, still gets a `Skills` folder in the app's file tree of Docs (`GET /workspace/~docs~main/files`), though `list_files` hides it. File: `packages/core-backend/src/modules/workspace/workspace.routes.ts:721` (`buildTreeReadFilter` forces `reservedRootDirNames(kb.layout)` plus `Knowledge` visible at the repository root, and in a space with its own repository that root is the space's own top). Suggested fix: force those names visible only when the workspace is the `primary` repository's (`repositoryKeyOfWorkspaceId(workspaceId) === PRIMARY_REPOSITORY_KEY`).
2. **The app refuses to delete a person's own folder named `Plugins` (or `Skills`, `KnowledgeBase`, `Data`, `Agents`, `Workflows`) at the top of a space.** Person sees: `DELETE /workspace/~docs~main/file?path=knowledge-base/Plugins` answers 409 "Plugins/ is a platform folder and cannot be moved or deleted.", while `Plain` beside it deletes (200) and the agent tool `delete_folder` allows it. It only shows once the folder is committed to disk; before that the route deletes it. File: `packages/core-backend/src/modules/workspace/workspace.routes.ts:1122` (`isPlatformFolder(folderRel, kb.layout)` on the path in the space's own repository). Suggested fix: same guard as fault 1. Only the repository root (`folderRel === ''`) stays a platform folder in any other repository.

## Fix for the lead to review

One commit, `fix: the old layout's reserved top folders are only the first repository's…`, production code only: `workspace.routes.ts` gets `hasOldLayout(workspaceId)` (repository key `primary`, or `''` for a plain workspace id) and applies the reserved names in the tree filter and the folder delete only there; elsewhere only the repository root is a platform folder. The next commit flips the two pins to plain `it`. If the fix is not taken, revert both. Checked: `src/modules/workspace/__tests__/` (all green, incl. `workspace.routes.delete` and `workspace.routes.read-gate`, which still refuse/force the reserved names on the old layout), `folders-whole-server.pg`, this file 3 runs in a row.

## Notes (not old-layout faults)

1. `request_file_download` right after `apply_file_upload` answers `refused: [{reason: "not found"}]` for the file just uploaded. It is offered a moment later, so it is timing, not layout. The test waits for it.
2. The embed propose answers 409 "Conflicts merging main into suggestions/…" when the page was written to `main` but not yet committed when the propose ran. The test waits for the commit.
3. `src/modules/workspace/__tests__/md-links-rooted.test.ts` "an image root link in the space form is followed too" fails at head `8e7dc4f5d` without any change of mine.
4. Flaky once in 4 runs: `open_change_request` answered `git fetch failed … cannot lock ref 'refs/remotes/origin/main': is at … but expected …` (two fetches of one repository at once).

## Grep suspects cleared (proved by the passing tests above)

`plugin-provision.service` (`pluginsDir` only for old personal plugins), `pending-tools.service` / `pending-skills.service` (layout rebased on the space top), `skills.tools` verdicts (per repository), `version-control.routes` `for-me` (`landingBranch()` is the first space's branch once a space exists), `tool-manuals.service` / `tools`, `teams.routes`, `embed.tools`, `starter-pack.service`, marketplace compiler (`skillsSpaces()`).
