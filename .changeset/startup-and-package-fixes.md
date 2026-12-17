---
'@bevel-software/platform-core-backend': patch
---

Four small fixes around plugins and the knowledge-base startup. A stdio MCP server that names the plugin placeholders (`${PLUGIN_ROOT}`, `${PLUGIN_DATA}`, `${CLAUDE_PLUGIN_ROOT}`) no longer shows an admin variable in the secrets UI: the local runtime expands them against its plugin copy, so there is nothing to fill in. The marketplace build wraps a plugin's flat `hooks.json` (the event names at the top level) as `{"hooks": {...}}`, which Claude Code requires, and ships a file that already has `hooks` unchanged. A folder under `Plugins/` whose `skills/` folder holds no file other than placeholders no longer counts as a legacy plugin, so the startup manifest back-fill writes no manifest for it. The startup runner removes the folders a move or a remove leaves empty, up to but not including the knowledge-base root, so a later boot cannot read an empty `skills/` as a legacy plugin.
