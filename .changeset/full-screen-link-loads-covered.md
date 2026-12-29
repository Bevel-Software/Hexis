---
'@bevel-software/platform-core-frontend': patch
---

A link that opens a file filling the window (`?fullscreen=1`) now fills the window while the file loads too. It used to show the app first: the toolbar, the file tree and the pane naming the file and its branch, for as long as the read took. A person sent the link to read one page now sees "Loading…" and then the page. A link by id from before spaces waits the same way. What goes wrong (no access, no such file) is still said in the app.
