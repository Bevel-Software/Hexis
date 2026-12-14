# Test report: the agent description as deployment data (commit c808eaef3)

Branch `test/agent-description`, cut from `origin/feat/spaces-and-nodes` at
`1127938c0`. The head is the commit that adds this report (see `git log`).

## Suites run (2 workers; Postgres 16 in a container on port 55432)

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| core-backend `modules/agent-instructions/__tests__/agent-description.pg.test.ts` (new) | 12 | 0 | 0 |
| core-backend `core/__tests__/agent-description-whole-server.pg.test.ts` (new) | 7 | 1 | 0 |
| core-backend `modules/agent-guide` (all), `modules/agent-instructions` (compose, read-preamble, shared-file-rules, ...), `mcp.service`, `mcp.e2e`, `mcp.in-process-discovery`, `kb-layout-config` | 247 (13 Postgres tests skipped in that run, run on their own above) | 0 | 0 |
| core-frontend `modules/settings` (all, including the new `AgentInstructionsCard.routes.test.tsx`), `FileExplorer.spaces`, `fileTree` | 167 | 0 | 0 |
| core-frontend `tsc --noEmit` | 0 errors | | |
| hexis-mcp `tsc --noEmit` | 0 errors | | |
| core-backend, the other whole-server suites (`draft-saves`, `first-repository`, `folders`, `spaces`, `write-path`) | 10 | 0 | 27 (see the pin: the first start does not come up) |

## Production fix (accepted by the lead)

- `0d2a238d5` fix: `PREAMBLE_TRUNCATION_MARKER` (`compose.ts`) told the reader to
  "shorten mcp-description.md". It now says "shorten the agent description in
  External agent access". Found by `compose.test.ts`.

## Pin

- `core/__tests__/agent-description-whole-server.pg.test.ts`, "the first start of
  a deployment that kept mcp-description.md comes up and copies the former text
  once, comments included".
  - **Where it starts:** `create-core-services.ts` calls
    `void agentDescription.importOnce(() => readFormerDescriptionFile(workspaceService, kb, disk))`
    as the services are built. `readFormerDescriptionFile` calls
    `workspace.getOrCreateForBranch(defaultBranch)`, which checks out the default
    branch while the start-up phase is making the same checkout.
  - **What happens:** the two collide.
    - The import's checkout fails with
      `git worktree add --quiet .../workspaces/~primary~main/knowledge-base main` /
      `fatal: '.../knowledge-base' already exists`.
    - Its rollback (`workspace.service.ts` around line 1790) removes the workspace
      directory, because the import made it.
    - The start-up step then fails with `KB startup step "template-files" failed:
      ENOENT: no such file or directory, scandir '.../workspaces/~primary~main/knowledge-base'`,
      and the boot stops.
    - The log also says `the description an earlier version kept in
      mcp-description.md could not be read; none is set`. The claim is already
      taken, so the former text is never copied.
  - **Proof:** it reproduced on every run. With the three lines of the `void`
    import removed (locally, not committed), `draft-saves-whole-server` passed,
    and so did every route test in my whole-server suite except the two that
    depend on the import.
  - **Scope:** at this head, all five other whole-server suites fail at the first
    start (27 tests). I traced the cause only for `draft-saves`.
  - **Possible direction (for the lead):** run the import after the start-up
    phase, like `spaces.start()` in `lifecycle.ts`. Two related questions:
    - What should happen on a gated boot?
    - Should a failed read take the claim at all? Today a failed read loses the
      former text for good.
  - **How the route suite avoids it:** it takes the claim in the database before
    the start, using a new optional `databaseUrl` on the `personal-platform`
    harness, so it does not depend on the pinned first start.

## Accepted (not a fault)

- Two saves at once with the same `ifMatch` both answer `saved`, and the later
  text wins. This is now an ordinary test: both answer saved, and the saved text
  is one of the two. The lead accepted this behaviour as it is.

## Tests changed or added

- **read-preamble.test:** `readAgentPreamble` is now `readFormerDescriptionFile`.
- **compose.test:** the marker names External agent access and not the file.
- **mcp.service.test:** expects the warning "could not read the agent
  description".
- **New, `AgentDescription` on the real settings service:**
  - read with nothing saved, and the reader answering null
  - save with comments kept, read back from a second worker
  - `ifMatch` compared trimmed, and a stale one answering `changed`
  - a blank clearing the description
  - 100,000 characters saved and 100,001 answering `too-long`
  - `importOnce`: copies once and never again (also after a clear); keeps a text
    already saved; with null, a blank or a throw, leaves the description empty
    and the claim taken; two workers at once copy once
- **New, whole server, with the claim taken:**
  - the file in the repository is not read
  - an admin's GET and PUT carry `no-store`
  - a stale `ifMatch` answers 409 `description-changed` and saves nothing
  - 400 for a body that is not text, and `description-too-long`
  - a blank clears the description
  - a member gets 403
  - an admin's or a member's connection key, and no session, get 401
  - after an edit of `mcp-description.md` pushed to the repository, the
    instructions agents receive are unchanged
  - a restart does not copy again
- **Frontend api test:** rewritten against `fetch` for the two routes (load,
  empty, refusal sentence, PUT with merged text and `ifMatch`, 409 sentence).
  These were the 3 typecheck errors.
- **Card test:** Edit is offered to an admin with or without a workspace context,
  and the save expectations use the new arguments.
- **New card suite against the routes** (only `fetch` stubbed, no workspace
  context): load, save sends the merged text with `ifMatch`, closes the editor and
  reloads the preview, and a 409 shows the server's sentence with the editor kept
  open.

## Not run

The start-up step tests (`template-files.step`, `template-source`), as the brief
excludes them. The full packages were not run.
