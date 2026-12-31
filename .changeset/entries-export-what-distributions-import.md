---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-core-frontend': minor
---

A distribution reaches six more names without importing a file inside a module. Backend: `modules/access/index.js` exports the type `HolderList`, `modules/kb-fs/index.js` exports the type `FilesChange`, and the package itself exports `createAccessServices(deps)`, which builds the real access service and its write side (`{ accessControl, accessMutation }`) over the stores it is given. The composition root builds a deployment's with the same call, so a database test of a distribution tests against what a deployment runs. Frontend: the package itself exports the components `SpacesProvider`, `FileRoute` and `KbMarkdownView`. Every import path that worked before still works.
