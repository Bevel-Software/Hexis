# Upgrade proof: 0.46 -> feat/spaces-and-nodes

**Rerun in one command** (from a clean container, at the repository root):

```
test-reports/upgrade-from-0.46/run-all.sh
```

- **Needs:** git, node 22, pnpm 10, curl, openssl and a running docker daemon. It pulls `postgres:16`, clones `v0.46.0` and the branch, and builds both.
- **How long:** 5 min 13 s here, with a warm pnpm store and the postgres image already pulled. A cold container also pays for two `pnpm install`s and the image pull; that was not timed.
- **What it does:** parts 1 to 5 below, unattended.
  - Seeds 0.46, records 0.46 baselines (what bob lists, catalogues, marketplaces), stops it cleanly and snapshots.
  - Starts the new server twice with the overlap probe and runs every check.
- **Results:** `$WORK/results.md`, one PASS/FAIL/NOTE line per check, with the call's answer on a FAIL. Logs are in `$WORK/logs/`. The exit code is the number of FAILs.
- **Options:**
  - `NEW_DIR=<checkout>` tests a local checkout, which is built in place; this is how to test a change to how the start prepares repositories.
  - `NEW_REF=<branch|sha>` sets what to clone.
  - `WORK` (default `/tmp/hexis-upgrade-proof`), `PORT` (3101), `PG_PORT` (55433).
  - `KEEP=1` leaves the server and postgres running.
- **Secrets:** passwords and keys are generated into `$WORK/env` and never printed.
- **Files:**
  - `run-all.sh`: orchestration.
  - `seed.mjs`: 0.46 content and baselines.
  - `check.mjs`: the checks.
  - `lib.mjs`: REST + MCP client.
  - `pg-overlap-probe.cjs`: test-only preload that logs two queries sent on one busy pg connection.
- **Replaced helpers:** the round 1 and 2 helpers (`hx.mjs`, `reset.sh`, `run.sh`, `check-content.mjs`, `marketplace-clone.sh`) were replaced by these files and are in the git history.

## Round 1

- Old: tag `v0.46.0` (c071a5fd5). The tag `@bevel-software/platform-shared@0.46.0` does not exist on the remote; `v0.46.0` is the 0.46 release tag.
- New: `feat/spaces-and-nodes` at 2dbd47c85.
- One `postgres:16` container; `GIT_MODE=managed`; one `WORKSPACES_ROOT`, one `BACKUPS_ROOT`; folders set on the setup API to `KnowledgeBase` / `Skills` / `Plugins`.
- Scripts: `upgrade-from-0.46/hx.mjs` (REST + MCP client), `seed.mjs`, `run.sh`, `reset.sh`; what was made: `upgrade-from-0.46/manifest.json`.

## 1. Old server (0.46) on a fresh database — PASS
Started with `tsx src/main.ts` (core-backend dist). `/api/ready` ok. No warn/error at start.
`POST /api/setup/settings {knowledgeBaseDir, skillsDir, pluginsDir}` → complete; branch `main` named for the managed repository. Admin signed in through `POST /api/auth/login`.

