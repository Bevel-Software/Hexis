---
"@bevel-software/platform-core-backend": patch
---

`KB_SAVE_BUNDLE_WINDOW_MS` is kept when it is short. Hexis looked for due saves of drafts only every thirty seconds, so a window of a few seconds had no effect. For a window shorter than a minute it now looks twice a window, but never more than once a second. The default of three minutes works as before.
