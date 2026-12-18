---
"@bevel-software/platform-core-backend": minor
---

The text of pages and files held in the database is encrypted there, with the key derived from `SECRETS_ENC_KEY`: the content of nodes (the members of roles and groups among them), its earlier versions, and changes waiting to be committed. Erasing an account also takes the person out of the earlier versions of roles and groups. The git repositories on the backups volume are not encrypted by this.

For a distribution: SQL can no longer look inside `nodes.content`, `nodes.extracted_text`, `node_versions.content`, `change_queue_items.content`, `change_queue.message` or `repositories.username`; read them through the database handle. `nodes.meta` no longer holds a page's frontmatter.
