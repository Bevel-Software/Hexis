---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-core-frontend": minor
---

An HTML page shows an image file by a download link, and a file kept in the object storage is downloaded from the storage itself.

- **Downloads from the object storage.** `request_file_download` answers a file kept in the object storage with a link the storage itself signed, so the file is not downloaded through the server and no copy of it is made there (the server reads only its first bytes, to say what kind of file it is). Such a link lasts 15 minutes like the others, but is not one-time, and a file asked for by its own path this way does not count toward the 500 MB of one request. Any other file, and a folder's zip, get the server's own one-time link as before; a folder's zip still packs the files kept in the object storage, and they count there. The bucket's address must be reachable by the people and agents who download: a bucket only the server can reach no longer serves these downloads.
- **Images in an HTML page.** A page asks `request_file_download` for the file and sets the link it gets as an `<img>`'s `src`; the browser then loads the image itself, wherever the file is kept (git, the database or the object storage). The page's frame may load images from where those links lead (the server's download address and the deployment's folder of the bucket) and from nowhere else, and it still fetches nothing. A link is made for the person viewing the page, for a file they may read and download. The agent guide's HTML views section shows how, with a script that asks for each image as it comes near the screen. A path written in an `<img src>` is removed, as before.
- New dependency: `@aws-sdk/s3-request-presigner`.
