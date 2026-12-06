---
'@bevel-software/platform-core-frontend': patch
---

Deleting the file you are viewing, or a folder that holds it, from the file tree now lands on the tab that is left, or on Knowledge home when none is left, instead of staying on "Opening <file>…". In Skills & Tools it lands on Skills & Tools.

When a file open on your page is deleted elsewhere (by another person, an agent, another browser tab, or a pull from the repository host), the page now says "This file was deleted", with who deleted it when that is known, instead of showing the file as it was. Unsaved edits stay on screen with Copy edits until you close it, and a save of the deleted file is refused instead of writing it back. Skill and tool pages show the same notice. A pull that changes more than 200 files at once sends no per-file updates, so a file it deletes is noticed only when the page next reads it, for example on a reload.
