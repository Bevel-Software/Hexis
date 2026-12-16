---
"@bevel-software/platform-core-frontend": minor
---

Skill editors check SKILL.md while the user types and keep the text when a save is refused. The skill file editor, the Knowledge markdown editor, the file viewer and the new-skill panel run the shared skill validator as the text changes, show each failed rule with its correction and the character counts for the bounded fields, and hold the save exits (button and keyboard) while the text fails the standard or the check has not caught up with the last keystroke. A save the backend refuses anyway shows the structured 422 diagnostics, and the typed text stays in the editor. Uploads of a governed SKILL.md are checked before any byte moves, and a whole drop that carries an invalid one is refused up front. A new skill now requires a description from the start, and its complete candidate is validated before anything is provisioned or proposed.
