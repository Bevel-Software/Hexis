---
"@bevel-software/platform-core-backend": minor
---

Applying a change request to the default branch bumps versions. Each changed skill whose declared `metadata.version` is not already greater than the one on the target tip gets a patch bump, and so does each changed plugin whose own folder or linked skills the change touches. New skills and plugins, and versions that are not `major.minor.patch`, are left alone. A bump that cannot be worked out is logged and the merge lands without it, so an apply never fails on a version.
