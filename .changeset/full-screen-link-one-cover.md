---
'@bevel-software/platform-core-frontend': patch
---

A link that opens a file filling the window (`?fullscreen=1`) now shows its loading cover from the start, to a person who is signed in. The cover used to come up only once the list of spaces had answered, and not at all while a link by id was matched to its file in Skills & Tools. Now one cover, with its Exit button, stands from the check of the session until the page is there, or until the app has to say what went wrong. While it is up, the keyboard and screen readers stay on it, and the focus goes back where it was when the person leaves. While it waits, such a link no longer shows the file that was open before, or the error of a file that could not be opened.
