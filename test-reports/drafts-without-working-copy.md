# Test report: a draft never has a working copy (4fa0b2562)

Branch `test/drafts-without-working-copy`, from `origin/feat/spaces-and-nodes` at `4fa0b2562`.
Postgres 16 in Docker on port 55432, at most 2 vitest workers. Baselines were run at the parent
commit `1fad888f0` in a separate worktree. The head of the branch is the commit that adds this
report (see `git log`).

## Round 1

### Suites run

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| workspace/startup/__tests__ (8 files, rewritten: store, worktrees, folder-move, qualified folders, credentials) | 140 | 1 new (+2 older) | 0 |
| workspace/__tests__ (65 files) | 2122 | 0 | 128 (see below) |
| diff/__tests__ (9 files) | 232 | 0 | 0 |
| version-control/__tests__ (47 files, unchanged, run once) | 887 | 0 | 0 |
| core/drafts-without-working-copy.pg.test.ts (new) | 8 | 5 | 0 |
| core/only-default-protected.pg.test.ts | 3 | 1 | 0 |
| core/__tests__ other files (run once, before the rewrites) | 504 | – | 6, all failing the same at the parent (see below) |

The workspace and diff rows come from one run of both folders: 2354 passed and 128 failed in all,
and every failure is in a workspace file.

