---
'@bevel-software/platform-core-backend': minor
---

A host can now mount, on an app of its own, only the routes another service's servers call. `createRemoteMcpRoutes(core)` serves the MCP endpoint (`POST /api/mcp` for an OAuth access token or a connection key, `GET` and `DELETE` answering 405), the two OAuth metadata documents, and `/register`, `/token` and `/revoke`. It leaves out `/authorize`, the consent routes, the connection-key routes and the other `/api/mcp/*` routes, and refuses a browser session 401. `createEmbedTokenRoutes(core)` serves only the Atlassian connector's `POST /api/embed/token`. Both are exported from the package root. Core's own server is built from the same handlers and answers as before.
