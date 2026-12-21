---
'@bevel-software/platform-core-backend': patch
---

Granting somebody access to a page or a folder takes away the denial of that same access there, in the Share dialog and with `set_access`. Before, the denial stayed beside the grant: somebody who was denied read and then granted it again could open the page but not download it, and was still listed as denied.
