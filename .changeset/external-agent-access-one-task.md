---
'@bevel-software/platform-core-frontend': minor
---

External agent access opens on one task, connecting your agent, with the picker the welcome page shows; API keys and installing skills as native plugins are closed rows that close each other. Both buttons that make a key ("Create key" and "Create install command") go through the same "Connect as" choice and gate. Claude accounts connected for Cowork and claude.ai are listed in the API keys row, where they can be disconnected whether or not the deployment is marked registered. "What agents are told" moves to the Deployment page.

New for code built on the package:

- `Dialog` (`./ui`) takes `hideClose`, which leaves the close cross out of the header; paired with `busy`, the footer is the only way out.
- `src/shared/mcp`: `SnippetBlock` and `MoreRow` are exported. `CopyBlock` keeps its path and props (`label`, `value`, `rows`) and now renders a `SnippetBlock` field: the value is still a read-only field, and a copy is answered with a live region and, when the browser refuses, a line saying so with the text selected. `hexisMcpClaudeCommand` takes an optional `{ scope: 'user' }`.

Removed from `src/shared/mcp`: `AssistantConnectionInstructions`, `OtherAgentConnectionInstructions` (no callers), `ChatGptInstallLink` and `SegmentedChoice` (moved into the onboarding module beside their one caller), and `ClaudeInstallLink`'s `showHint`.
