---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-core-frontend': minor
---

A personal space no longer has its owner's name in its name. It is stored and addressed as `Personal Knowledge <code>` or `Personal Skills and Tools <code>`, so no path, address, lock, log line or record of an access change holds a person's name unencrypted.

The app still shows the space as "<Name>'s Knowledge" and "<Name>'s Skills and Tools". That label is made from the owner's account, whose name is encrypted, each time the space is answered, and is stored nowhere. A space answers it as `label`, next to `name`; the frontend exports `spaceLabel` to read it. Paths, addresses in the browser and the answers of `my_knowledge_folder` and `my_plugin` use the stored name.

An owner who renames their personal space sees the name they typed.

Personal spaces made on a build of this release before this change are renamed at the upgrade, and their former names are forgotten: an address or path that used the old name no longer opens. A personal space whose owner gave it a name of their own keeps that name.
