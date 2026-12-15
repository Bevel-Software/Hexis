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
