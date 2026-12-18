---
"@bevel-software/platform-core-backend": major
---

Hexis 1.0.0. Content is in spaces and every file is a node; the model from before spaces is gone, and a deployment is brought over at its first start. Read "Before you upgrade to spaces (1.0.0)" in `UPGRADING.md` first: back up the database and the backups volume, stop the old version, and answer the open requests to join a plugin, which the upgrade removes.

A plugin manifest written before 1.0 links skills by folder. Those links keep working; a link made from now on names the skill by its id.
