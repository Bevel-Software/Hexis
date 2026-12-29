---
'@bevel-software/platform-core-backend': minor
---

A deployment with a file storage can keep files larger than 2 GB. "Largest file" (`S3_MAX_FILE_MB`) now goes up to 51,200 MB (50 GB). A file larger than 2,048 MB that an agent or an HTML page uploads (`request_file_upload`, then `apply_file_upload`) is no longer held in memory: the server writes it to its disk as it arrives and sends it from there to the bucket in parts. Such a file is downloaded from the bucket; `read_file`, `copy_file` and `move_file` refuse it with `stored-file-too-large`, and a `.zip` that large lands as the one file it is. The app's own upload keeps its 2,048 MB limit. One request now has six hours to arrive instead of five minutes. A migration widens the column that holds a file's size.
