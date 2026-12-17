---
'@bevel-software/platform-core-backend': patch
---

The upload sweep waits for a file deletion that an expired-token refusal started and did not await, so a sweep that ends never leaves one still in flight. A stopped sweep still waits for it, and then deletes nothing more.
