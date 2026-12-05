---
'@bevel-software/platform-core-backend': patch
---

A git index lock left by a dead process no longer blocks writes to a branch. When the server was stopped while git was writing a checkout's index, git's `index.lock` stayed behind and every later batch write, and every queued commit, to that branch failed until someone deleted the file on the server. Now whoever is granted the checkout's lock removes such a file before its work, and logs one line naming the checkout. The startup phase's own index writes take that lock too, and reads no longer take the index lock at all. When git still finds an index lock, the caller is told the change could not be made and may be tried again, without the server path or git's advice to remove the file.
