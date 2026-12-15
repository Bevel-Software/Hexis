---
'@bevel-software/platform-core-backend': patch
---

MCP agents keep their sign-in when a refresh answer is lost. A refresh token that was already rotated is honoured again within the 60 second reuse grace, and past it while no pair issued to the same client and person since the rotation has been used. Honouring it revokes the pairs nobody used and mints one new pair, so a client that never stored the answer to its refresh works again instead of asking the user to sign in. Once a newer pair is in use, the old token is refused as before. A retired token row is kept for 24 hours instead of one hour.
