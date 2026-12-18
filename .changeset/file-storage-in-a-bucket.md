---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-core-frontend": minor
---

Optional object storage in a bucket of any service that speaks S3 (AWS, MinIO, Cloudflare R2, Hetzner, Backblaze). An admin sets it in the app under Deployment, Object storage: the bucket, the service address, the keys and the largest file. A save checks the bucket and applies without a restart. The same settings can be given as `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_MIN_FILE_MB` and `S3_MAX_FILE_MB`. A deployment keeps its files under a folder of the bucket named after its `TENANT_ID` (`bevel` unless set), so deployments with different tenant ids can share one bucket. Two deployments with the same tenant id share that folder: give each its own id. Changing `TENANT_ID` once files are stored hides them: the deployment then looks in another folder.

With it, a file that is not text is kept in the bucket and not in git or the database: from 1 MB on in a space kept in a git repository (`S3_MIN_FILE_MB`), and every one in a space kept in the database, such as a personal space, which took text only before. In the file's place git holds one line, its address; a space kept in the database keeps that address on the file's record. Everybody who reads the file through Hexis gets the file, under the access rules of its path: the app, an agent, a download, a page that shows it as an image. A download and an image in a page are loaded straight from the bucket, so the service address must be one that the browsers and agents using Hexis can reach, not only the server.

When the bucket keeps versions, each save of a file on the default branch is a version of the same object, and the file's history opens its earlier versions. A save in a draft is an object of its own and never a version of the default branch's. In a bucket without versioning a space kept in the database keeps the current file only; a space kept in a git repository keeps each saved file as an object of its own, as git's history names it.

One file may be 100 MB with an object storage (`S3_MAX_FILE_MB`), and 50 MB without one, as before.

A file kept in the bucket can be deleted permanently, on the default branch: "Delete permanently" in the app's delete dialog, or `permanently: true` on the `delete_file` tool. Every state and version of it then leaves the bucket and nothing brings it back.

Removing the bucket setting while files are kept there does not break the deployment: each such file says it is not available until the setting is back.

A deployment without a bucket works as before. See "File storage" in `docs/configuration.md`.
