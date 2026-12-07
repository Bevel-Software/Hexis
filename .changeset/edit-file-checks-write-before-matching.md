---
'@bevel-software/platform-core-backend': patch
---

`edit_file` looks for `old_string` only with the path's lock held, so a caller the lock refuses gets one answer whatever `old_string` is (hx-edit-file-checks-write-before-matching).

The tool used to compare `old_string` with the file once before taking the path's lock and once again under it. Taking the lock is where the write is judged. A caller who may read the file and not change it therefore got the write refusal when the string was in the file and `old_string not found in the file.` when it was not, and a caller who found the path locked by someone else was told whether the text was there before being told about the lock.

The comparison now happens only with the lock held. A caller the lock refuses gets the same `write-denied` answer whatever `old_string` is. A caller who may change the file gets the same answers as before, `not found` and `appears N times` included, with one difference: those answers now also wait for the lock, so while someone else holds it the caller is told the file is locked rather than whether the text is there.

A caller who may not read the file is refused before any read, with `read_file`'s refusal: that check landed separately and is unchanged here.

No tool, argument or answer shape changes, so the agent guide is not edited.
