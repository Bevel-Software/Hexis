---
'@bevel-software/platform-core-frontend': patch
---

A workspace URL that names a skill folder opens the folder's SKILL.md instead of the file-not-found page. A folder has no bytes to read, so a link to it used to say the file does not exist. When the folder has no SKILL.md either, the page says File not found as before.
