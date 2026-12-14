# Test report: the write path (`e9866870a`, then `d9817426e`)

Branch `test/write-path`, from `origin/feat/spaces-and-nodes` at `e9866870a`, with
`origin/feat/spaces-and-nodes` at `d9817426e` merged in (`fb5563cb2`). The tests and fixes
below are on top. This report is the last commit; the branch head is given in the
answer that delivered it.

Scope was narrowed by the lead partway through. `ChangeRunner`, `change_queue` and the
queue half of `SpaceFiles` are interim. The queue and runner tests already written are
kept, but none were added after that note, and part C (whole server) was not started.

## Suites run (last run, after every commit below)

Postgres 16 in Docker on port 55432, `TEST_DATABASE_URL` set, at most 2 vitest workers.

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| `space-files/__tests__/space-files-write-many.pg.test.ts` (new) | 17 | 0 | 0 |
| `space-files/__tests__/space-files-queue.pg.test.ts` (new) | 9 | 0 | 0 |
| `space-files/__tests__/space-files.pg.test.ts` (existing, the lead's) | 7 | 0 | 9 |
| `change-queue/__tests__/change-runner.pg.test.ts` (new) | 15 | 1 | 0 |
| `change-queue/__tests__/change-runner-git-service.pg.test.ts` (new) | 4 | 0 | 0 |
| `change-queue/__tests__/change-queue.store.pg.test.ts` (existing) | 9 | 0 | 0 |
| `version-control/git/__tests__/git.service.commitQueuedChange.test.ts` (new) | 3 | 0 | 0 |
| `version-control/git/__tests__/git.service.commitChanges.test.ts` (existing) | 11 | 0 | 0 |
| `version-control/git/__tests__/git.service.accessGating.test.ts` (existing) | 23 | 0 | 0 |

Total: 98 passed, 1 pinned (`it.fails`, counted as passing by vitest: 99), 9 failed.

### The 9 failures: the lead's existing suite is out of date after `d9817426e`

`space-files.pg.test.ts` passed 16/16 at `e9866870a`. Since `d9817426e`, `writeMany`
adds a Markdown file's id (`withItsId`) on its first save, and ids are unique across all
spaces. So these tests now see an `id` frontmatter in `.md` text, or a numbered id. I left
the file alone (it is the lead's); each failure and its cause:
- "makes the folder nodes above a file it writes": `c.md` content is now `---\nid: c\n---\n# C\n`.
- "keeps the earlier text as a version…", "keeps a last version marked deleted…": the kept text carries the id.
- "refuses text over 4 MiB and text with a NUL…": `edge.md`, exactly 4 MiB as given, is now refused with
  `"edge.md" is larger than 4 MiB.` (`space-files.ts:158`), because the id the platform adds makes it longer.
  The lead should decide whether that is intended: the caller sent text within the limit.
- "keeps the node id through a move…", "moves a folder…", "refuses a move to a place that is taken…"
  (`'---\nid: a2\n---\na'` where `'a'` was expected), "reads the kind again from the new name…": contents carry ids.
- "makes a Markdown file's id its public id, and leaves a file whose id another node has without one":
  by design the second file is now numbered (`mine-…2`), not left without an id.

## What is covered

Kept (database spaces, `writeMany`, ids, versions, refusals): `space-files-write-many.pg.test.ts`
- `writeMany` in a database space: one result per file in the order given; a version of the earlier
  text for each changed file, none for an unchanged or new one; all or none (a folder at the path or a
  file standing where a folder is needed, refused inside the transaction after earlier files were
  written: nothing kept, no folder made, no version, no listener told); a later file at an earlier
  one's path wins; no author needed and nothing queued.
- A Markdown id: given from the file name at the first save (text and `publicId`); a carried id kept;
  a `.txt` file gets none. An id another node has becomes `<id>2`, then `<id>3`, in the text, the node
  and the queued item. It is kept when a file holding it is overwritten with it, and kept when a
  numbered file is saved again without it (fixed, below). Past 1,000 the write is refused with nothing
  written or queued. Four concurrent writers in different repositories all get distinct free numbers
  (fixed, below). Numbering cannot carry a text past 4 MiB (fixed, below).
- `writeMany` for a repository space: one entry, one `write` item per changed file in order, with
  repository paths; message `Update N files`, `Add <path>` or `Update <path>`, or the one given; nothing
  queued when nothing changed; all or none; no author means nothing written.

Queue and runner (written before the narrowing, kept, not extended):
- `space-files-queue.pg.test.ts`: write, remove (file, folder of three), move (file, folder), whole-
  repository space, author required, refusals, twenty concurrent writes in version order, one queue per
  repository and no waiting across repositories.
- `change-runner.pg.test.ts`: real `DbChangeQueue`, real git (bare remote plus checkout): order and
  authors, folder delete and moves, retries and the three-attempt stop, concurrent drains, empty entry,
  throwing listener, `wake`, the job; `drainAll` revives a stopped process's `applying` entry at its
  first call only.
- `change-runner-git-service.pg.test.ts`: the runner wired to the real `GitService.commitQueuedChange`.
- `git.service.commitQueuedChange.test.ts` (no database): a removed folder and a moved folder are one
  commit each; another dirty file and a sibling `f/boxes` are left out.

## Production fixes for the lead to review

Each is a commit of its own, touching production files only.

1. `18c2d1825` commitQueuedChange commits a folder removed or moved as one item. Shown by
   `change-runner-git-service.pg.test.ts` ("commits the removal of a folder…", "commits the move of a folder…").
   **Merge note:** `d9817426e` fixed the same fault differently, matching folders for EVERY `commitBatch`
   caller. That breaks the existing `git.service.commitChanges.test.ts` test "commitAccessFiles carries no
   file that sits in a folder named access.md" (`Sales/access.md/Payload.md` is swept in; I ran it on the
   lead's exact version). I resolved the conflict with my version: folder paths only for
   `commitQueuedChange`, through a `foldersInScope` flag on `commitBatch`.
2. `28a02fe51` ChangeRunner takes a change queued while its drain is ending (a wake during the end of a
   drain was lost until the 60 s look). Shown by `change-runner.pg.test.ts` "a change queued while a drain
   is ending…". Interim code; drop with the runner.
3. `405a8939f` SpaceFiles keeps the size limit for a text whose id was numbered (a 4 MiB text was stored at
   4194305 bytes). Shown by "numbering cannot carry a text past the size limit".
4. `b7b2cdf24` SpaceFiles keeps a numbered id when the file is saved again without it. Before, the id
   moved at every save (`notes2`, then `notes3`, `notes4`), because the search passed over the number the
   same file held. An agent's `write_file` sends pages without their frontmatter, so every link broke.
   Shown by "is kept when a numbered file is saved again with text that has no id" (got `…4`, expected `…2`).
5. `4b05e66be` SpaceFiles numbers a clashing id safely when two writers number it at once. Each number is
   now tried in a savepoint. Before, 3 of 4 concurrent writes failed with "Another node already has this id."
   Shown by "numbered at once by writers in two repositories: each gets a free one, none is refused".

## Pins

- `change-runner.pg.test.ts` › "a runner that starts while another is applying" › "commits nothing twice and
  leaves git with the last text" (`it.fails`). `ChangeRunner.drainAll` calls `reviveApplying` at its first
  call. That puts back EVERY `applying` entry (`DbChangeQueue.reviveApplying`), including one a live runner on
  another server-worker holds. Run: the live runner is paused before writing entry One's files; a new runner's
  first `drainAll` revives One and commits One and Two; the live runner resumes, writes One's older text and
  commits it. Git history: `['One', 'Two', 'One']`; `f/n.md` ends as `1` while the nodes hold `2`. A fix needs
  claim ownership or a lease, not a few lines. Interim code: noted for whatever replaces the runner.

## Observations (not fixed)

- `projectAll` in `create-core-services.ts` stops when any repository has an unsettled entry, and a `failed`
  entry counts. `NodesFollow` checks `hasWaitingChanges`, then reads git without the workspace lock. Both are
  interim with the queue.
- When `committed` throws after an entry was applied, the runner logs "could not be committed; trying again"
  although it was committed. Interim.
- `DbSpaceStore.create` on a repository waits for any open `SpaceFiles` transaction on that repository (the
  queue insert's foreign key holds a key-share lock on the repository row). Interim.
- A `writeMany` that gives one path twice has two `write` items (message `Update 2 files` for one file).

## Not run

- Part C (whole server): `f47a75533` made it reachable (the agent file tools write repository spaces through
  `SpaceFiles`), but it was dropped with the queue by the lead's note before I started it.
- `VersionControlService.commitQueuedChange`'s push and refused-push logging.
- The lead's stale `space-files.pg.test.ts` was run but not updated (9 failures, above).
