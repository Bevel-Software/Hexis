---
'@bevel-software/platform-shared': minor
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-core-frontend': minor
---

Every person gets a private knowledge folder, and personal folders share one layout: `<root>/personal/<email part>-<id>/`.

- `my_knowledge_folder` (`POST /api/knowledge/personal`) returns the caller's folder under the knowledge root and makes it on first use, with the private `access.md` a personal plugin has: its owner is the only reader, not even an admin, also when the repository root grants `read: everyone`. The folder is found by the owner's id, so a changed email keeps the folder made under the old one. The start-up step that keeps personal plugins closed keeps these closed too.
- The knowledge tree shows each signed-in person one "Personal" entry, marked private, above Knowledge, whether or not the folder exists; the first page, folder, upload or move into it makes the folder first. Only on the default branch, where the server makes the folder and its private rules: on another branch the tree refuses those writes, since a draft forked before the folder existed has no rules there.
- Personal plugins move once, at the first start, from `<plugins root>/personal-<id>/` to `<plugins root>/personal/<email part>-<id>/` (`<plugins root>/personal/<id>/` when the owner's account is gone), on every branch. The identifier and display name do not change. A plugin that cannot move stays where it is, keeps working, and the start's log says why. `my_plugin` makes a new personal plugin at the new path.
- `list_files` on a folder the caller may not read names only the way to what they may read below it, as the knowledge tree does, and answers a folder with nothing of theirs beneath it as it answers a path that is not there. So nothing inside another person's personal folder is named, at any depth.
- `personal` directly under the plugins root is reserved: no plugin may be created, renamed or moved to it, and nothing may be put directly in it.
- The agent guide and the `my_plugin` / `my_knowledge_folder` descriptions: what a person calls private goes in their personal knowledge folder without a question; anything else the agent places itself, asking only about the business (who should see it, which team, customer or project) and never for a folder, a path or a branch unless the person spoke in those terms.

For a distribution: `personalFolderLeaf`, `personalFolderPath`, `personalLeafHoldsId`, `isReservedPersonalPluginName` and `PERSONAL_DIR` in `platform-shared` are the one naming rule for a deployment's own personal folders. `isPersonalPluginFolder('personal')` is now true, and `isPersonalPluginDir` answers for `<plugins root>/personal/<leaf>` as well as the legacy `personal-<id>`.
