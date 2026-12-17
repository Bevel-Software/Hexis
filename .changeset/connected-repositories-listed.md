---
"@bevel-software/platform-core-backend": patch
"@bevel-software/platform-core-frontend": patch
---

The New space dialog lists the repositories of the GitHub connection again. It hid each one GitHub did not mark as writable, a mark that describes a person and not a GitHub App, so the list could be empty. It still lists only repositories the person who connected GitHub may write to. A link in the dialog leads an admin to where the connected repositories are changed.
