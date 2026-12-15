# Backend old-layout hunt (Spaces and Nodes)

Branch `test/backend-old-layout-hunt`, merged with `feat/spaces-and-nodes` @ `20d25d206`. New deployment = `startPersonalPlatform({ existing: false })`; spaces made with `POST /spaces`, each at the root of its own repository. Old deployment = `startPersonalPlatform()`. Public surface only. Run: `TEST_DATABASE_URL=… npx vitest run <file> --maxWorkers=1`.

| Feature | Works on a new deployment | Test |
|---|---|---|
| Setup status, plugins + MCP edit/remove, .tool + secret, skill draft→CR→merge, pending tool, CRs + for-me, history/compare, grep/search, upload/download, embed, access (tools), marketplace, teams, starter pack | yes | `new-deployment-off-old-layout.pg.test.ts` |
| App tree hides a denied top folder named like an old root (round 1 fault 1) | yes since `58a748b9b` | same |
| App deletes a top folder `Plugins` in a space (round 1 fault 2) | yes since `58a748b9b` | same |
| On a draft of a space: `delete_folder` / `move_file` of top `Plugins` / `Skills` | yes | `reserved-roots-by-repository.pg.test.ts` |
| Old deployment: app refuses delete of `KnowledgeBase`/`Skills`/`Plugins` (409 platform folder) | yes | same |
| Old deployment: tools refuse them, on `main` (400 `is_space`) and on a draft (400 platform folder) | yes | same |
| Old deployment: tree still shows them to a person denied them | yes | same |
| New deployment: a folder `Plugins/personal` in a Knowledge space (tools and app); `personal` at the top of a space called `Plugins` | yes | `layout-names-in-spaces.pg.test.ts` |
| Space called `Plugins`: a skill proposed at its top is pending | yes with fix `76802ec82` (fault R3-1) | same |
| Space called `Plugins`: skills, tools, plugins in a folder `personal-…` listed to a second person | yes | same |
| Space called `Plugins`: `GET /teams` lists the skills, tools, plugins of a folder `personal-…` | **no** (fault R3-2) | same, `it.fails` |
| Agent guide / instructions on a new deployment name no old-layout folder | **no** (fault R3-3) | `layout-names-in-spaces.pg.test.ts`, `it.fails` |
| Download right after an upload | **no** (fault R2-1) | same, `it.fails` |
| Embed propose right after a write | yes (not reproduced at `20d25d206`, 7 runs) | same |

## Open faults

R2-1. **A file just uploaded is "not found" for download.** `apply_file_upload { branch: main, destination: knowledge-base/Docs }` answers 200 `created`; at once `request_file_download` of it answers `{ files: [], refused: [{ reason: "not found" }] }` while other saves of the space are queued (3 of 3 runs; passes when the queue is idle). The download reads git, not the queued write. Pinned `it.fails` in `reserved-roots-by-repository.pg.test.ts`. Suggested fix: resolve download paths through the same read the tools use for a queued write (the node / working-copy read that `read_file` uses), not the committed tree.

R3-2. **Teams leave out a `personal-…` folder of a space called `Plugins`.** On a new deployment, a Skills & Tools space named `Plugins` with a folder `personal-finance` (skill, tool) or `personal-team` (a plugin with its manifest), opened to Everyone: Rita gets them from `GET /skills`, `/tools`, `/plugins`, but `GET /teams` answers Everyone without them. The same in `Field Tools` is listed. File: `packages/core-backend/src/modules/plugins/teams.routes.ts:89-91` (`isPersonalPluginDir` / `personalPluginFolderOf` with `kb.layout` on catalogue paths, so any space named like `pluginsDir` counts as the old Plugins folder). The same rule sits in `skills.service.ts:779` and `tool-manuals.service.ts:383` (owner for name clashes) and the discovery sources (`native.source.ts:95`, `bundle.source.ts:159`, the `personal` flag). Suggested fix: decide "personal plugin" with `kb.reservedRootsOf(<branch of the space holding the path>)`. The teams route has only `places.judge`, so it needs the space or branch of a catalogue path passed in. Not a few lines, so no fix commit from me.

R3-3. **The agent is told about the old layout on a new deployment.** `get_agent_guide` gives the path example `knowledge-base/KnowledgeBase/Overview.md` (a space that does not exist) and titles the sections `Skills/<scope>/…/SKILL.md` / `Plugins/<Plugin>/skills/…` and `Plugins/<Plugin>/software.bevel.hexis/tools/*.tool`. `GET /agent/instructions` calls `KnowledgeBase/` a reserved platform folder. Files: `packages/core-backend/agent-guide/start-here.md:19,30`, `skills.md:1`, `tool-manuals.md:1`, `directory-structure.md:37,45`, `where-a-new-file-goes.md:21`, and `src/modules/agent-instructions/shared-file-rules.ts:195`, all filled from `kb.layout` whatever the deployment. Suggested fix: on a deployment with no repository from before spaces, give `<Space>/…` forms and name a space the deployment has for the example. Under `AGENTS.md` this is guide text (benchmark and snapshot), so no fix commit from me.

## Fixed

- R3-1: a skill proposed at the top of a space called `Plugins` (new deployment) was missing from `GET /skills/pending` (`pending-skills.service.ts:113`). Fix commit `76802ec82` (only the repository from before spaces has a Plugins folder with plugins first). A unit test keeps the old exclusion: `pending-skills.service.test.ts`, "takes no SKILL.md directly in a plugin folder…".

- Round 1, faults 1 and 2 (reserved top folders in a space with its own repository): fixed by the lead in `58a748b9b`; the two pins are ordinary tests.

## Notes

- **Unit tests red at `20d25d206` (from `58a748b9b`, not this branch):** `workspace.routes.delete.test.ts` "refuses a reserved top-level folder as delete_folder does…" and `workspace.routes.read-gate.test.ts` "keeps the structural root folders visible…", "legacy layout: root-level Knowledge/ is forced visible…". They use plain workspace ids (`feature-branch`, `target-company-state`), whose repository key is `''`, so `reservedRootsOf` gives no reserved roots. No production impact: through the server a plain id is refused (`DELETE /workspace/main/file?path=knowledge-base/Plugins` gives 404 `branch-not-found` and `Plugins` stays). Suggested fix: give those tests `~primary~…` ids. Status nit: `GET /workspace/main/files` answers 500 with the same "no branch named main" message where the delete answers 404.
- Embed propose 409 "Conflicts merging main into suggestions/…" right after a write: seen once at `8e7dc4f5d`, not reproduced at `20d25d206` (7 runs, a busy queue included). Kept as a passing guard.
- On an old deployment the tools refuse the old top folders as spaces on `main` (400 `is_space`) and as platform folders on a draft (400): both refusals, two wordings.
- `md-links-rooted.test.ts` "an image root link in the space form is followed too" failed at `8e7dc4f5d` before any change of mine.
- Flaky once in 4 runs: `open_change_request` answered `git fetch failed … cannot lock ref refs/remotes/origin/main`.

## Round 3 hunt (layout names one level down)

Cleared through the server: `assertRepoRootNameFree` / `assertRepoRootNameFreeArgs` (`Plugins/personal` is refused only as a catalogue path `<kb>/Plugins/personal`; in a space of its own repository it is made, by tools and app), `creator-access` (space-aware), `isPlatformFile` (by file name only, the layout is unused). Also cleared: `create-core-services.ts:1784` (only with a repository from before spaces), the diff service (reads through each space's place), the embed service (no layout names; load and propose pass in a space of its own repository).
