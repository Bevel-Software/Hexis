---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-core-frontend': minor
---

With a file storage, a file above 50 MB now goes to the bucket in parts as it arrives and is no longer held in memory, from the app's upload and from `request_file_upload` with `apply_file_upload` alike. "Largest file" (`S3_MAX_FILE_MB`) can therefore be set up to 20,480 MB (20 GB); before, 2,048 MB was the most. A request may now take up to six hours, so a long upload is not cut after five minutes.

What stays at 2,048 MB: a `.zip` upload, a file uploaded to a draft that has a checkout on the server's disk, and reading a file through Hexis (opening or downloading it in the app, `read_file`, a folder's zip, `copy_file`). A larger file is refused there with a message, and is downloaded from the bucket itself with the link `request_file_download` gives.

For a deployment: a reverse proxy in front of Hexis must allow the upload's size and duration (its body limit and its read timeout), and the server's disk needs room for the largest file sent through `request_file_upload`. See "File storage" in `docs/configuration.md`.
