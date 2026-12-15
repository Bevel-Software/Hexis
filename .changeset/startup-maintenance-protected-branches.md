---
"@bevel-software/platform-core-backend": minor
---

Startup maintenance can be kept off the branches people push themselves: with `KB_STARTUP_PROTECTED_BRANCHES_ONLY=1` in the server's environment, the steps that walk every branch see the protected branches only, and no commit is added to any other branch. A draft keeps its Git history; what a draft without a checkout is served is read over the current default branch, so maintenance that lands there is part of its served view. Unset (the default), nothing changes.
