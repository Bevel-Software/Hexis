---
"@bevel-software/platform-core-backend": patch
---

A commit message now says what the change did. A single-file delete commits as `Delete <path>`, not `Update <path>`. `write_files` commits as `Update <n> files in <folder>` and `apply_file_upload` as `Upload <n> files to <folder>`, and all of the batch summaries come from one helper. `delete_file` also takes `paths` to delete several files in one commit; all of the paths go, or none of them. Its description says when to reach for each form, and `write_file` points at `write_files` for several files.
