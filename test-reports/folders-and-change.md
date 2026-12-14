# Test report: folders (`54944219e`) and `SpaceFiles.change` (`7ee4d0d26`)

Branch `test/folders-and-change`, from `origin/feat/spaces-and-nodes` at `a24436c34`, with
`48c543cfb` merged in (`accfd9e81`). The branch head is given in the answer that delivered
this report (this report is its last commit).

Postgres 16 in Docker on port 55432, `TEST_DATABASE_URL` set, at most 2 vitest workers.

## Suites run (last run, after the merge of `48c543cfb`)

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| `space-files/__tests__/space-files-folders.pg.test.ts` (new) | 15 | 0 | 0 |
| `space-files/__tests__/space-files-change.pg.test.ts` (new) | 14 | 0 | 0 |
| `core/__tests__/folders-whole-server.pg.test.ts` (new) | 6 | 0 | 0 |
| `space-files/__tests__/space-files-queue.pg.test.ts` (updated) | 9 | 0 | 0 |
| `space-files/__tests__/space-files-write-many.pg.test.ts` (updated) | 17 | 0 | 0 |
| `workspace/__tests__/workspace.routes.delete.test.ts` (mock updated) | 10 | 0 | 0 |
| `change-queue/__tests__/change-runner.pg.test.ts` (updated, the lead's extra job) | 18 | 1 | 0 |
| `change-queue/__tests__/change-queue.store.pg.test.ts` (updated) | 9 | 0 | 0 |
| `change-queue/__tests__/change-runner-git-service.pg.test.ts` | 4 | 0 | 0 |
| `space-files/__tests__/space-files.pg.test.ts` (the lead's, untouched) | 7 | 0 | 9 |

The one pin is not mine: the write-path agent's `it.fails` "a runner that starts while another
is applying > commits nothing twice and leaves git with the last text". Its comment says
`reviveApplying` takes back every applying entry, which stopped being true with `40bf61b0b`.
It still fails, so the pin holds, but what it pins is out of date. The lead should decide whether
to drop it: my test "a runner whose claim was taken back while it worked…" covers the current rule.

The 9 failures in `space-files.pg.test.ts` come from Markdown ids (`withItsId`), as
`test-reports/write-path.md` reports. They are not part of this feature.

New, updated and touched test files lint clean. The new files also typecheck: the package
`tsconfig` leaves tests out, so I checked them with a separate config.

## What is covered

Folders (`space-files-folders`), over the real node stores and `DbChangeQueue`:
- `makeFolder` in a repository space: refused without `as`; with it, the folder nodes, a
  `<path>/.gitkeep` node (empty text) only in the innermost empty folder, ONE entry `Add <path>`
  with that one write item (repository paths, author), `queued` and `onChanged` told. A folder
  that already holds something, or already has its placeholder, queues nothing. Database space:
  folder nodes only, no placeholder, no entry, no author needed.
- `list` and `filesBelow` leave `.gitkeep` out; `at()` finds it.
- `remove`: emptying a folder puts the placeholder in as the second item of the same entry,
  for a file and for a folder taken out of a folder. A folder still holding something, and the
  top of a space, get none. A folder holding only its placeholder answers 0, queues its delete,
  keeps no version of the placeholder, and `onChanged` is told. The count of a removed folder
  leaves its placeholders out, and only real files keep a version. In a database space, nothing is
  queued and the emptied folder stays. A remove of nothing: 0, no entry, nobody told.
- `move`: the folder a file or a folder left gets the placeholder in the move's entry. A file that
  is not text keeps its node id, `blobId` and `mode` (`100755`). Database space: no placeholder,
  no entry.

`SpaceFiles.change` (`space-files-change`):
- `write`, `writeMany`, `writeBytes`, `remove`, `move` and `makeFolder` inside one group, with no
  `as` inside, give ONE entry with the message. Its items come in the order made, including the
  placeholders, and the binary's blob id. `onChanged` and `queued` are told once, after, with
  every path. The group's author wins over an inner call's `as`, and `as.message` wins over
  `message`.
- `at`, `list` and `filesBelow` read what the group has done so far. A read outside the group's
  transaction sees nothing until it ends.
- What `make` throws undoes everything: nodes, versions, entry, listeners. A refusal inside
  (`expect.absent`) undoes the changes made before it. A group that changes nothing queues and
  tells nothing.
- A group inside a group throws (`one change is not made inside another`), and the outer group is
  undone. A call for another space throws for each of the six calls (`one change is to one
  space`), with nothing changed in either space.
- Database space: one transaction, no entry, told once, a throw undoes it.
- Two groups at once on two spaces (interleaved with `setTimeout`): each entry holds only its own
  items and its own author.
- A promise that escaped `make` and calls `write` after the group ended is refused with `the
  change this was part of is over`, and writes nothing.
- A group that writes then removes a file gives `write`, `delete`, `.gitkeep`. A group that moves a
  folder then writes into the new place gives `move`, `write`.
- The real `ChangeRunner` over a real bare remote and working tree applied two grouped entries:
  one commit each, in order, by the right author with the right message. A binary's bytes, the
  placeholders, and the moves all landed. The tree is clean and pushed, and git holds the same
  files as the nodes.

Through the app (`folders-whole-server`, the harness of `personal-platform.ts`, real git):
- `POST /api/workspace/:id/directory`: the folder is listed at once (`GET .../files`) with no
  `.gitkeep` shown, as ONE entry. Git gets ONE commit `Add NewFolder/Inner` holding only the
  placeholder, and the working copy is clean. Made again: no entry.
- `DELETE .../file` of the last file of a folder: the folder is still listed, and its commit holds
  the delete and the placeholder.
- `DELETE .../file` of a folder of 3 files: ONE entry, ONE commit, the folder gone from the
  listing and from git, the working copy clean. A folder made and deleted at once, before git
  had it, is gone everywhere.
- A file in the folder locked by another person (Bob, granted write on the folder) refuses the
  whole delete with 409 `being edited by Bob Other`. Nothing is removed and nothing is queued.
- `WorkspaceService.changeTogether` through `PATCH /api/plugins/:name` (rename of identifier
  and display name): ONE entry, ONE commit `Rename plugin folder-test-plugin to
  folder-test-renamed`, every file in it carrying the new name, and the working copy clean.

Existing tests brought to the new rule (test files only):
- `space-files-queue`: "queues nothing for a folder made…" now expects the placeholder entry and
  the delete of the empty folder. `makeFolder` gets `AS` where the space is in a repository
  (also in `space-files-write-many`).
- `workspace.routes.delete.test.ts`: the mock service answers `changesAsNodes: () => false`.
  Without it, the route answered 500 (`changesAsNodes` was added by `54944219e`).

The lead's extra job (change-runner revive, rule of `40bf61b0b` and `48c543cfb`):
- "at its first call…": the stopped process's entry is backdated 3 minutes, then taken back and
  applied in order.
- "while a live runner is applying…": the fresh claim is left alone (still `applying` after the
  new runner's `drainAll`). Only the live runner attempts it, and it ends in git once, in order.
- New: a claim 3 minutes old is taken back and committed once (two `drainAll`s, one commit). A
  claim 30 seconds old is left alone. A runner whose claim was taken back while it worked
  (held in `checkoutDir`) commits nothing and calls `committed` for nothing, and the entry stays
  as the other runner settled it.
- `change-queue.store.pg.test.ts` "puts what a gone runner had taken back…" called
  `reviveApplying()` with no age, and Postgres refused `make_interval` (22008). It now expects a
  fresh claim to stay, and a claim backdated 3 minutes to be taken back once.

## Production fixes for the lead to review

None.

## Observations (not pinned, for the lead)

- Locks and branch spelling: the app's delete route takes its locks under
  `branchForWorkspaceId(id)`, which is `~primary~main` for the default branch. A lock taken through
  `POST /workspace/:id/workflow/locks` with `branch: 'main'` is a different key, so that delete
  neither sees it nor is refused by it. My test locks under `~primary~main`. I did not check
  which spelling the frontend's `useFileLock` sends.
- `makeFolder` in a database space makes folder nodes but tells `onChanged` nothing (`made`
  is true only when a placeholder was queued). Nothing in the brief says otherwise.

## What I could not run or cover

- `WorkspaceService.moveFile`: no public route or service calls it (grep finds no caller), so
  it is not covered.
- Drafts: no new test. The draft and checkout path of the delete route is still covered by
  `workspace.routes.delete.test.ts` (10 passing).
- `plugins/__tests__/*` unit suites: 110 failures at this base, from out-of-date mocks
  (`this.places.of`, `deps.places.skillsSpaces`, `this.links.membership`, `this.locks.run`).
  `plugin-rename.service.test.ts` broke with `23900bee4`, before this feature, so the rename's
  unit suite could not be used. The rename is covered through the route instead.
