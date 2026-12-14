# Test report: plugins and tools on the nodes

Branch `test/plugins-on-nodes`, from `origin/feat/spaces-and-nodes` (`a24436c34`); merged with the feature branch up to `48c543cfb`.
Tested code head: `d53890981` (this report is the commit on top of it).
Feature commits: `7ee4d0d26`, `2420d188d`, `a24436c34`; plus the lead's `b89bd4f1f` (account erasure and the change queue).

## Suites run (at most 2 workers, Postgres 16 on port 55432)

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| modules/plugins/__tests__/plugin-links.service.test.ts | 26 | 0 | 0 |
| modules/plugins/__tests__/plugin-rename.service.test.ts | 18 | 0 | 0 |
| modules/plugins/__tests__/personal-folders.test.ts | 30 | 0 | 0 |
| modules/plugins/__tests__/plugin-creation-display-name.test.ts | 11 | 0 | 0 |
| modules/plugins/__tests__/second-repository-space.test.ts | 5 | 0 | 0 |
| modules/plugins/__tests__/bundle-dialect.e2e.test.ts | 3 | 0 | 0 |
| modules/tool-manuals/__tests__/mcp-server-edit.service.test.ts | 13 | 0 | 0 |
| modules/tool-manuals/__tests__/tool-delete.service.test.ts | 20 | 0 | 0 |
| modules/auth/__tests__/account-erasure.draft-saves.pg.test.ts | 5 | 0 | 0 |
| core/__tests__/plugins-on-nodes.pg.test.ts (new) | 11 | 0 | 0 |
| core/__tests__/spaces-whole-server.pg.test.ts | 16 | 0 | 0 |
| core/__tests__/personal-folder-move.pg.test.ts | 10 | 1 | 0 |
| Total | 168 | 1 | 0 |

The pinned test is counted as passed by vitest (`it.fails`).

## What was done

1. Broken suites moved to the new model. The seven suites that built the five services with a commit driver now compile and pass. They use one shared stand-in, `src/__tests__/recorded-changes.ts` (`withRecordedChanges`). It records each change a feature makes on a space's default branch (author, message, items), as `SpaceFiles` takes it: a write of the same text is no change, and a `changeTogether` with no items is no entry. Tests of a refused commit became tests of a refused change; nothing is ever parked. The rename's `PushNeedsAgentResolutionError` test is removed, because that branch is gone.
2. The cases the lead did not run live, in the new `core/__tests__/plugins-on-nodes.pg.test.ts`. Each checks the answer, what is listed at once, the queue entry (author, message, items) and, after the runner, the commit on the git host and a clean working tree:
   - a plugin in the first repository's `Skills` space, five times: listed at once every time; `Add Quick n/plugin.json` as the admin;
   - link: `Update GTM/plugin.json`, one change, one commit as the person. Unlink: the same. Repair: writes rules only, so no entry and no commit;
   - MCP server edit: `Update Plugins/GTM/mcp.json`, with both files in one change and one commit;
   - server removal: `Remove vendor from Plugins/GTM/mcp.json`, both files, one commit, the sibling server kept;
   - `.tool` removal: `Delete GTM/tools/weather.tool`, one commit, nothing parked. The folder it empties keeps a `.gitkeep`, written in the same change;
   - personal plugin (`POST /plugins/personal`) and personal folder (`POST /knowledge/personal`): one change each, as the person; asking again changes nothing;
   - id repair: `Give Twin Two.md an id of its own`, as `Bevel Workflow`, one entry with one file, one commit;
   - first-run note after the Sales pack, on a fresh deployment: the pack answers with its two spaces; `start_session` gives the note at once; the runner commits the pages into clean trees in both repositories; a page of the person's ends the note at once.
