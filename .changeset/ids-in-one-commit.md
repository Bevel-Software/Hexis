---
"@bevel-software/platform-core-backend": patch
---

The ids Hexis writes into Markdown files that have none are written in one commit per space, at most 200 files each. Before, every file was a commit and a push of its own, so after the first start of a large knowledge base, making a draft could wait for minutes or fail.
