---
'@bevel-software/platform-core-backend': patch
---

A request that fails on our side now answers 500 with a fixed sentence (for example "Could not list the files") and a `requestId`, never the error's own message: a database error's message quotes the failed query and its values, which can be personal data. The log line under that `requestId` names the route and the error's class, code and stack frames, and leaves the message and the values out too. This covers the workspace, review, version-control, access, account-creation, embed, GitHub marketplace and external API key routes, the MCP endpoint, the agent tool routes, and a failure no route caught. Errors written for the caller keep their status and message. Creating an account answers 500, not 400, when the database fails.
