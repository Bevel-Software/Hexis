---
'@bevel-software/platform-core-backend': minor
---

Drafts without a working copy are read from the repository. A boot no longer checks out every draft: the startup steps that visit every branch read a draft with no working copy from the repository and commit what they change there. While the server runs, reading such a draft (the app's file tree and pages, the agent's read, list, search and history tools, the access check, the skills of a named draft, the review panel) makes no working copy either; writing to it still does, and it is read from that working copy from then on. A draft is read at its tip on the remote. `KB_REMOVE_DRAFT_CHECKOUTS=1`, set for one start, removes the working copy of every draft that holds nothing the repository does not, to give back the disk they take.
