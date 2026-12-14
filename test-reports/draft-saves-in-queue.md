# Test report: draft saves in the change queue (D35)

Branch `test/draft-saves-in-queue`, from `origin/feat/spaces-and-nodes` at `e32013d3a`
(with `6951a8089`, the column it uses). Postgres 16 in Docker on port 55432, at most 2
vitest workers. The head of the branch is the commit that adds this report (see `git log`).

## Suites run (final run, together)

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| version-control/draft-saves.service.pg.test.ts (rewritten) | 16 | 0 | 0 |
| version-control/draft-bundler-queue.pg.test.ts (new) | 6 | 0 | 0 |
| version-control/draft-bundler.test.ts | 21 | 0 | 0 |
| database/draft-saves-into-queue.pg.test.ts (new, migration 0041 with rows) | 1 | 0 | 0 |
| database/qualified-branch-refs.pg.test.ts | 1 | 0 | 0 |
| auth/account-erasure.draft-saves.pg.test.ts | 3 | 0 | 0 |
| change-queue/change-runner-draft-saves.pg.test.ts (new) | 1 | 0 | 0 |
| change-queue/change-runner-git-service.pg.test.ts | 4 | 0 | 0 |
| spaces/repository-work-draft-saves.pg.test.ts (new) | 1 | 0 | 0 |
| spaces/space-source-change.pg.test.ts | 11 | 0 | 0 |
| workspace/store-locking-filesystem.test.ts | 8 | 0 | 0 |
| workspace/workspace.service.store-reads.test.ts | 30 | 0 | 0 |
| workspace/workspace.tools.store-reads.test.ts | 8 | 0 | 0 |
| workspace/workspace.tools.draft-search.test.ts | 3 | 0 | 0 |
| workspace/draft-store.test.ts | 1 | 0 | 0 |
| core/draft-saves-whole-server.pg.test.ts (new) | 1 | 0 | 0 |
| **Total** | **116** | **0** | **0** |

Also run once, not part of this feature, failing the same way at the parent commit
`48c543cfb` (so not caused by `e32013d3a`):

