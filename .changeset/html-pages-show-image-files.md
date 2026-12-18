---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-core-frontend": minor
---

An HTML page shows an image file by a download link. A page asks `request_file_download` for the file and sets the link it gets as an `<img>`'s `src`; the browser then loads the image itself, at any size, wherever the file is kept (git, the database or an object storage). The page's frame may load images from that one address of the server and from nowhere else, and it still fetches nothing. A link is made for the person viewing the page, for a file they may read and download, works once and lasts 15 minutes. The agent guide's HTML views section shows how, with a script that asks for each image as it comes near the screen. A path written in an `<img src>` is removed, as before.
