---
'@bevel-software/platform-core-frontend': patch
---

"Connect as" is a dropdown instead of a list of radio buttons, so a deployment with many bots no longer pushes the API key, install command and consent forms down the page. Closed, it is one line that shows the choice made, Myself with the person's address by default. Open, it lists every bot with its description, so bots can still be compared before one is picked, and marks the current choice. A bot that cannot be used is still listed, dimmed, with its reason, and cannot be picked. It works from the keyboard as a native select does: the arrows, Home and End move through the list, Enter or Space picks, Escape closes without a change, and typing a name's first letters jumps to it. The arrows also reach a bot that cannot be used, so a screen reader reads its reason. A long description is cut off in the closed dropdown instead of stretching it past its card.
