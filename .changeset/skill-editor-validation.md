---
"@bevel-software/platform-core-frontend": minor
---

Skill editors check SKILL.md while the user types and keep the text when a save is refused. The skill file editor, the Knowledge markdown editor, the file viewer and the new-skill panel run the shared skill validator as the text changes, and hold the save exits (button and keyboard) while the text fails the standard or the check has not caught up with the last keystroke. Each failed rule shows with its correction and the bounded fields show their character counts while an editor is open. Backend refusals keep the typed text; the structured 422 diagnostics are shown by the skill file editor and the file viewer's save and upload banners. Uploads of a governed SKILL.md are checked before any byte moves, and a whole drop that carries an invalid one is refused up front. A new skill now requires a description from the start, and its complete candidate is validated before anything is provisioned or proposed.
