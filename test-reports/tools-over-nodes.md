# Test report: the file tools over nodes (`test/tools-over-nodes`)

Feature under test: a default branch is read and changed through nodes. The commits covered:
`f47a75533`, `d9817426e`, `169deb625`, `326581e44`, `42df7f773`, `e39c0ad50`, `727b89cc2`, `14d19544a`,
`27947093a`, `3cbd4729c`, `54944219e`, `d1318cc96`.

`origin/feat/spaces-and-nodes` is merged in up to `d1318cc96`. Everything runs through the whole server on
Postgres 16 (port 55432) with real git, at most 2 vitest workers.

Head of the branch: the commit that adds this version of the report, on top of `49078a7d8`.

## Suites run (last run of each, on this branch at `d1318cc96`)

| Suite | Passed | Pinned (`it.fails`) | Failed |
|---|---|---|---|
| `src/core/__tests__/tools-over-nodes.pg.test.ts` (mine) | 213 | 2 (1 case, in each of the 2 spaces) | 1, intermittent (fault 2) |
| `src/core/__tests__/spaces-whole-server.pg.test.ts` | 16 | 0 | 0 |
| `src/core/__tests__/personal-space-tools.pg.test.ts` | 18 | 0 | 0 |
| `src/core/__tests__/personal-space-routes.pg.test.ts` | 9 | 0 | 0 |
| `src/modules/skills/__tests__/personal-skills.pg.test.ts` | 6 | 0 | 0 |
| `src/modules/workspace/__tests__/app-saves-without-checkout.pg.test.ts` | 14 | 0 | 0 |
| `src/modules/version-control/__tests__/version-control.several-repositories.pg.test.ts` | 2 | 0 | 0 |
| `src/core/__tests__/personal-space-catalogue.pg.test.ts` | 10 | 0 | 0 |
| `src/core/__tests__/only-default-protected.pg.test.ts` | 4 | 0 | 0 |
| `src/modules/tool-manuals/__tests__/personal-tools.pg.test.ts` | 14 | 0 | 0 |
| `src/modules/spaces/__tests__/tool-space-paths.test.ts` | 10 | 0 | 0 |
| `src/modules/change-queue/__tests__/change-runner-git-service.pg.test.ts` (not mine; see below) | 4 | 0 | 0 |
| `src/modules/change-queue/__tests__/change-runner.pg.test.ts` (not mine; see below) | 14 | 0 | **2** |

- **`change-runner.pg.test.ts`:** two tests fail with and without my edit to that file, so they fail on the
  feature branch itself. They are "drainAll takes back what a stopped process left applying > at its first call
  ..." (got `[]`, expected `['Left half-taken', 'Behind it']`) and "... while a live runner is applying an entry
  ..." (one entry where two were expected). That suite is `test/write-path`'s.
- **Runner suites edited:** I only gave the hand-built `ChangeRunner`s the new required `bytes` member
  (`3cbd4729c`). In `change-runner-git-service.pg.test.ts` and the main runner of `change-runner.pg.test.ts` it
  reads the blob from the checkout. Every other hand-built runner gets one that refuses (`noBytes`), since those
  tests queue no file that is not text.

## What `tools-over-nodes.pg.test.ts` covers

Every case below runs for two spaces: one kept by Hexis in a repository of its own ("Hand Book"), and
`KnowledgeBase`, a folder of the first repository of an existing deployment. The catalogue cases run in the first
repository's `Skills` space and in a skills space kept by Hexis ("Field Skills"). The personal space has its own
block.

1. **The nine tools on the default branch:** the answer, the node, and the commit by the caller with its subject.
   - Three writes in a row give three commits, in order.
   - `mkdir` now reaches git as the caller (`Add <folder>`, a `.gitkeep`); since `54944219e` it is no longer
     a node only.
   - A folder delete or move gives one commit each, and the checkout is clean.
   - After each block, every node equals git.
2. **Read-your-write:** a write is seen at once by `read_file`, `list_files` and `grep`.
3. **Access:** no rule, read only, and write; on a file and on a folder; for each tool. Nobody learns of a file
   they may not read.
