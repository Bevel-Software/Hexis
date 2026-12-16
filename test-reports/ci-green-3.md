# CI green 3: feat/spaces-and-nodes

Branch `test/ci-green-3`, cut from 44ee705a9. Current state only; history is in git.

## State
- Set up: install, build shared/mcp-core/core-backend, postgres 16.
- First local run of the named suites (2 workers): green: save-meets-git-whole-server, search-every-space, reserved-roots-by-repository, agent-tool-space-paths, workspace.service.several-repositories.
- Failing: agent-guide (1), guide-matches-code (1), workspace.tools (3), md-links-rooted (1), personal-folder-move (1). Working on them.