## 2. Content — PASS
All made through `/api/mcp` tools and the 0.46 REST routes (details in manifest.json):
- Pages `KnowledgeBase/Engineering/{Overview,Runbook,History}.md`, `KnowledgeBase/Sales/Pricing.md`, `KnowledgeBase/Secret/Plan.md`; `KnowledgeBase/access.md` (read everyone).
- `KnowledgeBase/Secret/access.md`: `read: [deny Bob Tester <bob@example.test>, everyone]`. Checked on 0.46: bob is refused `Secret/Plan.md`, reads `Sales/Pricing.md`; admin reads both.
- Second user bob (`POST /api/admin/accounts`).
- Skill `Skills/Engineering/release-notes/SKILL.md`; plugin `Weather` (`create_plugin`) with `skills/forecast/SKILL.md` and `software.bevel.hexis/tools/weather.tool` (id `weather_api`, inline).
- `POST /api/plugins/personal` → `Plugins/personal/admin-<id>` (+ skill `my-notes`, tool `my_personal_tool`); `POST /api/knowledge/personal` → `KnowledgeBase/personal/admin-<id>` (+ `Todo.md`).
- Root `.bevelignore` replaced with `*.tmp`, `scratch/`.
- Links in Overview.md: relative `Runbook.md`, root-absolute `/KnowledgeBase/Sales/Pricing.md`, image `../Images/logo.png`.
- PNG `KnowledgeBase/Images/logo.png` (120 bytes, sha256 cb853cb0…8d7d) through `request_file_upload` + `apply_file_upload`.
- Draft `admin/draft-edits`: Runbook edit + DraftOnly.md committed (bundled after 3 min); `PendingSave.md` saved but still uncommitted at stop.
- CR #1 (admin/open-cr, Discounts.md) open; CR #2 (admin/merged-cr, Pricing enterprise line) merged at 5e7456f9.
- History.md: two commits on main (4b93ef6f, 2d9ab722).
- 0.46 catalogues: `list_skills` = forecast, my-notes, release-notes; `list_tool_setup` = my_personal_tool, weather_api.

## 3. Stop and snapshot — PASS
SIGTERM; log `shutdown complete in 6ms`, no warn/error in the whole 0.46 run. Data copied to `snapshot/data`, database dumped with `pg_dump -Fc`. Managed repo: `backups/managed-repository/knowledge-base.git`, refs main 4b93ef6, admin/draft-edits 1600a4a, admin/open-cr e4f39b1.

## 4. New server on the same database and folders — PASS (ready), 1 warn
Same env file, `GIT_MODE=managed` kept as UPGRADING.md asks. `/api/ready` 200 after ~4 s. Migrations ran ("Core migrations complete."), repository moved to `backups/.kb-repositories/primary/knowledge-base.git`, "made the first spaces: KnowledgeBase, Skills, Plugins", access rules imported (9/9/2).
Every warn/error line at start-up:
- `{"level":40,"module":"setup","msg":"The environment still sets what used to name the deployment's repository (gitMode). It is no longer read: the repository is kept in the database, and changed in its space's settings. Remove these variables."}`
- stderr (not pino): `DeprecationWarning: Calling client.query() when the client is already executing a query is deprecated and will be removed in pg@9.0.`

