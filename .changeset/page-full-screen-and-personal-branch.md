---
'@bevel-software/platform-core-backend': patch
'@bevel-software/platform-core-frontend': patch
---

Two fixes for HTML pages in Skills and Tools.

- **Full screen:** a page opened from Skills and Tools now fills the window in full screen. It kept its 480 px frame there, so the rest of the page was cut off.
- **A page in a personal space reading a file of a git space:** a call that names the personal space's own branch and a path in a git space now reads the file on the git space's default branch. It was refused with "That branch belongs to another space", so a page in a personal space could not show an image kept in a shared space.
