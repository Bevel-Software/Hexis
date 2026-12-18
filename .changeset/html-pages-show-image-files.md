---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-core-frontend": minor
---

An HTML page shows an image file by reading it. `window.bevel.tools.callTool('read_file', …)` on an image file (`.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`, up to 3.5 MB, as for an agent) now answers `{ text, images }`, where `images[0]` is the picture as a `data:` URL that an `<img>` of the page shows; before, a page got only a line of text naming the file. The file is read as the person viewing the page, wherever it is kept (git, the database or an object storage), each read is in the Audit log, and a page reads each image when it needs it, so a page with many images does not hold them all. The agent guide's HTML views section shows how. A path written in an `<img src>` is removed, as before: the page's frame loads no address.