4. **A draft** is answered by the handlers and leaves the default branch alone; a merge brings its text to the node.
5. **A document and an image:** extracted text and the picture are read; `file_stat` answers; text over them is
   refused.
6. **`write_files`, `copy_file` and id numbering over nodes.** Upload, zip upload and `unzip` also run here.
7. **The app's file routes (`169deb625`, `727b89cc2`, `27947093a`):**
   - `PUT` / `GET` / `DELETE`, `ifAbsent`, `ifMatch`, and two concurrent `PUT`s; a draft; app saves alternating with
     `edit_file`.
   - `PUT`, `PUT`, `DELETE` give exactly three queue entries (`Add <path>`, `Update <path>`, `Delete <path>`,
     with the path inside the space), three commits with those subjects, each entry's `commit_sha` equal to its
     commit, and no `pending_commits` row at any point.
   - Ten app saves give ten commits whose subjects are their queue entries' messages, in both spaces.
   - A `write_file` emits `fs-tree-changed` for the default branch's workspace on the event bus.
8. **The tree (`42df7f773`):**
   - A `write_file` is in the tree at once and gone at once after `delete_file`; a new folder appears with its
     folders.
   - The read filter hides a file a member may not read and counts it in `withheld`.
   - A `.bevelignore` in a space still hides what it names.
   - The order is the same as the working copy's (compared with a draft of the same commit; names `b.txt`, `B.md`,
     `a.txt`, `_under.md`, `10.txt`, `9.txt`, `Z/`, `y/`, `ä.txt`).
   - A draft's tree is unchanged.
   - `roles.yaml` and a root folder in no space (`Archive/`) are still listed beside the spaces.
9. **Single-path reads (`326581e44`):** after `delete_file`, `GET /file` is 404 at once (5 rounds). A `PUT` with
   `ifMatch` holding the previous `PUT`'s text succeeds at once (5 chains of three). The node never goes back to
   older text after a write and an `edit_file` (10 rounds).
10. **No wait for git (`727b89cc2`):** right after a `PUT`, the latest queue entry was `waiting` or `applying` (seen:
    `waiting`, then `applying` ×4). `GET /file`, the tree and the skill catalogue already show the change, then git
    gets it.
11. **The catalogues (`e39c0ad50`):**
    - A skill written with `write_file` is listed at once by `GET /skills` and `list_skills` and served by
      `get_skill`. It is gone at once when its folder is deleted (`get_skill` then answers 200
      `{ ok: false, error: 'not_found' }`).
    - A `.tool` file is listed at once by `GET /tools`.
    - A plugin made with `POST /plugins` should be listed at once by `GET /plugins` (see fault 2).
    - A skill on a draft is not in the released catalogue.
    - A member denied the plugin's folder sees none of it (skills, `list_skills`, tools, plugins, `get_skill`).
    - A skill saved with `PUT /file` is listed at once.
12. **Uploads through nodes (`3cbd4729c`):**
    - An image is read back by `GET /file/raw` at once, byte for byte, and is in the tree at once. A second upload
      with other bytes works too.
    - Each upload gives one commit by the caller (`Add` / `Update`), git holds the bytes exactly, and the checkout
      is clean.
    - The same bytes again give no queue entry and no commit. A Markdown upload reads back with its `id:`.
    - Byte for byte, at once and from git: a NUL byte, invalid UTF-8, CRLF, a BOM, a lone CR.
    - A folder at the path gives 409 `space-path-is-folder`; more than 50 MB gives 413; an upload on a draft is
      unchanged.
13. **Tools on the default-branch filesystem (`d1318cc96`):**
    - `unzip`: the files are listed, grepped and read at once, then committed as the caller; the checkout is
      clean.
    - `copy_file` and `move_file` of a binary inside a space work: read and listed at once, git holds the bytes,
      the checkout is clean.
    - Between two spaces of one repository, `copy_file` works and `move_file` answers 400 `cross_space_move`.
    - `copy_file` onto a file that is there answers 409; `move_file` onto one answers 409 `space-path-taken`.
    - `file_stat` answers for a text file, a binary and a folder.
    - `read_file` of a `.docx` uploaded a moment ago answers its text.
    - A `copy_file` onto a path another person holds the editor lock of answers 409 `path-held`, and nothing is
      written or queued.
    - A path in no space keeps the old behaviour: no queue entry, and the old commit (`Update Outside/note.txt`).

