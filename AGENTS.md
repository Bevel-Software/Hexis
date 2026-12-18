# Working in this repository

For coding agents (Claude Code, Codex, Cursor and others) and the people who
run them.

## Change behaviour, update the agent guide in the same pull request

The platform tells every connected agent how it works: the guide in
`packages/core-backend/agent-guide/` (served by `get_agent_guide`), the
handshake instructions in `packages/core-backend/src/modules/agent-instructions/`,
and each tool's description and arguments. When you change something an agent
can observe (a tool, an argument, a refusal, a path, an access rule, what a
draft or a change request does), update that text in the same pull request.

- `packages/core-backend/src/modules/agent-guide/__tests__/` holds the text to
  the code: every tool, argument, path and section the guide names, the token
  budgets in `guide-budget.ts`, the ten evaluation tasks, and a snapshot of the
  tool surface (`tool-surface.json`).
- A change to the tools or their arguments fails the snapshot. Update the guide
  if agents need to know, then accept the new surface:
  `pnpm --filter @bevel-software/platform-core-backend exec vitest run src/modules/agent-guide -u`.
  If no guide change is needed, say so in the pull request description.
- Before you add guidance, apply the scoring rule in
  `openspec/changes/agent-guide-layers/design.md`: is there evidence an agent
  gets it wrong; can it learn it from the tool's description or error instead;
  is it true for every deployment; what does it cost; is it already said? Say
  each thing once.
- A section that needs more room raises its budget in `guide-budget.ts`, with
  the reason in the pull request.
- Bevel's team: before changing any of this text, run the agent-guide
  benchmark (private, in its own repository, `Bevel-Software/benchmarks`) with
  the change against its base, and say in the pull request what it found.

Prose in the guide follows the house style: plain, short sentences, no em
dashes.

## Put a backend test in the smallest group that can fail for the right reason

The name of a test file in `packages/core-backend` says what it needs, and
`src/shared/__tests__/test-groups.test.ts` holds it to that. CI runs every group
on every pull request, each as a check of its own.

| File name | What it tests | Run it with |
| --- | --- | --- |
| `*.test.ts` | One rule or one part. No database, no git, no server. | `pnpm test` |
| `*.git.test.ts`, `*.pg.test.ts` | One part against real git or a real Postgres. | `pnpm test:integration` |
| `*.live.test.ts` | One part against a real third-party API. Skipped without an API key, so never in CI. | `pnpm test:live` |
| `*.server.test.ts` | A whole Hexis: HTTP, the agent tools, git and Postgres. | `pnpm test:server` |

- Run these in `packages/core-backend`. The tests that need Postgres skip
  without `TEST_DATABASE_URL`.
- Start with a unit test. Write a full-server test only for what shows when the
  parts meet, such as a tool call that has to end up in git. The cases of one
  rule belong in the unit tests, not in a server test each.
- To wait for something the server does after its answer, call
  `eventually(what, check)` from `src/__tests__/eventually.ts`. Do not use a
  fixed sleep.
