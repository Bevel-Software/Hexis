---
'@bevel-software/platform-core-backend': patch
---

An agent's write or delete of a file on a draft with no checkout now reaches every open page of that file at once, as a person's save does. A file an agent deletes there shows "This file was deleted" on the page that has it open, and a file an agent creates appears in the sidebar without a reload. Before, the page kept the deleted file's content while the sidebar dropped it.
