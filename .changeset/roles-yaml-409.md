---
"@bevel-software/platform-core-backend": patch
---

A branch without `roles.yaml` answers 409 instead of 500. A branch other than the configured default one that has no `roles.yaml` is not a Hexis knowledge base (a repository's own `main` beside the knowledge-base branch, say), so the access model loader now throws `BranchNotKnowledgeBaseError`: status 409, kind `branch-not-knowledge-base`, with the branch and the default branch, and a message that names the default branch to use. On the default branch a missing `roles.yaml` stays a 500 config error. The new error extends `AccessConfigError`, so every check for "no rules on this tree" holds.
