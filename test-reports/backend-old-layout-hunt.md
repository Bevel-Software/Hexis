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
| Download right after an upload | **no** (fault R2-1) | same, `it.fails` |
| Embed propose right after a write | yes (not reproduced at `20d25d206`, 7 runs) | same |

## Open faults

R2-1. **A file just uploaded is "not found" for download.** `apply_file_upload { branch: main, destination: knowledge-base/Docs }` answers 200 `created`; at once `request_file_download` of it answers `{ files: [], refused: [{ reason: "not found" }] }` while other saves of the space are queued (3 of 3 runs; passes when the queue is idle). The download reads git, not the queued write. Pinned `it.fails` in `reserved-roots-by-repository.pg.test.ts`. Suggested fix: resolve download paths through the same read the tools use for a queued write (the node / working-copy read that `read_file` uses), not the committed tree.

## Fixed

- Round 1, faults 1 and 2 (reserved top folders in a space with its own repository): fixed by the lead in `58a748b9b`; the two pins are ordinary tests.

## Notes

- Embed propose 409 "Conflicts merging main into suggestions/…" right after a write: seen once at `8e7dc4f5d`, not reproduced at `20d25d206` (7 runs, a busy queue included). Kept as a passing guard.
- On an old deployment the tools refuse the old top folders as spaces on `main` (400 `is_space`) and as platform folders on a draft (400): both refusals, two wordings.
- `md-links-rooted.test.ts` "an image root link in the space form is followed too" failed at `8e7dc4f5d` before any change of mine.
- Flaky once in 4 runs: `open_change_request` answered `git fetch failed … cannot lock ref refs/remotes/origin/main`.

## Round 3 hunt (layout names one level down)

In progress.
