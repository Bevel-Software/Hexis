---
'@bevel-software/platform-core-backend': patch
'@bevel-software/platform-core-frontend': patch
---

An empty file can be uploaded again: `request_file_upload` takes `size: 0`, and an empty file stays in the space whatever its name, also with a file storage.

Linking a skill to a plugin, or repairing that link, writes no grant beside a denial of the plugin at the skill's root. Before, the grant was written beside the denial and won over it, so the link undid what the root's editors had decided. Such a link stays reported as denied.

An upload in the app that the server itself refuses (a sign-in that ended, an error of the server's own) keeps that answer's status and is no longer reported as a refusal of the file. An archive with no entries that an HTML page uploads is answered as a refusal ("Nothing was written."), not as done.
