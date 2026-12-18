---
"@bevel-software/platform-core-backend": minor
---

Optional file storage in a bucket of any service that speaks S3 (AWS, MinIO, Cloudflare R2, Hetzner, Backblaze). Set `S3_BUCKET`, and where needed `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`.

With it, a file that is not text is kept in the bucket and not in git or the database: from 1 MiB on in a space kept in a git repository (`S3_MIN_FILE_BYTES`), and every one, up to the 50 MB a file may be, in a space kept in the database, such as a personal space, which took text only before. In the file's place git holds one line, its address; a space kept in the database keeps that address on the file's record. Everybody who reads the file through Hexis gets the file, under the access rules of its path: the app, an agent, a download, a page that shows it as an image.

When the bucket keeps versions, each save of a file on the default branch is a version of the same object, and the file's history opens its earlier versions. In a bucket without versioning a space kept in the database keeps the current file only; a space kept in a git repository keeps each saved file as an object of its own, as git's history names it.

One file is at most 50 MB, as before. Do not turn the file storage off again once files are in it: their addresses stay in git and in the database, and Hexis can no longer follow them.

A deployment without `S3_BUCKET` works as before. See "File storage" in `docs/configuration.md`.
