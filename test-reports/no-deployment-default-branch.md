# Test report: no deployment default branch (61efda926)

**Status: done. The report owes nothing. Two pins are open, both open_page (below).**

## Open: open_page with no branch to read on (pinned, it.fails)
The head's `open_page` reads with `branch || kb.defaultBranchName`. That hands the PLAIN name `main` to `readForTool`, the read below the space layer, so no repository is found for it. Seen on a deployment from before spaces with ONE repository (`no-deployment-default-branch.pg.test.ts`):
- `open_page { path: 'knowledge-base/roles.yaml' }` (a path in no space) answers 404 `{"kind":"branch-not-found","branch":"main","error":"There is no branch named main. A branch belongs to the repository of a space: when several spaces could hold it, name the space (\`space\`) or a file in it."}`. Wanted: `read_file`'s 404 `space-not-found`, which `read_file { branch: 'main' }` of the same path does answer.
- `open_page` of a page of a personal space (kept in the database) gives the same 404 `branch-not-found` for `main`. Wanted: 200 with the page and `branch: ''`.

## Callers that can now get branch '' (sweep of getOrCreateForBranch / getWorkspacePath / workspaceIdForBranch)
Each '' source added by 61efda926, and where it leads:
1. Tool handler `defaultBranch: () => ''`. Fixed on the head (`kb.landingBranch`); `branch-declaration` covers it.
2. `ToolManualService.scanDisk` default `''` opened `getOrCreateForBranch('')`, so the released catalogue was empty. Fixed on the head (the released scan opens no workspace). Covered by `no-deployment-default-branch.pg.test.ts` (list_tool_setup with no branch, `main` and a draft; GET /tools; GET /tools/:slug; both kinds of deployment) and by tools-over-nodes, personal-space-catalogue and plugins-on-nodes.
3. `ReleasedPlaces.of` for a path in no space gives `{ wsId: '', branch: '' }`:
   - `ask`/`judge` (skills, plugins, secrets-vault, access requests) catch the failure and answer closed. Seen from outside: nothing.
   - Embed `placeOf`: a token for a page in no space reads and saves on workspace ''. A page in no space cannot be opened (see 4), so this cannot be reached from a tool.
4. `open_page`: `branchOf` gives '' for a path in no space and for a database space. The head now reads with `main` in that case, which fails differently (see Open above).
5. Every other caller uses `landingBranch` (`create-core-server.ts:808`, `kb-context.ts:159` `defaultWorkspaceId`, `workspace.service.ts:1868`). That is '' only on a deployment with no repository at all, as before 61efda926. Nothing new.

Branch `test/no-deployment-default-branch`, from `61efda926`, merged with `feat/spaces-and-nodes` at `7b4d2d09a`.

## 1. Typecheck of the tests
Typecheck covers `src` with the tests included (a temporary tsconfig; core-backend has no `tsconfig.test.json`).
- 53 errors were new with 61efda926. All are fixed: none mention `defaultBranch` now.
- The errors still left (59 after the merge) were there before this commit.
- `__tests__/workspace-service.ts`: `newWorkspaceService` takes `defaultBranchOf`/`landingBranch`. The new `oneDefaultBranch(ref)` stands in for a suite that named a single default branch.
- A literal `{ kbDirName, defaultBranch }` held in a `const` gets no excess-property check, so tsc missed two of them: `store-locking-filesystem`, `floating-reads`. Both are fixed.

## 2. Suites
Baseline: the same files run at `61efda926^`. Failures there are pre-existing and not counted.
54 failures were new, in: kb-context, repository-dirs, space-paths, tool-space-paths, branch-declaration, embed (2 files), catalog-cache-invalidation, workspace.tools, workspace git-internals.security, floating-reads, several-repositories, app-saves-without-checkout, every-file-in-a-space, grep-on-draft, spaces-whole-server, personal-space-catalogue, plugins-on-nodes (MCP), tools-over-nodes (catalogue), tool-document-not-kept, allowed-email-domains-live.

