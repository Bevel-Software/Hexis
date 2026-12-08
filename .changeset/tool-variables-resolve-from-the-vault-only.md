---
'@bevel-software/platform-core-backend': minor
---

Tool variables resolve from the secrets vault only. A `${VAR}` in a `.tool` or an `mcp.json` server is filled from the values the platform sets itself (`API_URL` and `CONNECTION_KEY`) and from the secrets stored for that tool; the server's environment is no longer read for them. This holds for tool calls, for the agent's tools and for Test connection, and a variable without a stored value shows as not set.

For operators: a deployment that provided a tool variable through the server's environment must now set it as a shared secret for that tool in the app.
