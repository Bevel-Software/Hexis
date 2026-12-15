# Upgrade proof: 0.46 -> feat/spaces-and-nodes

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
