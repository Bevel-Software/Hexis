---
"@bevel-software/platform-core-backend": patch
---

`KB_SAVE_BUNDLE_WINDOW_MS` is kept when it is shorter than thirty seconds. Hexis looked for due saves of drafts only every thirty seconds, so a shorter window had no effect. It now looks at least once a window, and at most once a second. The default of three minutes works as before.
