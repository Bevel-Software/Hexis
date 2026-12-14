# Troubleshooting

Symptoms you are most likely to hit, and what causes them.

## Deployment

**`port is already allocated` on redeploy**
You're behind a reverse proxy but ran compose without `-f docker-compose.yml`,
so the override file published a host port. A fixed published port makes every
redeploy fail, because the replacement container starts while the outgoing one
still holds the port. Deploy with the explicit `-f` so the app publishes no
host port and your proxy reaches it on `3001` over the compose network.

**App unhealthy right after first start**
Give it the `start_period` (~90s). First boot runs migrations and seeds the
knowledge-base repo before it answers `GET /api/health`.

**Changed `ADMIN_PASSWORD` and nothing happened**
It is read once at startup. Restart the app container.

## Database

**Changed `POSTGRES_PASSWORD` but can't connect**
Postgres applies those values only when its data volume is **first** created;
changing them later does not rename the existing user or database. In
development, `docker compose down -v` resets the volume. In production, change
the password in the database itself.

## Git and the knowledge base

**A space's repository rejects the git token**
The token needs read *and* write (push) access to the repository. The check
made when you connect it tells you which half failed. On GitHub, fine-grained
tokens also need the repository explicitly selected, not just the right
scopes.

**The log says `removed an index.lock left by a git process that is no longer running`**
Git was stopped while it wrote a branch's index (a restart, a deploy, a crash)
and left its lock file behind. The next write to that branch removed it, and
the line names the branch's checkout. Nothing to do. The platform removes the
file only while no git command of its own that can write the checkout's index
is running there, in any of its processes or containers on the host: each
such command holds a lock on the checkout (`flock`) that the system lets go
of only when the command and everything it started have ended. Making a new
checkout (`git worktree add`) is marked by git while it runs, and the file
there is left alone. Do not run git by hand in a live checkout: the platform
cannot see that git.

**The log says `left an index.lock in place: a git command is still running in this checkout`**
A git command was still at work in that checkout after a few seconds' wait (a
large commit, a slow push), or the file could not be removed (it is a folder,
or its permissions refuse it). A batch write that met the file was answered
"may be tried again"; a queued save is tried again by the server. The next
write looks again once the command has ended and removes a leftover then; a
file that cannot be removed stays, and git refuses the write again. If the
line keeps appearing, look for a git process in the container, and at the file
itself.

**The log says `left an index.lock in place: this host has no flock`**
The server runs where util-linux's `flock` is not installed (macOS, Windows,
an image without it), so it cannot tell a leftover from a running command's
file and removes none. Once no git is running, delete the `index.lock` in the
folder that the named checkout's `.git` file points to.

## Coding agents (the local MCP server)

The `npx -y @bevel-software/hexis-mcp` command from **External agent access** →
Coding agents, on the machine the agent runs on.

**The client says `npx` was not found, but it runs fine in a terminal**
The client was launched from the Dock, the Start menu or a desktop icon, so it
was started by the window server rather than by a login shell and never read
the profile that puts Homebrew's or nvm's `npx` on PATH. Cursor and Claude
Desktop on macOS are the usual pair. Run `which npx` in a terminal (`where.exe npx`
in PowerShell) and use the full path it prints as the `"command"` in the
configuration — on Windows with each backslash doubled (`"C:\\Program
Files\\nodejs\\npx.cmd"`) or with forward slashes, since the field is JSON;
leave `args` alone. If the client then says `env: node: No such
file or directory`, that `npx` is a script whose `#!/usr/bin/env node` line hits
the same PATH gap — add the folder that path names to the client's `"env"`,
keeping the system folders after it, because the first-run sign-in opens your
browser through them: `{ "PATH": "/that/folder:/usr/local/bin:/usr/bin:/bin" }`.

The package's own README carries the same section, with the rest of the
server's messages: `packages/hexis-mcp/README.md` → Troubleshooting.

**The server prints one sentence about Node and exits**
It runs on **Node 22.13+ or 24** — exactly the versions its sandbox
(`isolated-vm`) publishes a prebuilt binary for; anywhere else it would compile
C++ on the user's machine, so it refuses instead. `nvm install 22` fixes a
terminal-launched client. A GUI-launched one never reads that shell, so point
its `"command"` at a supported version's `npx` (the absolute path, `args`
unchanged — `node` would read the `-y` as its own option and never reach the
package).

**The only tool is `hexis_unavailable`**
Discovery failed after the handshake. Its description carries the reason, and
the same sentence is on the server's stderr (MCP clients show this as the
server log). The server stays up deliberately, so the reason reaches you.

## Local development

**`pnpm install` fails on Node version**
The engine range is strict (`>=22.13 <23`) because of a native dependency's ABI, and the floor is 22.13 because `pdfjs-dist` requires it.
`nvm use` picks up the version from `.nvmrc`.

---

Configuration questions rather than failures? See the
[configuration reference](configuration.md).