The 128 workspace failures are:
- 2 in `app-saves-without-checkout.pg.test.ts`, which fail the same at the parent ("There is no
  space named KnowledgeBase").
- 126 in nine files not rewritten yet (next round): `agent-downloads` (26),
  `unzip-lands-as-one-commit` (48), `workspace.service.worktrees` (22), `workspace.service` (12),
  `workspace.service.unknown-branch` (8), `workspace.tools.branch-errors` (5),
  `workspace.service.several-repositories` (3), `workspace.tools.store-reads` (1),
  `workspace.tools.draft-search` (1). Each tests a draft through a working copy, or builds a
  service without store reads, which production never does. They all passed at the parent.

Core files failing at both commits: `agent-description-whole-server` (1),
`personal-space-catalogue` (1), `tool-document-not-kept` (1) and `tools-over-nodes` (3). In
`tools-over-nodes`, which "write_files over nodes" test fails differs between runs.

### Production fixes for the lead to review

- `49e7b5039` fix: the start reads a draft from the repository even with a folder left at its
  path (`kb-startup-runner.ts`, `buildContext` / `draftFor`). Before it, a draft whose fold-in
  failed was read, and written, by the start-up steps through the leftover working copy. Shown
  by "reads a draft whose working copy could not be folded in from the repository, not from the
  folder, and the boot goes on" (`kb-startup-runner.store.test.ts`).

### Pins

New with 4fa0b2562 (each passes at the parent):

1. **A change request into a draft target cannot be merged.**
   - Tests: `core/drafts-without-working-copy.pg.test.ts` "merges a change request whose target is
     a draft"; `core/only-default-protected.pg.test.ts` "still lists and merges a change request
     into target".
   - Answer: 502 `Merge failed: "admin/cr-target" is a draft: it has no working copy on disk`.
   - Where: `ChangeRequestReviewService.merge` (`change-request-review.service.ts:790`, also
     `:980`) opens the target with `getOrCreateForBranch`, then `GitService.mergeChangeRequest`
     merges in its working copy. `merge_branch` into a draft already takes the repository path
     (`VersionControlService.mergeBranch` → `git.mergeIntoBranch`); the change-request merge has
     no such path.
2. **`list_tool_setup` names no tool declared only on a draft (`onBranchOnly` is `[]`).**
   - Test: `core/drafts-without-working-copy.pg.test.ts` "names a tool declared only on a draft
     in list_tool_setup (onBranchOnly)".
   - Where: `ToolManualService.listDeclaredOnlyOnBranch` (`tool-manuals.service.ts:486`)
     answers `[]` unless the draft `hasBootstrappedWorkspace`, which a draft never is now. Past
     that, `scanDisk` (`:1100–1105`) resolves the branch's folder with `getWorkspacePath`, which
     throws for a draft.
3. **The start pushes back a draft deleted on the host.**
   - Test: `startup/__tests__/kb-startup-runner.store.test.ts` "does not bring back a draft
     deleted on the host from a working copy that holds nothing of its own".
   - The case: a draft merged and then deleted on the host, its clean working copy still on
     disk, and the repository having fetched with prune since.
   - Answer: the branch is on the host again.
   - Where: `KbStartupRunner.foldIn` pushes whenever the remote-tracking ref of the branch is
     missing, even when its tip is already on the remote (in the default branch).

Pre-existing (fail the same at `1fad888f0`):

4. **Finding C, confirmed.** A file that exists only as a save on a draft (not bundled yet):
   - Before the bundle, `compare_file` (`from: 'main'`, `to:` the draft) answers `diff: ""`, and
     the app route `GET /workspace/:id/workflow/compare-file` answers the same.
   - After the bundle (share), both answer the diff, with plain names and with full references.
   - Where: `GitService.diffFileBetweenBranches` (`git.service.ts:4026–4027`) diffs the draft's
     commit (`own.commit`), never its saves.
   - Tests: the two "compares a file that is only a save on the draft (not bundled yet)…" pins,
     and "compares the same file once the saves are bundled…" (passes).
5. **`grep` with no `path` misses a file only saved on a draft.** It answers
   `{"matches":[],"truncated":false}`; with `path` it finds the file. Test: "finds a file saved
   on a draft and not bundled yet with a grep that names no path".

### What passes (new tests)

- **The agent tools, with no folder under the workspaces root after any step:** create, write,
  edit, read, list, grep (with a path), stat, copy, move, mkdir, delete, branch status, history,
  compare (plain names and references), read at `main`, open a change request, list its files,
  merge, read on `main`.
- **The app's routes, with no folder made:** write, read, list, mkdir, move, delete, branch
  status, review, locks (take, heartbeat, list, release), upload, unzip, zip of a folder, flush,
  share (bundles the saves), update from remote, compare.
- **The fold-in at start (runner level)**, all checked:
  - An uncommitted file, an unpushed commit, both, clean, and not on the remote yet: folded in
    and removed. The commit is by "Bevel Workflow", with the message "Keep the changes saved
    before the upgrade".
  - A refused push: the working copy stays and a warning names it. It is folded in at the next
    start once the host takes it.
  - Left alone: the default branch, another repository's draft, a full clone at the path, and a
    broken worktree.
  - A folder holding staged `tmp/` files stays; one with only empty folders goes.
  - Afterwards the drafts read every file from the repository, take a write, and make no folder.
- **The fold-in on a whole server** (`kbStartupRunner.runAll()`): the draft reads the committed
  and the uncommitted file, takes a write, and has no folder.
- **A draft whose folder is still on disk** is read from the repository, by the service, the
  tools and the routes. A save never goes into that folder.
- **B4 callers that work on a draft:** `merge_branch` into a draft, skills listed and loaded on a
  draft, and `update_branch` conflicts (answered, then resolved).

### Other observations (not pinned)

- **`getOrCreateForBranch` changed answers for a draft**, now that a draft is answered from the
  repository: a draft deleted on the host is 404 `BranchNotFoundError` (was 410
  `RemoteBranchGoneError`), and a draft the remote lacks is 404 as well. The specification asks
  for `BranchNotFoundError`; the 410 distinction is gone (`workspace.service.unknown-branch`,
  `workspace.tools.branch-errors`, to rewrite next round).
- **An unqualified branch id (`main`, `feature-x`)** has no repository key, so it is always a
  draft now; it was a working copy before. Several old suites used such ids. I found no
  production route that sends one, but a caller that does now gets "is a draft".
- **A worktree of the old repository folder** (left when the folder move refused because both
  folders exist) is folded in like a worktree of the repository. Its change reaches the host;
  nothing is lost, but the docstring says only this repository's worktrees are touched.
- **The fold-in decides "on the remote" from the remote-tracking refs**, not from a fetch made
  at that start. A draft whose host branch moved on since (diverged) is refused at every start
  until someone acts; the warning says it will be tried again.
- **`update_branch` on a draft once answered 500** `git fetch failed … cannot lock ref
  'refs/remotes/origin/main': is at … but expected …`. That was while a write to `main` was
  being pushed: a race between the draft's fetch and the default branch's push on the same
  repository. It did not repeat in 3 reruns.
- **Static sweep, not yet driven by a test:** `getWorkspacePath` is still called, possibly with
  a draft, in:
  - `skills.service.ts:598`, `starter-pack.service.ts:438/512`, `workspace.tools.ts:2462`
    (starter packs)
  - `plugin-provision.service.ts` (plugin creation), `tool-context.ts:120`
  - `change-read-gate.ts:71`, `version-control.service.ts:2980`,
    `git.service.ts:3556/5725/5732`
  - `create-core-services.ts:2011–2033/2905`, `embed.service.ts:511/625/669/677`
    (`getOrCreateForBranch`)

  Next round drives each with a draft.

### Not run or not done yet

- The nine workspace files listed above (126 tests) are not rewritten yet.
- B4 still to drive with a draft: the embed service, the plugins catalogue and plugin creation
  (the routes take a space, not a branch), and starter packs.
- The full core folder was run once at the start of the round (before the rewrites), not again.