3. Account erasure (`b89bd4f1f`), in `account-erasure.draft-saves.pg.test.ts`:
   - a waiting entry, an applied entry and a bot entry with the person as `madeBy` all name the placeholder afterwards, and another person's entries are left alone. The real `ChangeRunner` then commits into a temporary git repository: the waiting entry's commit is authored `Deleted user <placeholder>`, and no commit names the person;
   - an entry queued while the erasure ran (own, and as `madeBy` behind a bot) names the placeholder.
   - Both cases fail against the service before `b89bd4f1f`.
4. Existing whole-server tests updated to the model:
   - `spaces-whole-server`, two host-commit tests. Each space's `access.md` files are now a change of their own, so a host commit made while another one lands was refused (`! [rejected] HEAD -> main (fetch first)`). The tests now wait for the queue to settle first. The host page now carries its id: the id repair now writes through the nodes, so a page without an id did not read back as written.
   - `personal-folder-move`: the refused-commit case is restated on the nodes and pinned (below).

## Pins

- `core/__tests__/personal-folder-move.pg.test.ts` > "a refused removal commit is committed once commits are allowed again: the space is made, the old folder goes, the tree is clean".
  - While a pre-commit hook refuses commits, the old folder's removal (`Delete personal/jo-<id>` as Jo) fails at once 3 times. The log says: `change 14 of workspace=~primary~main could not be committed after 3 attempts; later changes wait behind it`.
  - After the hook is removed, nothing more from that workspace reaches git. A later `write_file` of `KnowledgeBase/After.md` never lands: the test reports `the later change on the git host did not happen within 90000 ms`.
  - The nodes have the folder removed, git still has it, and the checkout keeps the removal staged and uncommitted (`D  Plugins/personal/jo-…/access.md`, …).
  - Where in production: `modules/change-queue/change-runner.ts`, `drainNow`. It retries `ATTEMPTS` (3) times back to back, then leaves the entry `failed`. `change-queue.store.ts`, `claimNext`, takes only `waiting` entries, and none behind an older `failed` one; nothing requeues a `failed` entry.
  - Not specific to plugins: any refused commit stops a workspace's git for good.

## Faults found

1. The pin above. Nodes and git end up different and the working tree is left dirty after a refused commit, with every later change of that workspace waiting behind it.
2. Minor: commit messages name a path in two ways.
   - The space's path: `Add Quick 1/plugin.json`, `Update GTM/plugin.json`, `Delete GTM/tools/weather.tool`, `Delete personal/jo-…`, `Give Twin Two.md an id of its own`.
   - The repository's path: `Update Plugins/GTM/mcp.json`, `Remove vendor from Plugins/GTM/mcp.json`.
   - The brief gives both as `<folder>`.

No feature here left the working copy dirty, committed as the wrong author, or made two commits where one is promised.

## The plugin listed late in a first-repository space (lead's report)

Not reproduced at `48c543cfb`: 14 of 14 creates in `tools-over-nodes.pg.test.ts` (7 runs × 2 spaces, no `PLUGINS not listed at once`) and 5 of 5 in the new suite were listed at once. Where the first repository's plugin catalogue reads from:
- `PluginIndexService.build` → `discoverInSpaces` → `openTree` (`modules/spaces/released-places.ts`) → `workspace.defaultBranchFiles(wsId, repoDir)`. That is a `DefaultBranchTree` over the space's nodes whenever `spacesOf(wsId)` has spaces, so the read is not the working copy.
- The cache is dropped in `SpaceFiles.onChanged` for a space with `app === 'skills'` and `repositoryKey !== null`. First-repository spaces carry `repositoryKey: 'primary'` (asserted in `spaces-whole-server.pg.test.ts`), so the drop happens.
- No fix was made.

## Production fixes for the lead to review

None.

## Not run

- The access mirror's other path: a file in a folder no space shows, written to the working copy and committed with `commitAccessFiles`. No case was written for it.
- The `.tool` removal and the MCP edit in a space kept by Hexis were not run; only the first repository's `Plugins` space was.