## Round after `f78ee22b0` (editor lock, `ec124f186`)

- Merged `origin/feat/spaces-and-nodes` at `f78ee22b0`. `tools-over-nodes.pg.test.ts`: **220 passed, 0 pinned, 0 failed**
  (full run). Other suites not rerun this round.
- Fault 1 (node handlers ignored another person's editor lock) is fixed and unpinned. With Wes holding the lock:
  - `write_file`, `edit_file`, `delete_file` and `move_file` of the held file each answer 409 `path-held`;
    the nodes and the queue are unchanged.
  - New: `delete_folder` and `move_file` of a folder holding one held file both answer 409 `path-held`;
    nothing changes.
  - New: the caller's own lock does not stop their own `edit_file` or folder `move_file`.
  - Both spaces pass.
- **Test change:** the rules' `access.md` updates are queued too now ("Update access.md from the access
  settings"), between other changes. The suite now counts queue entries without them, and reads and counts commits
  by the paths each test changes; a listing in the access block leaves `access.md` out.
- **Fault 2** (a new plugin of the first repository listed late) goes to the plugins session. The test still prints
  `PLUGINS not listed at once` when it happens; it did not happen in this round's full run.

## Faults found (open)

1. **The node handlers ignore another person's editor lock** (pinned in both spaces).
   - With Wes holding the lock on `Held2/held.png` and `Held2/held.txt`, the admin's `move_file` and
     `write_file` both answer 200, and the nodes change under him.
   - Before `f47a75533` the lock refused a tool change of a file someone else was editing. The node handlers in
     `database-space-tools.ts` (`write_file`, `edit_file`, `delete_file`, `move_file`, `delete_folder`,
     `write_files`, `copy_file` of text) never ask for it.
   - Tools on the new filesystem do respect it: `copy_file` of a binary onto a held path answers 409 `path-held`.
2. **A plugin made in the first repository is not listed at once by `GET /plugins`.**
   - Seen in about half of the runs, always in the first repository's `Skills` space, never in the space kept by
     Hexis. `POST /plugins` answers 201 and `GET /plugins` answers `{"plugins":[]}`; the plugin is listed about
     1.7 s later.
   - The plugin catalogue of the first repository seems to follow git there, not the nodes.
   - Not pinnable with `it.fails` since it is intermittent. The test stays as a behaviour test and prints
     `PLUGINS not listed at once` with the delay when it happens.
3. **Two refusals of `SpaceFiles.writeBytes` cannot be reached through a public entry point:**
   - Over 50 MB: the upload route refuses first, with its own 413 and no `kind`.
   - `space-needs-file-storage`: no workspace route or tool sends bytes to a personal space. The tools answer
     `database_space` there.

   I tested what the routes do and could not test those two kinds.

## Fixed since the last report (rechecked)

- **The node going back to older text:** fixed in `326581e44`. Unpinned; 10 rounds, both spaces, pass.
- **The deadlock on a folder move:** gone. 20 runs of the folder case (40 cases) had no deadlock in the Postgres
  log. Five of those runs failed differently: right after a start, the first repository's checkout briefly held an
  untracked `KnowledgeBase/access.md` (once also staged files) while the access mirror wrote and committed it. The
  clean-checkout check now waits up to 20 s for it.
- **The subject of a one-file batch:** fixed. Unpinned; passes.
- **The top-level `SKILL.md` named "skill":** fixed. Unpinned in `personal-skills.pg.test.ts`; passes.
- **Numbered ids after a personal folder move:** fixed by the lead (`personal-folder-move` not rerun here, as asked).
- **A folder `DELETE` through the app** is now one commit (`Delete AppRoutes/Del2`), and the folder's node goes
  with it. Both pins are removed; both pass. Before `54944219e` it gave one commit per file and left an empty folder
  node in `list_files` and the tree.
- **`RACE` (two concurrent `PUT`s, git behind the node):** not seen again in any run. The upload-after-write 500
  ("git commit failed") was not seen again either.

## Pinned

- `tools-over-nodes.pg.test.ts`, "write_file and move_file of a file another person holds the editor lock of are
  refused, and the nodes stay" (both spaces). Produced: both answer 200 and the nodes change. Where:
  `database-space-tools.ts` never asks the lock (fault 1).

## Production fixes for the lead to review

None new in this round. The earlier two (`aa26244fd`, `731f7b0ce`) are taken.

## What the tools and routes on the old handler, or the new filesystem, do now

- **`unzip`** (now through `DefaultBranchLockingFilesystem`):
  - Answers `{ destination, extracted, skipped }`, and `extracted` names the space's paths.
  - The files are in the nodes at once.
  - One commit per extracted file, by the caller (`Add Unz/out/pic.png`, `Add Unz/out/inner/a.txt`,
    `Add Unz/out/b.md`). Not pinned, as asked.
- **`copy_file` / `move_file` of a binary:** through the new filesystem inside a space (node at once, queued, the
  caller's commit). A move to another space is refused like any move.
- **`file_stat`** of a space path: `createdAt` and `modifiedAt` are both "now" (`default-branch-locking-filesystem.ts`
  sets them). Nothing in the platform reads them: no backend module, no frontend code, no guide text. They only
  reach an agent through `file_stat`'s answer, where "now" is misleading. The node's `updated_at` could be used.
- **Upload (`POST /workspace/:id/upload`):** through nodes (see 12). An upload of a zip with `apply_file_upload`
  lands as its entries, and node equals git.
- **The review / diff revert on a default branch:**
  - In the space kept by Hexis, `GET /review` and `POST /review/reject` answer `{ session: null }`.
  - In the first repository they answer a session with `baselineRef: ''`, `createdAt` 1970-01-01, and every file
    of the repository listed as `added` (`Archive/old.md`, `KnowledgeBase/Guide.md`, ...).
  - In both, a reject of a space path changed neither the node nor git.
  - That review session on a default branch looks meaningless (no baseline). Nothing harmful was seen, but a
    reject without `path` was not tried.
- **A read-scope connection:** cannot be made. `tool-auth.middleware.ts` gives every credential `scope: 'write'`
  ("the read path is dormant"). `ReadOnlyFilesystem` is not reachable from a public entry point, so it is not
  tested.
- **A path in no space:** the old pipeline. There is no queue entry; the commit's subject is
  `Update Outside/note.txt`.

## Tests of replaced behaviour (this round)

- `tools-over-nodes.pg.test.ts`, "mkdir: ... git has no empty folder to commit": it asserted that nothing was
  queued. Since `54944219e` a folder is committed. Rewritten as "mkdir: answers created, makes a folder node, and
  git gets the folder by the caller".
- The app-route tests that read git straight after a `PUT` (a `PUT` answered after its commit) are rewritten to
  wait for git (`727b89cc2`).
- The comparison of nodes with git now skips `.gitkeep`: since `54944219e` a folder is its own node and the
  `.gitkeep` has none.

## Wording that may change (asserted as it is now)

As listed in earlier rounds, plus:
- commit subjects `Add <folder>` for `mkdir`, `Delete <folder>` for a route `DELETE` of a folder, and the queue
  messages naming the path inside the space;
- 409 `space-path-taken` (move onto a file), 409 `path-held` (copy onto a held path), 409 `space-path-is-folder`
  (upload onto a folder);
- `get_skill`'s `{ ok: false, error: 'not_found' }`.

## Not run

- `personal-folder-move.pg.test.ts`: its agent reruns it.
- The starter-pack suite (`test/branch-form`'s).
- `space-files*.pg.test.ts` and `write-path-whole-server.pg.test.ts` (`test/write-path`'s).
- A read-scope connection (see above).
- The `SpaceFiles` refusals that no public entry point reaches (fault 3).
