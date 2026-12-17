---
"@bevel-software/platform-core-backend": minor
"@bevel-software/platform-core-frontend": minor
---

Making a space from a git repository.

- The New space dialog lists the repositories of the GitHub connection again. It hid each one GitHub did not mark as writable, a mark that describes a person and not a GitHub App, so the list could be empty. It still lists only repositories the person who connected GitHub may write to. `GitHubAppClient.repositories()` no longer answers `writable`.
- A link in the dialog leads an admin to where the connected repositories are changed.
- Agents can make a space: the tool `create_space`, for an empty space or one from a repository of the GitHub connection. It asks for the "Create Spaces" role, as the app does, and takes no access token.
- A space can be made from an empty repository. Hexis gives it its default branch with one empty commit; before, the space was made and could not be opened. A space already made from an empty repository is repaired at the next start.