- `core/tools-over-nodes.pg.test.ts`: 211 passed, 5 failed (lock refusals of `copy_file`
  and `write_file`/`move_file` on the default branch, both spaces; "a batch in which one
  file changed is committed under that file's path"; at the parent 6 failed).
- `change-queue/change-queue.store.pg.test.ts`: 8 passed, 1 failed ("puts what a gone
  runner had taken back in the queue at a start": `reviveApplying` fails with Postgres
  error 22008, datetime field overflow, on `make_interval(secs => $4)`,
  `change-queue.store.ts:193`).
- `change-queue/change-runner.pg.test.ts`: 14 passed, 2 failed ("drainAll takes back what
  a stopped process left applying"), the same `reviveApplying` area.

## What broke and how it was brought to the model

Only `draft-saves.service.pg.test.ts` broke (4 of 6 failed: it read the table
`draft_saves` and imported `draftSaves`). It is rewritten on the queue. The table checks it
had (content with no mode refused by `draft_saves_content`) have no equal in
`change_queue_items`: the service still refuses such a save, the database no longer does;
the test now checks the queue's own `change_queue_items_operation` check instead.
The erasure, qualified-refs (stops before 0036) and bundler (a stand-in list) suites
already passed unchanged.

## What the new tests cover

- `DraftSavesService` on Postgres: one entry per draft and author (case of the address
  ignored), items in `seq` order with `write`/`delete`, `blob_id`, `mode`, `base_blob_id`;
  two authors two entries; a bot's saves apart per person behind it; all or none;
  latest item per path, `saveId` `<entry>:<seq>`, `savedAt` the entry's `created_at`,
  base from the first item; failed/conflict/applying read, applied and other kinds not;
  `isDraft` false answers none; `removeBundled` removes the named item and earlier ones of
  the path only, keeps a later save, settles emptied entries `applied` with `applied_at`,
  answers the count, 0 for a stale or bad id; `forget` across entries, other drafts
  untouched; `contentIds` of drafts and default branches, per repository, not of settled
  entries or removals; `draftsWithSavesOlderThan` by the database clock; 20 saves of one
  path by two writers at once (all kept, the last recorded read, one `removeBundled`
  settles all); `removeBundled` racing new saves, 15 rounds (never lost, no entry left
  unsettled without a file); author sealed at rest; table `draft_saves` gone.
- Bundler over the real queue and real git: two people on one draft (one commit each, the
  file saved by both lands in the later person's commit), a save landing during the bundle
  (kept, waiting, committed next time), a bot with its person (Made-by trailer), a held
  save (default branch moved under the draft) stays waiting, then `settle` commits and
  settles it; erasure of a person with a waiting draft save: the commit carries
  `Deleted user <...@erased.invalid>`, no trace of the name, content lands;
  `contentIds` keeps a waiting save's blob (and a default branch's) through
  `KbRepository.maintain` + prune, and lets it go once settled.
- Migration 0041 with rows: 0001 to 0040 applied, four `draft_saves` rows inserted out of
  order with authors sealed and blind-indexed by the application's own columns, plus a
  default branch entry with a message of its own; the real migrator runs 0041: one waiting
  entry with one item per row in `saved_at` order, `message` cleared, the other entry
  untouched, authors and made-by read back decrypted and equal, blind index still finds
  them, table dropped, then a bundle commits them one commit per person.
- `ChangeRunner`: a draft's waiting entries are never claimed (status, attempts,
  `claimed_at` unchanged) by `drain`, `wake`, `drainAll` or its job; the default branch's
  two entries are committed one each.
- `DbRepositoryWork.of`: drafts with unsettled saves named, default branch not; default
  branch's waiting entries counted; another repository's drafts not counted.
- Whole server (`KB_SAVE_BUNDLE_WINDOW_MS=1000`): `write_file`, `read_file` at once,
  `edit_file`, `move_file`, `delete_file`, and a second person's `write_file` and
  `edit_file` of the admin's file on the same draft: all waiting save entries; after the
  window two commits (`Bob Builder <bob@example.com>` "Update 2 files", the admin
  "Update 3 files"), every entry `applied` with no item, the draft reads the same, `main`
  holds none of it.

## Pins

None.

## Production fixes for the lead to review

- `75e456c26` fix: count each of the default branch's waiting entries into
  `waitingSaves` (`modules/spaces/repository-work.ts`). `DbRepositoryWork.of` read the
  branches with a `selectDistinct`, so three waiting entries on the default branch gave
  `waitingSaves: 1` (its doc says "How many saves wait"). Now grouped and counted. Shown by
  `spaces/__tests__/repository-work-draft-saves.pg.test.ts` ("expected 1 to be 3"). The
  only reader (`space-source-change.ts`) tests `> 0`, so behaviour there is unchanged.

## Other findings (not faults of the saves, for the lead to decide)

- Comments still naming the dropped table `draft_saves`: `workspace/draft-writer.ts:17`
  and `:105`, `workspace/store-locking-filesystem.ts:45`, `workspace/workspace.service.ts:869`,
  `version-control/draft-bundler.ts:74`. Code no longer uses the table.
- The database no longer refuses a draft save with content and no mode (the old
  `draft_saves_content` check); only `DraftSavesService` does.
- A bundle's commit message counts a save that changes nothing in git: on the whole server
  the admin's commit says "Update 3 files" and changes 2 (the old end of a move of a file
  never committed is a removal save). Same as before D35.
- Migration 0041 tags entries with `message = 'draft_saves:' || path` while it runs and
  clears every `save` entry whose message starts with that: a pre-existing waiting entry of
  the same workspace with such a message would be joined and cleared. Not reachable in
  practice; noted only.
- A second person may save on another's draft only with access to the folder: with the
  harness roles Bob got 403 `write-denied` (no read access to `KnowledgeBase`), so the
  whole-server test seeds Bob as Admin.

## Not run

- `contentIds` through a real server's repository collection (tested on `KbRepository`
  directly with `keepThroughCollection(() => saves.contentIds())`, as the server wires it).
- The full `core-backend` package, per the rules.
