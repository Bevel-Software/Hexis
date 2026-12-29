---
"@bevel-software/platform-core-backend": patch
"@bevel-software/platform-core-frontend": patch
---

Repair and Unlink on the skill page now work when a plugin links a parent folder of the skill. Before, the page sent the skill's own path, and the server answered 404 "is not linked into". A link membership now carries the declared root when that root is a folder above the skill. The page sends that root, and the button names the folder, for example "Unlink Eng". The server still matches a declared root exactly.
