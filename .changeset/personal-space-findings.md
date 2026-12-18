---
'@bevel-software/platform-core-backend': patch
'@bevel-software/platform-core-frontend': patch
'@bevel-software/platform-shared': patch
---

Fixes found while testing personal spaces on a deployment.

- A share stays with its file or folder. After a shared file or folder was renamed, moved or deleted, the person it was shared with lost it at its new path, and a new file written at the old path was shared with them although nobody had shared it. The access rules are now read again as soon as a file or folder is removed, moved or brought back, in every space.
- A personal space says that it has no drafts and no change requests however one is asked for: from the app, and from an agent that names the space's branch instead of the space. The app got "Invalid branch name" with the platform's own reference of the branch in it.
- A personal space that was deleted answers "not found" on every file and access route. Four of them answered with a server error.
- A space's name can be at most 255 bytes, as any other part of a path. A longer one was accepted. A person whose own name is too long for that gets a personal space with their name cut short.
- "Owned by me" in Skills and Tools counts the skills and tools of a personal space, and of any space whose name is not its folder. Ownership and write access were asked of the first repository only, so those items were listed but never the person's own.

`MAX_NAME_BYTES` is now exported from `@bevel-software/platform-shared`.
