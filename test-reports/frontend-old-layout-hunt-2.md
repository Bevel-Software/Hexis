# Frontend old-layout hunt 2 — `packages/core-frontend`

Branch `test/frontend-old-layout-hunt-2`, cut from `feat/spaces-and-nodes` @ `42093f2e9`.
Fixture: a NEW deployment — two spaces of their own repositories (one Knowledge, one Skills & Tools), no `primary`.

Status: IN PROGRESS — triage done, tests being written.

| Feature | Works in a space of its own repository | Test file |
|---|---|---|
| _pending_ | | |

## Faults

_none pinned yet_

## Suspects under test

- `modules/workspace/utils/fileTree.ts:169` `walkKnowledge` — a repo with any top folder named like a reserved root (`Skills`, `Plugins`, `Data`…) drops its loose top files and that folder from `knowledgeFiles` (search palette pages).
- `modules/workspace/utils/display-file-name.ts:66` — "Plugin settings" only under a top `Plugins/`.
- `modules/library/routes/library-paths.ts:266`, `modules/library/utils/plugin-summary.ts:22` — `pluginOfPath` needs a top `Plugins/`.
- `modules/review/components/ReviewPanel.tsx:46` — `isPluginItemPath` needs a top `Plugins/`.
- `modules/library/state/library-data.tsx:25`, `modules/toolbar/search/sources.ts:51,116` — `Skills/` / `KnowledgeBase/` path tests.
- `modules/workspace/utils/treeConfirm.ts:98`, `modules/workspace/components/FileViewer.tsx:85`, `modules/onboarding/components/GetStartedColumn.tsx:80,220`.

## Cleared

- `isPlatformFile` (shared) ignores the layout — names only.
- `core/registry.ts:420` `rootClaims` — app root claims, not file placement.
