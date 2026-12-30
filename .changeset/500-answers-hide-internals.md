---
'@bevel-software/platform-core-backend': patch
---

A request that fails unexpectedly now answers 500 with a fixed sentence (for example "Could not list the files") and a `requestId`, never the error's own message: a database error's message quotes the failed query and its values, which can be personal data. The log line under that `requestId` names the route and the error's class, code and stack frames, and leaves the message and the values out too. This covers the workspace, review, version-control, access, account-creation, tool manual, embed, GitHub marketplace and external API key routes, the MCP endpoint, the agent tool routes, and a failure no route caught. Errors written for the caller keep their status and message; the access, spaces and account routes show such a message only below 500, as before. Creating an account answers 500, not 400, when the database fails. Deleting a tool whose stored credentials cannot be wiped still says so, without the database's own message.
