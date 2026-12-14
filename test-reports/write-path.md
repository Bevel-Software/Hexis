# Test report: the write path (commit `e9866870a`)

Branch `test/write-path`, from `origin/feat/spaces-and-nodes` at `e9866870a`.
Tested code head: `28a02fe51` (this report is committed on top of it).

## Suites run

Postgres 16 in Docker on port 55432, `TEST_DATABASE_URL` set, at most 2 vitest workers.

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| `src/modules/space-files/__tests__/space-files-queue.pg.test.ts` (new) | 10 | 0 | 0 |
| `src/modules/change-queue/__tests__/change-runner.pg.test.ts` (new) | 12 | 0 | 0 |
| `src/modules/change-queue/__tests__/change-runner-git-service.pg.test.ts` (new) | 4 | 0 | 0 |
| `src/modules/space-files/__tests__/space-files.pg.test.ts` (existing) | 16 | 0 | 0 |
| `src/modules/change-queue/__tests__/change-queue.store.pg.test.ts` (existing) | 9 | 0 | 0 |
| `src/modules/version-control/git/__tests__/git.service.commitChanges.test.ts` (existing, run for the fix) | 11 | 0 | 0 |
| `src/modules/version-control/git/__tests__/git.service.accessGating.test.ts` (existing, run for the fix) | 23 | 0 | 0 |

Total: 85 passed, 0 pinned, 0 failed (after the two fixes below). Before the fixes,
3 of the new tests failed; they are the ones named under each fix.

## What is covered

A. `SpaceFiles` on Postgres with the real node stores and the real `DbChangeQueue`
(repositories and spaces are real rows; only `repositoryOf` is a map in the test):
- A space in a repository folder: add, same text again (nothing queued, version unchanged),
  other text, remove a folder of three files (one `delete` item for the folder), remove a file,
  move a file, move a folder. Checked: the nodes, the kept versions, and each entry's kind,
  author, madeBy, message (default and given), branch, repository id, items with repository
  paths (`team/docs/...`), node id, status and attempts; `queued` told once per change.
- `makeFolder`, a remove of nothing, and a remove of an empty folder queue nothing.
- A whole-repository space: paths with no folder in front.
- Without `as`: write, update, remove and move all throw and change nothing. A database space
  needs no `as` and queues nothing.
- Refused writes (too large, NUL, a path that is a folder, a file standing where a folder is
  needed), a refused move (taken, into itself), and an invalid path queue nothing and leave
  the nodes as they were.
- A Markdown id taken by another node: the write is still queued with its text.
- Twenty writes to two files at once: per file, the entries hold the texts in the order of the
  node's versions, and the last entry's text is the node's.
- Two spaces on one repository share its queue; a write to another repository does not wait
  while a transaction on the first holds its lock, and one on the same repository does.

B. `ChangeRunner` with the real `DbChangeQueue` and real git (bare remote plus a checkout;
`commit` does `git add`, commits as the entry's author, pushes):
- Three entries: three commits in order, author and message each, right tree after each,
  pushed; entries applied with their commit; `committed` told in order.
- Delete of a folder, move of a file and of a folder, a move whose source never was
  (applied with no commit), a move whose earlier attempt broke after the rename.
- Commit throws twice then works: applied once on the third attempt (attempts 2). Throws
  three times: entry `failed` with attempts 3, the later entry stays `waiting` through later
  drains, a wake and `drainAll`; after `requeue` both go in order.
- Two drains at once on one runner, and on two runners sharing the queue: each entry once,
  in order. One runner answers a second drain with the running one.
- An entry with no items: applied, no commit, `commit` and `committed` not called.
- A `committed` that throws: entries stay applied, nothing committed twice.
- `wake` never throws when the queue cannot be read; `jobs()` declares one job every 60 s.
- The runner wired as the composition root wires it, with `GitService.commitQueuedChange`
  as its commit: write, update, file move and delete; a folder delete; a folder move; a move
  whose source is gone. Working tree clean after each.

C. Whole server: skipped. There is no public way today to write a repository space's default
branch through `SpaceFiles`: the HTTP routes (`space-files.routes.ts`) serve only a personal
space with `repositoryKey === null`, the agent tools (`workspace/database-space-tools.ts`)
take only spaces with `repositoryKey === null`, and the one other caller
(`moveOldPersonalFolderInto` in `create-core-services.ts`) writes a personal space.

## Production fixes for the lead to review

1. `18c2d1825` fix: commitQueuedChange commits a folder removed or moved as one item.
   `GitService.commitBatch` scoped the commit to dirty files whose path equals a given path.
   `SpaceFiles` queues a removed folder as one `delete` item and a moved folder as one `move`
   item naming folders, so the scope matched no file: `commitQueuedChange` returned null, the
   runner marked the entry applied with no commit, and git kept the folder the nodes no longer
   have (or at its old place). Lost commit, nodes and git different for good. Now a path given
   to `commitQueuedChange` stands for every file below it (a flag on `commitBatch`, set only
   there; `commitChanges`/`commitAccessFiles` keep exact paths, which the existing test
   "commitAccessFiles carries no file that sits in a folder named access.md" requires).
   Shown by `change-runner-git-service.pg.test.ts`: "commits the removal of a folder, queued
   as one item naming the folder" and "commits the move of a folder, queued as one item naming
   both folders".
2. `28a02fe51` fix: ChangeRunner takes a change queued while its drain is ending.
   `drain` answered a second caller with the running drain. When that drain had already found
   the queue empty, a change queued and woken for just then waited for the slow look (up to
   60 s), and `NodesFollow` did not read git back meanwhile. The running drain now looks once
   more when a drain was asked for while it ran. Shown by `change-runner.pg.test.ts`: "a change
   queued while a drain is ending is taken by the drain the wake asked for, not left for the
   slow look".

## Pins

None.

## Observations (not tested, for the lead)

- `NodesFollow.projectRepository` in `create-core-services.ts` checks `hasWaitingChanges`
  and then reads git, without the workspace lock `SpaceFiles` takes. A write that commits its
  nodes and queue entry between the check and the projection's write could have its newer
  node text replaced by git's older text. Not reachable today (nothing writes a repository
  space through `SpaceFiles` yet); worth a test when the file tools move over.
- `projectAll` returns as soon as any repository has an unsettled entry, and a `failed` entry
  counts as unsettled: one entry stuck after 3 attempts stops reading git back for every
  repository until a person requeues it.
- When `committed` throws after an entry was applied, the runner logs "could not be committed;
  trying again", though it was committed; `markFailed` and `requeue` then do nothing.
- Making a space on a repository (`DbSpaceStore.create` locks the repository row) waits for any
  open `SpaceFiles` transaction on that repository, whose queue insert holds a key-share lock
  on the same row through the foreign key. Harmless while transactions are short.
- The brief gives `remove(spaceId, ..., by, as?)`; the code is `remove(spaceId, path, as?)`,
  with no `by`.

## Not run

- Part C (whole server): no public path exists yet, as above.
- `VersionControlService.commitQueuedChange`'s push and refused-push logging: the runner
  tests go through `GitService.commitQueuedChange`, which does not push.
