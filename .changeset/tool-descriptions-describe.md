---
'@bevel-software/platform-core-backend': minor
---

A tool's description says what that tool does. The sentence "Call `get_agent_guide` first and read the platform's guide before anything else here." no longer opens the description of every platform tool, on the hosted MCP endpoint and for the in-app agent, nor of the three meta-tools (`call_tool_chain`, `list_tools`, `tools_info`). A tool is listed with the text its author wrote, behind its `Call:` line as before. On `start_session`, `grep`, `list_files` and `read_file` the deployment's purpose prefix still comes ahead of that text.

Why: the connector directories turn down descriptions that tell the model how to behave. Anthropic's review criteria say "Describe what the tool does, and don't tell Claude how to behave", and list a description that tells Claude to call tools the user did not ask for among the reasons for rejection. OpenAI's plugin guidelines ask a description for the tool's purpose, when to use it, its limits and its side effects.

When to read the guide is said in two places now:

- The description of `get_agent_guide` itself, which says what it returns and when to call it: "Call it once at the start of work in a workspace, before the first read or change." It used to say "ALWAYS call this first, before anything else in the platform."
- The handshake `instructions` and `GET /api/agent/instructions`, which open with the same first line as before.

A client that drops the handshake instructions used to read the sentence on every tool. It now learns to read the guide from the description of `get_agent_guide` alone.

Every other description is 86 characters shorter. `list_skills` and `get_skill` name the skills a caller may read until the description reaches 1,200 characters, so they can name a few more.

For a distribution: the tool-registry module's entry no longer exports `GUIDE_FIRST_SENTENCE`, `guideFirstDescription`, `withGuideFirst` or `GET_AGENT_GUIDE_TOOL`, and the agent-guide module's entry no longer exports `GUIDE_FIRST_SENTENCE` or `withGuideFirst`. `GET_AGENT_GUIDE_TOOL` stays on the agent-guide and agent-instructions entries. A distribution that put the sentence on tools of its own with these helpers drops that call.
