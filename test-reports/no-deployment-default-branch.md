# Test report: no deployment default branch (61efda926)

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

Pinned (`it.fails`):
- `open_page` answers `branch: ''`. Its description and output schema say `branch` is "the branch the page was rendered from — the default branch" (`embed.tools.ts:117`). Call: `open_page { path: 'knowledge-base/Data/Thing.md' }`. Answer: `{ ..., branch: '' }`.
- `branch-declaration` (3 tests): a tool declared `'defaults-to-default-branch'` and called with no branch answers 503 `default-branch-unset`, "This deployment has no default branch configured: pass `branch` to name the one to use.", on every deployment. No core tool declares it. An overlay may (`ToolSurfaceCtx`, `create-core-server.ts:113`).

Moved into a space: the embed test of `roles.yaml` at the repository root. A page in no space is placed by `ReleasedPlaces.of` on workspace `''` (before: the first repository's default), so a save would go to workspace `''`.

Still open from part 2 (next): personal-space-catalogue, plugins-on-nodes MCP edits (404 "No such tool."), tools-over-nodes catalogue (`{"tools":[]}`), tool-document-not-kept, allowed-email-domains-live.

## 3. New tests
Catalogue drop rule, in `catalog-cache-invalidation.test.ts`. It drops for a Skills space and not for a Knowledge space, in the first repository and in `docs`. It drops nothing on a draft, nothing for a path in no space, and nothing for `Skills/` in a repository where that folder is no space.
Still to come: single-repository calls naming `main`, several repositories, `~primary~main` for another repository's path, root listing.

## 4. Where `primary` is still special, seen from outside
- The `create_branch` description lists the protected names as git names joined by " / ". It now lists every repository's default, so two repositories on `main` read "`main` / `main`" (`version-control.tools.ts:47`).
- With several repositories, a call naming `main` and no `space` answers 404 "There is no branch named main.". It does not say that `space` is needed (reword wanted).
