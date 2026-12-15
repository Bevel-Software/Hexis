# Backend old-layout hunt (Spaces and Nodes)

Branch `test/backend-old-layout-hunt`, cut from `feat/spaces-and-nodes` @ `8e7dc4f5d`.
New deployment = `startPersonalPlatform({ existing: false })`; spaces made by `POST /spaces` (each kept in its own repository).

| Feature | Works on a new deployment | Test file |
|---|---|---|
| (in progress) | | |

## Faults

(none yet; hunt in progress)

## Suspects from the grep (production code)

43 files reference `PRIMARY_REPOSITORY_KEY` / `kb.layout` / `*Dir` / `defaultWorkspaceId(` / `landingBranch` / `defaultBranchName`. Being proved one by one through the server.
