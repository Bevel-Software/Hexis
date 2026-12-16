---
"@bevel-software/platform-core-frontend": minor
---

Ask before leaving a page with unsaved changes. While an editor in the app holds unsaved text, an in-app navigation (a click, a back or forward step) asks once whether to leave; staying keeps the page and the typed text, and leaving goes through. The file editor and the skill file editor register their dirty state with the guard, so both ask the same way. The browser tab keeps its own `beforeunload` warning, which now has an in-app counterpart.
