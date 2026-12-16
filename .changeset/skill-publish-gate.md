---
'@bevel-software/platform-core-backend': minor
---

Applying a change request is refused when the merged result would leave an invalid `SKILL.md` in a skill the request touches, with the failed rules named in the refusal, and nothing is merged or pushed. Each affected skill folder is judged on its exact staged bytes, so a merge is never judged on text that is not what lands. A skill whose file the merge deletes is not judged, and a skill the merge does not touch is not rechecked, so deleting an invalid skill stays possible and unrelated legacy skills never block a merge.
