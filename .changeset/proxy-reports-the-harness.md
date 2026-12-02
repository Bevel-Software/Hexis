---
"@bevel-software/hexis-mcp": minor
---

The local proxy hexis-mcp reports the harness it serves. It reads the harness's name and version from its initialize handshake (when that is its first MCP message), in key mode and in sign-in mode, and sends them as an X-Bevel-Client header (for example claude-code/2.1.3) on its MCP and REST requests to the workspace. OAuth sign-in requests carry no header. A harness that sends no usable name gets no header, and the process-tree guess is never sent as this header. The header is self-reported usage data, not proof of identity; a workspace that does not read it ignores it. In key mode the proxy now waits for the harness's first message before it contacts the workspace. The value travels on the config: `HexisMcpConfig.client`, which the CLI sets from the handshake and a host embedding `createHexisMcpServer` sets for the harness it serves (`<name>[/<version>]`, each part URI-encoded); without it no header goes.
