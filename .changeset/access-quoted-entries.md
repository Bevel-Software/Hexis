---
"@bevel-software/platform-core-backend": patch
---

An entry in quotes in an `access.md` list or in a node's own frontmatter names the unquoted principal. A hand-edited list entry such as `- "Team A"` kept its quotes, so the grant named `"team a"`, a principal that does not exist, and nobody gained access. A pair of matching outer quotes is now removed before the entry is read, as full YAML does for a node's frontmatter; a lone quote is not YAML quoting and stays part of the name.