Updated to the new rule (old-rule asserts):
- `protectedBranches` is every repository's default.
- The root answers on no branch (`repositoryKey: ''`, `branch: ''`), and `list_files` of the root is the spaces, so it is `[]` where no spaces are wired.
- Any repository's default branch means the path's own repository's default.
- Several repositories: `create_branch` from `main` needs `space` (3 whole-server calls).
- The startup runner's `protectedBranches` in `several-repositories` is now the first repository's default only. The composition root already wires it that way. Handing it `kb.protectedBranches` would push `HEAD:refs/heads/~docs~trunk`.
- `app-saves-without-checkout` builds the server with `boot: false`, so nothing clones the first repository before the first call. `inward('main')` then finds no repository and the call answers 404 "There is no branch named main.". Before this commit the name mapped to `~primary~main` without a clone. The harness now opens the landing branch first, as boot does. Production boots before it serves.
- `branch-declaration` is redone on the CI session's harness, which is wired as the composition root. See the pin below.

Pins (`it.fails`):
- `open_page` answering `branch: ''` and the 503 for `'defaults-to-default-branch'`: answered on the head ("a defaulted branch and open_page's answer..."). Both are unpinned, and `embed.tools` wires `branchOf` as the composition root does.
- Still pinned: `open_page` of a path in no space. `open_page { path: 'knowledge-base/roles.yaml' }` on a deployment from before spaces answers 400 `{"kind":"branch-required","error":"\`branch\` is required: pass the branch (draft) you are working on."}`, though open_page takes no `branch`. `branchOf` gives '' and read_file's check refuses it. Before 61efda926: 404 `space-not-found`, which `read_file { branch: 'main' }` still answers (`no-deployment-default-branch.pg.test.ts`).

Moved into a space: the embed test of `roles.yaml` at the repository root. A page in no space is placed by `ReleasedPlaces.of` on workspace `''` (before: the first repository's default), so a save would go to workspace `''`.

Part 2 after the merges:
- personal-space-catalogue, plugins-on-nodes (MCP) and tools-over-nodes (catalogue) all came from one cause. `scanDisk` opened `getOrCreateForBranch('')`, so the released catalogue was empty. My `fix:` (`landingBranch`) gave way to the head's fix (no workspace for the released scan); both turn these green.
- tool-document-not-kept and allowed-email-domains-live: not reproduced as caused by this commit; left to the CI session.

## 3. New tests
- Catalogue drop rule (`catalog-cache-invalidation.test.ts`). It drops for a Skills space and not for a Knowledge space, in the first repository and in `docs`. It drops nothing on a draft, nothing for a path in no space, and nothing for `Skills/` in a repository where that folder is no space.
- `core/__tests__/no-deployment-default-branch.pg.test.ts` (whole server, 14 tests, green):
  - On a deployment from before spaces and on a new one: a released `.tool` is listed by `list_tool_setup` with no branch, with `main`, and on a draft. A tool only on the draft is under `onBranchOnly`. `GET /api/tools` lists it and `GET /api/tools/:slug` answers it. (`/tools/:slug/manual` serves inline manuals only, so an http `.tool` is a 404 there by design.)
  - The root lists the spaces on `main`. With no branch, `list_files` of the root answers 400 `branch-required` on both kinds of deployment.
  - One repository: `list_branches`, `create_branch` from `main`, `branch_status main` and `open_change_request` into `main` work with no space.
  - Several repositories: `create_branch` and `branch_status` naming `main` with no space answer 404 branch-not-found with the new sentence that names `space`. With `space` both work. `open_change_request` needs no space, because its source draft places it.
  - `read_file { branch: '~primary~main' }` of a path in a space kept by Hexis reads that repository's default.
- Sweep of `getOrCreateForBranch`, `getWorkspacePath` and `workspaceIdForBranch` fed '':
  - The new '' sources are the handler default (fixed on the head), `scanDisk` (fixed on the head), `ReleasedPlaces.of`, and open_page (pinned above).
  - `ReleasedPlaces.of` gives '' for a path in no space. `ask`/`judge` catch the failure and answer closed. Embed's `placeOf` then targets workspace ''.
  - The rest use `landingBranch` (`create-core-server.ts:808`, `kb-context.ts:159`, `workspace.service.ts:1868`). That is '' only with no repository at all, as before.

## 4. Where `primary` is still special, seen from outside
- Both items are answered on the head (`cc34d39db`). `protectedInline` lists each name once. A plain name that is not found now reads: "There is no branch named main. A branch belongs to the repository of a space: when several spaces could hold it, name the space (`space`) or a file in it."
- Tests updated to the new sentence: `no-deployment-default-branch.pg`, `skills.service`, `branch-skills.tools`, `workspace.routes.branch-errors`, `workspace.service.unknown-branch`.
- Nothing else found.
