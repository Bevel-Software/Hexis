---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-core-frontend': minor
---

Skill usage counts in the Library. A new `GET /api/skill-usage` answers, for a window of 1 to 90 days (30 by default), how many people and how many inferred uses each readable skill has, counted from the audit log's ok skill events: loads of one skill by one agent credential within 30 minutes of the previous one count as one use. The answer carries counts only, never the person, key, connection or page behind an event. A skill the caller cannot read reports nothing, and a plugin's total names only plugins the caller can read (the same verdict the plugin index answers with). The Library ranks its plugin rows and skill cards by those counts, offers a most-used and an A–Z sort, shows each list's top five behind a preview that expands in place, and says when the audit retention is shorter than the window, so an omitted count is not mistaken for a zero.
