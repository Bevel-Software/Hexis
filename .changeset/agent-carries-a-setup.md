---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-mcp-core': minor
---

Connected agents carry a setup for the person. `list_tool_setup` now answers `connectUrl` (where each person enters their own value or signs in) and a `pageUrl` for each tool (where a shared value is set), so an agent hands over a step as a link. A tool that calls its service with the person's own credential and gets a 401, 403 or 404 back now adds one sentence after the service's answer, saying the credential may be the cause. Agents no longer ask whether to write to the default branch or to a draft: they write what the person asked for where their access allows it. The agent guide says to do what the person asked in full, to do nothing they did not ask for, and to test a credential once the person says it is set.
