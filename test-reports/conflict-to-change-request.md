# conflict-to-change-request: test report

Branch `test/conflict-to-change-request`, from `origin/feat/spaces-and-nodes` at `5a55c8104` (feature commit `701ce7d38`).
The head is the commit that adds this report (`git log -1 origin/test/conflict-to-change-request`).
Environment: Postgres 16 in docker on port 55432, real git (the host is a bare repository), ripgrep on PATH, at most 2 vitest workers.

## Suites run

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| `src/core/__tests__/save-meets-git-whole-server.pg.test.ts` (5 earlier tests, one updated; 12 new) | 15 | 2 | 0 |
| Existing suites on the paths the fix touches: `version-control.service.sync`, `.releaseLock`, `.facade`, `git.service.pull`, `git.service.syncFromRemote` | 191 | 0 | 0 |

Everything goes through the whole server (HTTP routes, agent tools, `POST /api/sync/main` with the admin's session). The runner is held as the earlier session did it, by spying on the public `workspaceService.getOrCreateForBranch`. A bot is set up through `createCoreServices`' `bots` port. No internal is exported for a test.

## Production fixes for the lead to review

- `8db3a4dc0` **fix: a pull conflict with nothing set aside stays a conflict** (`create-core-services.ts`, `version-control.service.ts`).
  - Cause: the `setConflictAside` hook returned `void`. When `GitService.setUnpushedAside` answered null (no commit of its own), `asideOnConflict` still answered true.
  - Effect: when the pull's autostash could not put back an edit in the working copy, the sync answered `up-to-date` with no `git-sync-failed` event. The edit was left only in `git stash`.
  - Fix: the hook now answers a boolean, false when nothing was set aside.
  - Shown by: `a conflict with nothing local (...): nothing is made, and the conflict is reported as before`. Before the fix the outcome was `up-to-date`; after it, `conflict` and the event.

## Pins (`it.fails`)

1. `PINNED: a queued save the host refuses: a change request from the draft into main is opened as its author`
2. `PINNED: the remote sync meets such commits: a change request from the draft into main is opened as their author`

In case 2 the change request is never opened. The draft `conflict/<stamp>` holds commits made on the older base. `openChangeRequest` (`version-control.service.ts`, the `conflictsOfMergeInStore` / `mergeFromOrigin` check before the row is made) refuses because main does not merge into the draft. It throws `ChangeRequestConflictsError`. `openConflictRequest` (`create-core-services.ts`) catches it and logs:

`[change-runner] no change request could be opened for the conflicting changes on the draft "conflict/20261215101630"; the draft holds them: "Conflicts merging \"main\" into \"conflict/20261215101630\". 1 file(s): KnowledgeBase/SMG/page.md. Resolve on \"conflict/20261215101630\" and try again."`

The setter's line after it says the changes are on the draft, with no request. So a draft is made, but no request ever opens for this path. It is not a few lines: opening needs a way to open a request that conflicts with its target.

## What is covered and what was seen

### Case 1: a save meets a different change from the host

- **Request opened, then merged:**
  - The request is open, with source `~primary~admin/conflict-page-<stamp>`, target `~primary~main` and the title `Changes that could not be merged into main`.
  - Its author is admin: `author.name` is `admin`, and it is in admin's `/workflow/change-requests/mine`.
  - The description ends in `- KnowledgeBase/SMG/page.md`, and the files are `[KnowledgeBase/SMG/page.md]`.
  - On the host, main holds the host's text and the draft holds the person's.
  - After the admin approves the file, `merge_change_request` merges it: main on the host and the node hold the person's text.
- **Bot:**
  - The draft is under the person's prefix (`admin/conflict-page-<stamp>`) and the request is the person's.
  - The draft's commit is by `writer@agent.hexis`, with `Made-by: admin <admin@example.com>`.
- **Author with no account** (erased while the save waited): no draft and no request. The log says `change 2: "KnowledgeBase/SMG/page.md" could not be merged and its author (Leaver) is no account; git's version stays.` The host and the node hold the host's text.
- **Two conflicting files in one save** (`write_files`): two drafts (`conflict-page-…`, `conflict-other-…`) and two requests, one per file. Each lists its own file, and main holds the host's text for both. One save gives two requests, not one.
- **A request by the same person into main already open:** a second request is opened for the conflict, and both are open.
- **Earlier test updated:** opening the request now commits the draft's save at once. The draft on the host holds the person's text, by its author, and no draft save waits. Before, the save waited for the bundler.

### Case 2: the working copy holds commits that conflict with the host's

- **Produced through the whole server:** the runner is held at a save, another clone pushes to the host, then the runner is let go. The runner commits, the push is refused, and the pull cannot replay the commit.
- **After that:**
  - `conflict/<yyyymmddhhmmss>` is on the host and holds the save.
  - The working copy equals the host's main: same HEAD, clean `git status`, nothing ahead.
  - No `git-sync-failed` event.
  - A later save on main commits and pushes.
  - **The node holds the host's text afterwards.**
- **Through the sync** (`POST /api/sync/main`, a local commit not pushed, then a host commit): the result is `synced`, `up-to-date`, with no event. The draft is made and the working copy equals the host.
- **Author's email unknown:** the draft is made, there is no request, and the log names the draft and the author (`(their author, Stranger, is no account, so no change request was opened)`).
- **Draft push refused** (a pre-receive hook on the host): no draft, no request, and nothing reset (HEAD unchanged, 1 ahead). The sync answers 409 `partial` with `conflict` on `KnowledgeBase/SMG/page.md` and a `git-sync-failed` event, as before.
- **Nothing local:** see the fix above.

### Does the merge flow show the conflict?

- **Case 1: no conflict to show.**
  - The draft is cut from main after the host's commit, so the request is a plain change from the host's text to the person's.
  - `GET /workflow/change-requests/:n/detail` gives `behind: false`. `mergeableInBevel` is false only because approval is missing (`Waiting on approval for KnowledgeBase/SMG/page.md from Admin.`), and true after approval.
  - Merging replaces the host's change with the person's. The host's edit to line one is lost from main unless the reviewer reads the diff. The description asks them to "Resolve the conflict here", but there is nothing in the app to resolve.
- **Case 2: no request is ever opened** (the pins), so there is no merge flow to look at.

## Could not run

- `pnpm lint:check --base origin/dev`: my file has 0 problems. The check fails on 7 problems in 4 files the lead's branch changed (`version-control.service.facade.test.ts`, `.folder-proposals.test.ts`, `.releaseLock.test.ts`, `workspace.service.store-reads.test.ts`). They are not mine and I left them alone.
- Test files are not in `tsconfig.json`'s typecheck (excluded). The package typecheck passes with the fix.
