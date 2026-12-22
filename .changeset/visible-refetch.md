---
"@bevel-software/platform-core-frontend": minor
---

Hidden browser tabs wait until they are visible before they refetch. Event-driven reloads of the Library catalog are debounced while the tab is visible and held back while it is hidden, then run once when the tab comes back, so a burst of events behind an unused tab costs one reload instead of one per event.
