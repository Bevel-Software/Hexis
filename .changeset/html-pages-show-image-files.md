---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-core-frontend": minor
---

An HTML page shows image files of the knowledge base. `<img src="charts/q3.png">`, relative to the page's file, or a path from the knowledge-base folder (`<img src="/<knowledge-base folder>/<Space>/…/q3.png">`), now shows that file, where before only an image written into the page as a `data:` URL was shown. The app reads the file for the person viewing the page, so it does not matter whether the file is kept in git, in the database or in an object storage, and an image the viewer may not read is left out. One image may be up to 10 MB; a larger one is left out. As with a file a page reads through `window.bevel.tools`, the page's scripts can see an image the viewer may read.
