---
'@bevel-software/platform-core-backend': patch
---

A tool manual in a shared plugin now keeps its secret-variable namespace against a manual in a personal plugin. When the two declare one namespace, the shared manual is served to everyone who may read it, whatever the file kinds, the folder order or which was added first. The personal manual is refused at its own path, with the reason that its namespace is already used. That holds while the shared manual is itself refused, as long as its file still says which manual it is. A clash between two shared manuals, or between personal manuals, is settled as before. The agent guide's tool-manuals section states the new order.
