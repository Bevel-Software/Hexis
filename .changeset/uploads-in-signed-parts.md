---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-core-frontend': minor
---

Files of any size move in and out through signed links, the same way for every client. `request_file_upload` now takes `branch`, `path`, `mode` and the file's `size`, checks the write before it gives any address, and answers a small `{ token, place, partBytes, parts, uploadUrl, expiresAt, expiresInSeconds }`. The client reads the parts' addresses from `uploadUrl` a page at a time and sends each 16 MB part with `PUT`: to the bucket itself for a file kept there (an S3 multipart upload), or to Hexis for a file kept in the space. `apply_file_upload` takes the token only, finishes the upload, checks that the file's first bytes are of the kind its extension names, and lands it in one change; its answer names the `path` instead of a `destination`. A token lasts 12 hours. The app's upload button, a drop on a folder and an HTML page's `uploadFile` use one upload client; the app's `POST /api/workspace/:id/upload` route is removed. A space's row in the sidebar now carries the Add files and Add folder buttons, which only the tree's root had.

With a file storage, every file that is not text goes to the bucket whatever its size, and a text file from `S3_MIN_FILE_MB` on, whose default is now 10 MB. "Largest file" (`S3_MAX_FILE_MB`) goes up to 20,480 MB. `file_stat` answers the size of a file larger than the 2,048 MB Hexis reads at once without reading it, as `binary`. Hexis no longer computes a SHA-256 of a file it keeps in the bucket, so `request_file_download` names no `sha256` for such a file. Saving the object storage settings sets the bucket's CORS rule for the app's address and a rule that removes unfinished uploads after one day; the keys need to read and set both.

Migration `0030_nodes_size_bigint` widens `nodes.size_bytes` from `integer` to `bigint`, so a file above 2,147,483,647 bytes can be named; it rewrites the `nodes` table once at boot.
