---
'@bevel-software/platform-core-backend': patch
'@bevel-software/platform-core-frontend': patch
---

Opening a change request shows its changes sooner on a large knowledge base. To read one page of a draft, the web app first received the draft's whole file tree, which it did not use. It now opens the draft without it (`GET /api/workspace?branch=…&tree=0`). Proposing a change, saving or creating a skill, and removing a library item skip the tree too.
