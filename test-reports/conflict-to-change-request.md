# conflict-to-change-request: test report

Branch `test/conflict-to-change-request`, from `origin/feat/spaces-and-nodes` at `5a55c8104` (feature commit `701ce7d38`).
Environment: Postgres 16 in docker on port 55432, real git, ripgrep on PATH, at most 2 vitest workers.

## Part 1: a save that meets a different change from the git host (in progress)

Suite: `packages/core-backend/src/core/__tests__/save-meets-git-whole-server.pg.test.ts`, describe `a save that cannot be merged with git becomes a change request`.
