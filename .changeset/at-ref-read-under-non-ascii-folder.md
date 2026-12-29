---
"@bevel-software/platform-core-backend": patch
---

Pins the at-ref read gate for an access.md under a folder whose name git would quote in its listing, such as a folder with a non-ASCII name. A test commits such a folder with an access.md that grants read to one named reader, and asserts at a commit that the reader may read a file in the folder and an outsider may not.
