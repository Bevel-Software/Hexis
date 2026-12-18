---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-core-frontend": minor
"@bevel-software/platform-shared": minor
"@bevel-software/hexis-mcp": minor
---

Spaces and nodes. Content lives in spaces, each in the Knowledge app or in Skills & Tools. A space is kept in a repository of its own, in a folder of a shared repository, or in the database alone. Every file is a node with an id, and access rules live in the database, mirrored to `access.md`.

- A path names its space first: `<kb folder>/<Space>/…`. A link to a file in another space is written the same way.
- A default branch is read from the database. A change lands there at once and is committed to git by one ordered queue per repository. A save or a pull that cannot be merged with the git host becomes a change request of its author.
- A draft is a branch with no working copy on disk.
- A new space is closed to everyone but the person who makes it, and Admin.
- Each person may have a personal space per app, kept in the database. It works like any other space and is listed with them, has no drafts and no change requests, and holds text files only unless the deployment has an object storage. It is closed to everyone but its owner, Admin included, until the owner shares it. It replaces the personal plugin and the personal knowledge folder; an old one moves into it on first use.
- A new deployment starts with no repository and no space. A deployment from before spaces keeps its repository and gets a space for each of its top folders, once.

Upgrading: see `UPGRADING.md`. The address, token and default branch of the repository a deployment was set up with are copied once from the environment into its row and ignored after that. Only a repository's default branch is protected.

Breaking for a distribution: the `recoveryAgent`, `systemNotice` and `kbExtraRootDirs` ports, `KB_TEMPLATE_DIR`, the protected-branches setting and `KbContext.defaultBranch` are removed, as are `POST /api/plugins/personal` and `POST /api/knowledge/personal`. Staged files belong to a person, so their calls take no workspace. A branch reference names its repository (`~key~branch`).
