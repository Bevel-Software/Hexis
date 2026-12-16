---
"@bevel-software/platform-core-backend": minor
---

A knowledge base whose pipeline refuses version ranges in `package.json` can now ask the server to set exact versions on write. With `PIN_PACKAGE_JSON_DEPENDENCIES=true`, each range in `dependencies`, `devDependencies` and `optionalDependencies` of a written `package.json` gets the version that the sibling `package-lock.json` installs: the one in the same upload, else the one on the branch. A range that no lockfile resolves refuses the write with 422 `package-json-unpinned`, and nothing lands. `peerDependencies` and files below `node_modules/` or `dist/` stay as written. Off by default.
