---
'@bevel-software/platform-core-backend': patch
---

A request that fails on our side now answers 500 with a fixed sentence naming what could not be done (for example "Could not list the files"), never the error's own message. A database error's message quotes the failed query and its parameters, which can hold personal data; it now goes to the server log only. This covers the workspace routes, the external API key routes, the MCP endpoint and the agent tool routes. Errors written for the caller keep their status and message.