**FAIL (docs vs behaviour): the first start wrote 13 commits into the repository**, as `Bevel Workflow <bevel-workflow@bevel.software>`, while UPGRADING.md ("The start no longer maintains a repository") says that apart from the layout migration the start no longer writes files into a repository:
- 10 × `Give <path> an id of its own` (prepends `---\nid: <slug>\n---` to every .md page, or adds `id:` to SKILL.md frontmatter);
- 3 × `Update access.md from the access settings`: every `access.md` (root of each space, `Secret/`, plugin, personal) rewritten with `folder: <uuid>` + "Written by Hexis from the access settings. Changes made here are not read." Their old frontmatter (who may change the access.md; the plugin's `read: everyone` that made it discoverable) is dropped. `Plugins/access.md` and `Skills/access.md` are new files.
Diff: `git diff 4b93ef6 e78280b` in the managed repository (17 files, +60 −41).

## 5. Checks on the new server
| Check | Result |
|---|---|
| Spaces for knowledge root, Skills, Plugins | PASS: `GET /api/spaces` → KnowledgeBase (knowledge), Plugins (skills), Skills (skills), all `repositoryKey: primary`, `defaultBranch: ~primary~main` |
| Pages same text | FAIL (text changed, body intact): every .md page now starts with `---\nid: <slug>\n---\n` (see part 4). E.g. `read_file {branch:main,path:"KnowledgeBase/Engineering/Overview.md"}` → `"---\nid: overview\n---\n# Engineering overview\n..."`; body after the block is byte-equal for all 7 pages. `KnowledgeBase/access.md` and `Secret/access.md` rewritten (part 4) |
| Skills / plugin skill / .tool text | PASS for weather.tool (byte-equal); SKILL.md files gained an `id:` line |
| Space file API | Note: `GET /api/spaces/<KnowledgeBase id>/files` → 404 `space-not-found`; by code it serves only database-kept personal spaces, so git spaces are read through the workspace tools |
| PNG byte for byte | PASS: `request_file_download` → 120 bytes, sha256 cb853cb0…8d7d, same as uploaded |
| `list_skills` / `get_skill` | PASS: forecast, my-notes, release-notes; get_skill returns each body |
| `list_tool_setup` | **FAIL**: `list_tool_setup {body:{}}` → `{"tools":[],"invalid":[],"onBranchOnly":[],...}` (0.46 listed `weather_api`, `my_personal_tool`). Same with `branch:"main"`, `GET /api/tools` → `{"tools":[],"invalid":[]}`, `GET /api/tools/weather_api/manual` → 404. Still empty after a restart, after the personal space move, and for a new `.tool` (`after_upgrade_tool`) written after the upgrade. The `.tool` files are in the repository and readable. Not checked whether a fresh (non-upgraded) deployment shows the same |
| Access rule | PASS: bob `read_file Secret/Plan.md` → "You don't have permission"; bob reads Sales/Pricing.md; admin reads Plan.md; bob refused admin's personal Todo.md |
| Draft keeps edits | PASS: `admin/draft-edits` still has Runbook edit + DraftOnly.md, and the save that was uncommitted at stop (PendingSave.md, `uncommittedPaths`). Opened as CR #3 and merged (826ce5bc) |
| Open CR | PASS: #1 still `open`; `merge_change_request {number:1}` → merged 1b39deba |
| Merged CR | PASS: #2 still `merged` |
| Links | PASS: Overview's relative `Runbook.md` and root-absolute `/KnowledgeBase/Sales/Pricing.md` targets read; `resolve-path`/`resolve-id` on `/api/workspace/~primary~main/...` give `runbook`, `pricing`. Note: `Images/logo.png` has no node id (resolve-path → 404) |
| History | PASS: `list_file_changes History.md` → 67de98ac (id commit), 4b93ef6f, 2d9ab722 |
| Personal plugin / folder | Old routes: `POST /api/plugins/personal` and `/api/knowledge/personal` → 404 (removed, as UPGRADING says). `my_plugin` → `{"path":"admin's Skills and Tools","created":true}`; `my_knowledge_folder` → `{"path":"admin's Knowledge","created":true}`. Old content is in the personal spaces afterwards (Todo.md, skills/my-notes/SKILL.md, software.bevel.hexis/tools/mytool.tool, with id lines) and was removed from the repository by two commits `Delete personal/admin-<id>` authored as admin (f470bf2, 4c69e32). PASS, with: the move happens on the first `my_plugin` call, not at start; `my_personal_tool` is not in `list_tool_setup` (FAIL above) |
| Second restart | PASS for commits: main stayed f470bf22, no new commit. Same warn (gitMode) and pg DeprecationWarning again. `refs/kb-kept/content` tree ref moved (ad54286 → 8a01c61). The layout steps ran again ("groups-to-plugins: ok — no changes", etc.) although UPGRADING.md says "After that first start the layout is not checked again" |
| New page / move with links / new draft / CR | PASS: AfterUpgrade.md created; `move_file Engineering/Runbook.md → Ops/Runbook.md` rewrote 3 links (Overview, AfterUpgrade, Runbook's back link), `resolve-id/runbook` follows; draft `admin/after-upgrade` + CR #4 merged (6864d780) |
| Root `.bevelignore` | Stays in the repository unchanged; no longer applied (`probe.tmp` listed), as UPGRADING.md documents |

## 6. UPGRADING.md vs a 0.46 start
UPGRADING.md says "You can upgrade from any earlier release"; the newest assumed version anywhere is 0.46 (lock files, personal plugins under `Plugins/personal/`). 0.46 is not older than anything it assumes.

## Not tested
On the new server bob (not an admin) sees the folder name `admin-<id>` under `KnowledgeBase/personal` but cannot read in it; whether 0.46 showed that name too was not checked. Also not checked: whether `list_tool_setup` is empty on a fresh deployment of this branch.

---

# Round 2: new head 4c06e8c03

Snapshot restored with `reset.sh`. `new` is at `feat/spaces-and-nodes` 4c06e8c03 (includes 8013ad667 "the tool catalogue is read with no workspace of its own"), rebuilt (shared, mcp-core, core-backend). The server was started with `NODE_OPTIONS="--require test-reports/upgrade-from-0.46/pg-overlap-probe.cjs --trace-deprecation --stack-trace-limit=200"`. The probe is a test-only preload that logs both SQL texts when a query is sent on a busy pg client. No production code was changed.

## Parts 4–6 again
| Check | Result |
|---|---|
| Start, `/api/ready` | PASS: 200 after ~4 s. Warn lines: only the `gitMode` warning; plus the pg DeprecationWarning (item 2) |
| First-start commits | 13 × Bevel Workflow, as in round 1 (now documented) |
| Spaces | PASS: KnowledgeBase, Plugins, Skills, plus admin's two personal spaces after `my_plugin` |
| Page text | Body unchanged after the `id` block on all pages; access.md files rewritten (now intended) |
| PNG | PASS: sha256 cb853cb0…, 120 bytes |
| `list_skills` / `get_skill` | PASS |
| Access rule | PASS: bob refused `Secret/Plan.md`; admin allowed |
| Draft | PASS: still holds Runbook, DraftOnly and PendingSave edits; CR #3 merged bdd1e186 |
| Open / merged CR | PASS: #1 open → merged 66bf8e53; #2 still merged |
| Links | PASS: `resolve-path` gives runbook, pricing, overview |
| History | PASS: History.md shows c149b466 (id), 4b93ef6f, 2d9ab722 |
| Personal plugin / folder | PASS: `my_plugin` → `{"path":"admin's Skills and Tools","created":true}`; `my_knowledge_folder` → `{"path":"admin's Knowledge","created":true}`; old content is now in those spaces |
| Second restart | PASS: no new commit on any branch (only the `refs/kb-kept/content` tree ref moved, as in round 1). Same gitMode warning and the same pg overlap again |
| After the upgrade | PASS: new page, `move_file` (3 links rewritten, none left), draft `admin/after-upgrade`, CR #4 merged |
| UPGRADING.md vs 0.46 | Unchanged: nothing in it assumes a version newer than 0.46 |

## 1. Tool catalogue — PASS (fixed)
- Before `my_plugin`, `list_tool_setup` (admin) lists `my_personal_tool` and `weather_api`, and `invalid` is `[]`. `GET /api/tools` returns 200 with the same two. `GET /api/tools/weather_api/manual` returns 200 with the UTCP manual (tool `current`).
- After `my_plugin`, `my_personal_tool` is listed at `admin's Skills and Tools/software.bevel.hexis/tools/mytool.tool`, and `GET /api/tools/my_personal_tool/manual` returns 200.
- A `.tool` written after the upgrade (`after.tool`, id `after_upgrade_tool`) shows up in both `list_tool_setup` and `GET /api/tools`; its manual returns 200.

## 2. pg DeprecationWarning — the code path
`--trace-deprecation` alone stops at an async boundary. This is the full trace (drizzle frames kept, 200-frame limit):
```
DeprecationWarning: Calling client.query() when the client is already executing a query is deprecated and will be removed in pg@9.0. ...
    at KeyedClient.query (node_modules/.pnpm/pg@8.22.0/node_modules/pg/lib/client.js:715:7)
    at KeyedClient.query (packages/core-backend/src/modules/database/connection.ts:167:26)
    at drizzle-orm/src/node-postgres/session.ts:161:26
    at NodePgPreparedQuery.queryWithCache (drizzle-orm/src/pg-core/session.ts:71:18)
    at drizzle-orm/src/node-postgres/session.ts:160:17
    at Object.startActiveSpan (drizzle-orm/src/tracing.ts:27:11)
    at drizzle-orm/src/node-postgres/session.ts:154:32
    at Object.startActiveSpan (drizzle-orm/src/tracing.ts:27:11)
    at NodePgPreparedQuery.execute (drizzle-orm/src/node-postgres/session.ts:134:17)
    at drizzle-orm/src/pg-core/query-builders/select.ts:1120:27
    at Object.startActiveSpan (drizzle-orm/src/tracing.ts:27:11)
    at PgSelectBase.execute (drizzle-orm/src/pg-core/query-builders/select.ts:1119:17)
    at PgSelectBase.then (drizzle-orm/src/query-promise.ts:31:15)
    at process.processTicksAndRejections (node:internal/process/task_queues:103:5)
```
The trace has no Hexis frame above `connection.ts`, because drizzle's thenable is awaited. The probe printed the queries that collided on one client, at every start (first and second):
- `#1` NEW and ACTIVE are both `select "id", "public_id", … from "nodes" where ("nodes"."kind" = $1 and "nodes"."space_id" is null and "nodes"."path" is null and "nodes"."deleted_at" is null) order by "nodes"."created_at", "nodes"."name", "nodes"."id"`, which is `NodeStore.listOutsideSpaces` (`modules/nodes/node.store.ts:84`).
- `#2` NEW is `select "value" from "deployment_settings" where "deployment_settings"."key" = $1 limit $2`, while the nodes query is still active and a second one is queued.

These are exactly the three queries of `DbRolesGroupsStore.read()` (`modules/roles-groups/db-roles-groups.store.ts:49-54`), which runs them in `Promise.all` on one executor `on`. Within one process the three can only share a pg client when `on` is a transaction. That is `change()` (same file, line ~65): `this.db.transaction(async (tx) => { … pg_advisory_xact_lock … const before = await this.read(tx); …`. So three queries run at once inside the roles-groups transaction. Which start-up step calls `change()` was not traced.

## 3. Bob sees `admin-<id>` under `KnowledgeBase/personal` — FAIL (new behaviour)
- **0.46** (same snapshot, same call): `list_files {branch:"main",path:"KnowledgeBase/personal"}` as bob → `{"path":"knowledge-base/KnowledgeBase/personal","entries":[]}`.
- **New head**, before `my_plugin`, the same call as bob → `{"entries":[{"name":"admin-ab796c11-4555-4695-8a62-08c84a5bfe94","type":"directory","canWrite":false}]}`.
- Only that call shows it. Bob gets "You don't have permission" from `list_files` and `file_stat` on the folder itself. `grep {pattern:"todo",ignore_case:true}` → `[]`. `GET /api/workspace/~primary~main/files` (the app's tree) lists `personal` but not `admin-<id>`. `resolve-path` → 404. `kb-files` does not include it.
- Both versions show bob the `personal` folder itself under `KnowledgeBase`. Bob cannot read `Plugins` at all in either version.

## 4. Marketplace — PASS
Fetched with a connection key from `POST /api/mcp/external-api-keys`, through `git clone http://127.0.0.1:3101/git/marketplace.git` (Bearer key), and the GitHub-shaped `GET /api/v3/repos/git/marketplace/zipball/HEAD` (200).
- **Admin, 0.46 baseline:** `skills/{forecast,my-notes,release-notes}`, `plugins/weather/skills/forecast`, `plugins/skills-and-knowledge/skills/{my-notes,release-notes}`, `plugins/hexis-all/skills/{3}`.
- **Admin, new head before `my_plugin`:** identical file list.
- **Admin, after `my_plugin`:** the marketplace was recompiled, still with the same SKILL.md list, `my-notes` included. The zipball returns the same 9 SKILL.md files.

## 5. Bob sees nothing of admin's — PASS
`list_skills` → `{"skills":[]}`. `list_tool_setup` → `{"tools":[]}`. `GET /api/tools` → `{"tools":[],"invalid":[]}`. `GET /api/tools/my_personal_tool/manual` → 404. Bob's marketplace (git and zipball) has no SKILL.md, and no file mentions `my-notes`, `my_personal_tool` or `personal`, before or after the move. These match bob's 0.46 baseline.

## 6. App endpoints over HTTP (admin and bob)
| Call | Answer |
|---|---|
| `GET /api/config` | 200: `branchModel.defaultBranch` `~primary~main`, `kbLayout` KnowledgeBase/Skills/Plugins |
| `GET /api/spaces` | 200 (admin: 5 spaces incl. personal; bob: KnowledgeBase only, `mayManage:false`) |
| `GET /api/workspace` (the bootstrap `getOrCreateWorkspace`), also `?branch=~primary~main` | 200, workspace `~primary~main` |
| `GET /api/workspace?branch=main` | **404 `{"kind":"branch-not-found","branch":"main","error":"There is no branch named main."}`**. 0.46's app URLs were `/workspace/main/<path>`. Whether the new frontend turns such a URL into `~primary~main` before calling was not checked (the frontend was not run). MCP tools still accept `main` |
| `GET /api/workspace/~primary~main/files`, `/kb-files`, `/file?path=…Overview.md`, `/workflow/branches`, `GET /api/auth/me` | 200 for both. Bob's `kb-files` has no Secret or personal file |

Scripts added: `pg-overlap-probe.cjs`, `marketplace-clone.sh`.

---

# Round 3: head bf3b12e5c, with `run-all.sh`

Run as `NEW_REF=bf3b12e5c test-reports/upgrade-from-0.46/run-all.sh` from scratch. It finished with **1 FAIL**. The full table is in `upgrade-from-0.46/results-bf3b12e5c.md`.

## 1. Overlapping queries — PASS
- **1st start:** the probe logged 0 overlaps, and 0 `Calling client.query() when the client is already executing a query` warnings.
- **2nd start:** the same.
- **No DeprecationWarning of any kind** in either log. The probe now reads pg's internal `_activeQuery`/`_queryQueue`; its first version read the public getters and caused two harmless pg deprecations of its own.
- **Control run:** the same script against 4c06e8c03 (before the fix) FAILs both starts. Its first overlap is the `select … from "nodes" where kind = $1 and space_id is null and path is null and deleted_at is null` pair, plus the `deployment_settings` query, as in round 2. So the probe does catch it.

## 2. Items 3 to 6 on the head
- **Bob's listing — FAIL, unchanged from round 2.** The call is `list_files {branch:"main",path:"KnowledgeBase/personal"}` as bob.
  - On 0.46 it answers `entries: []`.
  - On the head it answers `["admin-<id>"]`.
  - Only this call shows the name. The app tree `GET /api/workspace/~primary~main/files` does not show `admin-<id>` (PASS), and `list_files`/`file_stat` on the folder itself refuse bob.
- **Marketplace (admin):** PASS. Before `my_plugin` it equals 0.46: 9 SKILL.md, i.e. forecast, my-notes and release-notes under `skills/`, `plugins/hexis-all/` and their plugins. After `my_plugin` it still has my-notes and the shared skills, both through the zipball route and `git clone /git/marketplace.git`.
- **Marketplace (bob):** PASS. 0 SKILL.md before and after the move, the same as on 0.46, and nothing mentions `my-notes` or `my_personal_tool`.
- **Bob's catalogues:** PASS. `list_skills` and `list_tool_setup` show nothing of admin's, and `GET /api/tools/my_personal_tool/manual` gives 404.
- **App endpoints:** PASS for admin and bob, all 200: `/api/config`, `/api/spaces`, `/api/auth/me`, the bootstrap `/api/workspace` and `?branch=~primary~main`, then `files`, `kb-files`, `workflow/branches` and `file` on `~primary~main`. `?branch=main` answers 404 `branch-not-found`, now with a longer message about placing the branch (recorded as NOTE).

## Everything else on the head
| Check | Result |
|---|---|
| Spaces | PASS |
| Page bodies | PASS: only the id block was added |
| PNG | PASS |
| Skills | PASS |
| Tools (incl. the personal tool after the move, and a `.tool` written after the upgrade) | PASS |
| Access rule | PASS |
| Draft keeps its edits and merges | PASS |
| Open change request | PASS: still open, then merged |
| Merged change request | PASS: still merged |
| Links | PASS |
| History | PASS |
| Personal spaces | PASS |
| 2nd start | PASS: no new commit |
| New page, move with links, draft, change request | PASS |
| Start commits | NOTE: 14 by Bevel Workflow (this seed has one more page commit than round 1) |
| Warn lines | NOTE: only the `gitMode` line, at both starts |

---

# Round 4: 0ca8a15e4 (listing fix)

`origin/feat/spaces-and-nodes` merged (fast-forward to 0ca8a15e4). Run as `NEW_DIR=<this checkout> test-reports/upgrade-from-0.46/run-all.sh`; it ended with **1 FAIL**. Full table: `upgrade-from-0.46/results-0ca8a15e4.md`.

**New seed content.** `KnowledgeBase/Restricted/access.md` denies bob read. The folder holds `Hidden.md`, and `Inner/ForBob.md`, whose own frontmatter grants `read: Bob Tester <bob@example.test>`.

**New checks.** Run as bob, before `my_plugin` moves the personal folder:
- the Restricted listings;
- `grep` with pattern `todo`, with `Finish the upgrade proof`, and with `.` in `KnowledgeBase/personal` and in admin's folder;
- a recursive `list_files` walk from `KnowledgeBase`;
- `kb-files`.

| Result | Check | Answer |
|---|---|---|
| PASS | bob: `list_files {branch:"main",path:"KnowledgeBase/personal"}` | `[]`, as on 0.46 (round 3: `["admin-<id>"]`) |
| PASS | admin: same call | `["admin-<id>"]` (their own folder) |
| PASS | bob: `list_files KnowledgeBase` lists `Restricted` (denied folder holding a file he may read) | `Engineering, How to get started.md, Images, Restricted, Sales, access.md, personal`; `Secret` is no longer listed (0.46 listed it) |
| **FAIL** | bob: `list_files {branch:"main",path:"KnowledgeBase/Restricted"}` | `The "list_files" tool failed: You don't have permission to read "knowledge-base/KnowledgeBase/Restricted".` (0.46 answered the same) |
| PASS | bob: `read_file KnowledgeBase/Restricted/Inner/ForBob.md` | reads it |
| PASS | bob: `read_file KnowledgeBase/Restricted/Hidden.md` | refused |
| PASS | bob: `grep` (`todo`, `Finish the upgrade proof`, `.` in `KnowledgeBase/personal`) | `{"matches":[]}` |
| PASS | bob: `grep "." in KnowledgeBase/personal/admin-<id>` | refused ("You don't have permission to read …"); names nothing |
| PASS | bob: recursive `list_files` walk of `KnowledgeBase` | 12 entries, only `KnowledgeBase/personal` under personal, nothing below it |
| PASS | bob: `GET /api/workspace/~primary~main/kb-files` | nothing under the personal folder |
| NOTE | bob: grep in admin's folder vs a folder that does not exist | Admin's folder answers "You don't have permission to read …". A made-up `admin-00000000-…` answers "Nothing to search: there is no file or directory at …". So grep confirms a guessed path exists. That needs the full id; the listing no longer gives it |
| NOTE | bob: walk reaches ForBob.md | No: the walk stops at `Restricted`, the same cause as the FAIL |

**The FAIL.** The listing now names `Restricted` to bob because a file below it is his, but listing `Restricted` itself refuses him. So he can open `ForBob.md` only by its exact path, and an agent that browses hits a dead end. 0.46 refused the same call. Every other check is unchanged from round 3: PASS, including no query overlap and no new commit at the second start.

**Script fixes in this round.** The id-line comparison now applies to `.md` files only. A grep that is refused, not answered, is no longer counted as naming the path it was asked about.
