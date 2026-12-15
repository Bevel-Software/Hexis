# Configuration reference

Every setting Hexis reads, and where it comes from.

Four values are **required** before first boot. Everything marked *setup
screen* can be left unset and configured in the app at first sign-in.
**Anything set in the environment wins over the setup screen**, so a value you
pin in `.env` cannot be changed out from under you in the UI. The one
exception is the knowledge-base layout — the three root folder names — which
are entered in the app and nowhere else; see the *retired* rows below.

[`.env.example`](../.env.example) documents every variable in full.

## Variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `ADMIN_EMAIL` | yes | Deployment owner: always an admin, and the initial Admin of a freshly seeded KB |
| `ADMIN_PASSWORD` | with password login | Bootstrap sign-in password, checked against the env and never stored. Not needed when `LOGIN_PASSWORD=false` |
| `JWT_SECRET` | yes | Signs login sessions + OAuth state |
| `SECRETS_ENC_KEY` | yes | 32-byte key (base64/hex) encrypting vault secrets + MCP OAuth tokens |
| `DATABASE_URL` | see note | Postgres connection string. Unset under compose, the app builds it from the `POSTGRES_*` values the bundled db was created with |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | no | Credentials for the bundled database (applied only when its volume is first created) |
| `GIT_MODE` | setup screen | Where the knowledge-base repo is: `managed` (the deployment keeps it), `github-app` (on GitHub, through a GitHub App) or `token` (any git host, by address and token). See [repository.md](repository.md). Unset, a deployment with `KB_REPO_URL` or `GIT_TOKEN` is on `token` |
| `KB_REPO_URL` | setup screen | With `token`: https clone/push URL of the knowledge-base repo, on any git host |
| `GIT_TOKEN` / `GIT_USERNAME` | setup screen | With `token`: Git credential (HTTP Basic password / host-specific username; see `.env.example` for per-host usernames) |
| `GITHUB_APP_REPOSITORY` | setup screen | With `github-app`: the repository, as `owner/name` |
| `GITHUB_APP_ID` / `GITHUB_APP_SLUG` / `GITHUB_APP_PRIVATE_KEY` / `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_CLIENT_SECRET` | no | A GitHub App you registered yourself, in place of the one the setup screen creates. All five together. The private key is the PEM, with its line breaks written as `\n` or in base64 |
| `GITHUB_APP_INSTALLATION_ID` | no | The installation of that app to use, in place of installing it from the setup screen |
| `DEFAULT_BRANCH` / `PROTECTED_BRANCHES` | setup screen | Branch model. Runtime-only: served to the frontend over `/api/config`, so one build runs anywhere |
| `DOMAIN` | with the `https` profile | Public host name served by the bundled Caddy; also derives the public origins (`https://<DOMAIN>`) and `TRUST_PROXY=1` unless set explicitly |
| `PUBLIC_BACKEND_URL` / `PUBLIC_FRONTEND_URL` | production | Public origins for OAuth redirects + post-login bounces (derived from `DOMAIN` when set) |
| `TRUST_PROXY` | behind a proxy | Reverse-proxy hop count, so `req.ip` and the login rate limit see the real client (defaults to `1` when `DOMAIN` is set) |
| `OIDC_ISSUER_URL` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | setup screen | Generic OIDC SSO; the login method appears once all three are set |
| `OIDC_SCOPES` / `OIDC_PROVIDER_LABEL` | setup screen | Scopes requested from the issuer (default `openid profile email`) and the name of the SSO button on the login screen |
| `ALLOWED_EMAIL_DOMAINS` | setup screen; needed with multi-tenant SSO | Signup allow-list for SSO auto-provisioning |
| `LOGIN_PASSWORD` | no | `false` hides password login and rejects the endpoint |
| `PORT` | no | Backend port (default 3001) |
| `KB_DIR_NAME` | no | Directory name of the KB clone inside each workspace |
| `KB_SYNC_SECRET` | setup screen | Bearer secret a git host's webhook or a pipeline presents to `POST /api/sync` so pushes made outside Hexis show up at once — see [git-sync.md](git-sync.md) |
| `KB_SAVE_BUNDLE_WINDOW_MS` | no | How long a draft's saves wait before they can become one commit per person, in milliseconds (default `180000`, three minutes). A save that conflicts with the default branch waits until the conflict is settled, and one whose commit could not be made is tried again later. Applies to drafts Hexis holds without a clone |
| `KB_DRAFT_MIRROR_INTERVAL_MS` | no | Push such drafts' commits to the git host in the background, on this interval in milliseconds (a whole number, `1000` or more). Unset (the default), each commit is pushed inside the request that made it. See [git-sync.md](git-sync.md#5-drafts-and-changes-hexis-has-not-pushed-yet) |
| `KB_KNOWLEDGE_BASE_DIR` / `KB_SKILLS_DIR` / `KB_PLUGINS_DIR` | retired | The three top-level folders are now entered on the setup screen and the Deployment settings page only. A deployment that still sets one has its value imported into the saved setting on the first start after upgrading (with a log line naming the variable to delete); a saved value that differs wins, and the variable is ignored |
| `TENANT_ID` | no | Slug branding credential prefixes (default `bevel`) |
| `DB_SCHEMA` | no | The Postgres schema this deployment's tables live in (default `public`). Set it to keep several knowledge bases in one database, each on a schema of its own. Applied as a connection startup parameter, so a non-default schema needs a direct connection or session-mode pooling; the process refuses to start on a connection that lost it |
| `TENANTS_FILE` / `TENANT_MASTER_KEY` / `TENANT_IDLE_MINUTES` | multi-tenant | Serve several knowledge bases from one process, one per host name — see [multi-tenant.md](multi-tenant.md) |
| `KB_TEMPLATE_DIR` | no | Overrides the packaged KB seed template |
| `INTERNAL_TOKEN_SECRET` | no | Dedicated HMAC key for internal (loopback) tool tokens; unset, one is derived from `JWT_SECRET` |
| `EMBED_SHARED_SECRET` | no | Shared secret the Atlassian connector presents to the embed mint (`POST /api/embed/token`). Unset on a deployment with no connector pointed at it, which makes that one route answer 404 — nothing else about the embed depends on it. An agent's `open_page` mints through the authenticated MCP session instead, on every https deployment. The embedded view needs an **https** public address: a chat host runs the view in a sandboxed https iframe that loads this deployment's embed bundle and calls its embed routes, and no browser lets an https document load scripts from or fetch from a plain-`http:` origin, so `open_page` on an http deployment answers the page's text and its address in the app and says so |
| `UPDATE_CHECK` | no | `false` disables the release check behind the admin upgrade banner, the app's one outbound request (air-gapped deployments) |
| `GIT_TIMEOUT_MS` | no | Default ceiling on a git command (default 120000, two minutes). Raise it for a large repository on a slow git host. Two paths set their own: the clones and pushes made at boot and on setup get at least ten minutes, and the setup screen's connection test gives up after twenty seconds |
| `LOG_LEVEL` | no | Log verbosity of the server (`debug`, `info`, `warn`, `error`; default `info`) |
| `SERVER_WORKERS` | no | How many server processes answer requests (default `1`, at most `64`). See [Several server-workers](#several-server-workers) |
| `STATE_BACKEND` | no | Where the server keeps what its processes must agree on: `memory` or `postgres`. Unset, it is `memory` for one worker and `postgres` for several; `memory` with several is refused |
| `DB_POOL_MAX` | no | The most database connections each server-worker opens (default `10`, lowered automatically above eight workers) |
| `KB_REMOVE_DRAFT_CHECKOUTS` | no | Set to `1` for one start to give back the disk that drafts' working copies take. A draft's working copy is removed only when it holds nothing the repository does not (no unpushed commit, no unsaved file, nothing queued or locked); the draft itself is untouched and gets a working copy again when someone writes to it. Remove the setting afterwards |
| `KB_STARTUP_PROTECTED_BRANCHES_ONLY` | no | Set to `1` when people push their own branches to the knowledge-base repository. The steps that walk every branch (the plugin and group layout steps) then see the protected branches only, and no commit is added to any other branch: a branch keeps the tree it was pushed with. A draft keeps its Git history; its tip and the files on its branch are untouched. What a draft is served is a separate thing: a draft without a checkout is read over the current default branch, so the maintenance that lands there (a changed access rule, a moved folder) is part of the draft's served view, and a file the draft changed itself stays the draft's. A draft that has a checkout is served from that checkout. A change request's diff shows only the draft's changes since it left its target. The change request's update from the target and its merge both combine the two branches, so git joins the maintenance on the target to the draft's changes. If the draft changed a file that the maintenance also changed or moved, that merge can stop with a conflict. Unset (the default), those steps inspect every branch and commit to a branch only where they change something. The root compose file passes only the variables in its `environment` list, so set this one for the `app` service in a `docker-compose.override.yml` |

## Generating the two secrets

`JWT_SECRET` and `SECRETS_ENC_KEY` are both 32 random bytes. Run this twice
and paste one result into each. Never reuse the same value for both:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# no Node installed? docker run --rm node:22-slim node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Rotating `SECRETS_ENC_KEY` makes every stored vault secret and MCP OAuth token
undecryptable, so treat it as permanent for the life of the deployment.

## Single sign-on

Set `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` for any
spec-compliant provider, or configure it on the setup screen, which shows you
the redirect URI to register with your identity provider. A configuration
saved there, or a later change to it, applies to the next sign-in without a
restart. With [several server-workers](#several-server-workers), the worker
that served the save has it at once and the others a moment later. A server
process that is not one of those workers (the outgoing container during a
redeploy, or a second copy of the server you run beside it) can keep what it
read until it restarts.

- **SSO-only deployments**: set `LOGIN_PASSWORD=false` and drop
  `ADMIN_PASSWORD`. The password endpoint is then rejected, not merely hidden.
- **Multi-tenant issuers** (Google, Entra `common`): set
  `ALLOWED_EMAIL_DOMAINS`. SSO auto-provisions accounts, and that list is the
  **only** signup boundary. Without it, anyone with an account at the issuer
  can sign in. You can also set the list on the setup screen's Single sign-on
  card; the card's value applies only while the environment variable is
  unset. A save there applies like the provider settings above: at the next
  sign-in, with no restart. It
  applies to existing accounts too: after you narrow the list, an account
  outside it is refused at its next SSO sign-in, and an Atlassian panel viewer
  outside it at their next panel token. Sessions that are already signed in
  are not ended.

## The agent guide

The platform's guide for agents — the repository's layout, where a new file
goes, the rules every file tool shares, access control, skills and tool
manuals — is not a file in your repository. The platform composes it when an
agent asks for it, from text that ships with the platform, so it is always
the guide for the version you run.

An agent gets it two ways:

- the `get_agent_guide` tool returns its short start section, which names the
  default branch and says which section answers which question; an agent then
  fetches the sections a task needs, or the whole guide with `section: "all"`;
- a `read_file` of `AGENTS.md` at the top of the repository returns the same
  start section and the list of sections. When your repository has an
  `AGENTS.md` of its own, that file comes first, whole, and the start of the
  platform's guide follows it after a marked separator.

Your `AGENTS.md` is yours: the platform never writes to it, never hides it
from the file tree, and it moves and deletes like any other page. Put your own
conventions there; every agent is told to read both. The guide names the
folders as you called them in setup.

Earlier versions wrote the guide into the repository and refreshed it on every
start. The first start on this version removes those copies from every
protected branch — only a copy that still carries the platform's own header,
never a file someone edited — and takes the rule that hid them out of
`.bevelignore`. A copy left on a draft branch is recognised the same way and
never served.

The **Agent guide file** setting that let you give the written guide another
name is gone: the guide is read as `AGENTS.md` on every deployment. A name a
deployment saved earlier is ignored; the first start on this version removes
the copy written under it like any other.

## Configuring by environment instead of the setup screen

Most values the setup screen collects have an env var (`KB_REPO_URL`,
`GIT_TOKEN`, `DEFAULT_BRANCH`, …). Setting them in the environment skips those
steps at first sign-in and pins them against later change in the UI, which is
what you want for a deployment managed by config-as-code.

The knowledge-base layout is the exception: `KB_KNOWLEDGE_BASE_DIR`,
`KB_SKILLS_DIR` and `KB_PLUGINS_DIR` are retired. On the first start after upgrading, each of those
three still present in the environment is imported once into its saved
setting, with a log line naming the variable to delete; where a saved value
already differs, the saved value wins and the start warns that the variable is
ignored.

## Several server-workers

One server process uses one CPU core. When many people or agents work at the
same time, set `SERVER_WORKERS` to run several: the container then starts that
many identical server-workers behind the one port, and each connection is
taken by a worker that is free. Nothing else changes: one container, one database, one
set of volumes, one address.

```
SERVER_WORKERS=4
```

Start with **one worker for every three CPU threads** the container may use,
and allow about 1 GB of memory per worker. The rest of the CPU is not idle:
every worker starts `git` and search processes, and they need cores too. More
workers than that made things slower in our tests, not faster. On a machine
with 12 threads, four workers served 750 simulated agents (155 tool calls a
second) with one call in ten thousand failing, where one worker reached its
limit near 200 agents; six and eight workers on the same machine did worse.

After a start, each worker builds its own caches. For the first minute or two
under heavy use, calls are slower than they will be and some can time out; the
more workers, the longer this takes. Expect it after every start and after a
rolling restart. In our tests, eight workers started cold under 750 simulated
agents failed a third of their calls in the first two minutes; the same
workers, once warm, did not.

What to know:

- **The workers agree through Postgres.** Locks, sign-in limits, upload and
  download links and change notifications are shared, so it does not matter
  which worker answers. A change made through one worker is seen by the others
  within milliseconds.
- **Background work runs once.** One worker at a time writes queued commits
  and runs the periodic clean-ups. If it stops, another takes over within
  seconds.
- **A worker that crashes is restarted** while the others keep answering. If
  workers keep failing right after starting, the container exits so that its
  restart policy and your monitoring see it.
- **Database connections.** Each worker opens up to `DB_POOL_MAX` connections
  (about a quarter of them, rounded and at least one, are kept for what the
  workers share with each other) and two more, so the database must allow
  `SERVER_WORKERS × (DB_POOL_MAX + 2)`. With `DB_POOL_MAX` unset the pool is
  sized so that up to sixteen workers fit the default limit of 100
  connections; with more workers, or a `DB_POOL_MAX` of your own, check that
  sum against `max_connections`. A connection pooler in front of Postgres must
  be in session mode.
- **Restarting without a gap.** Sending `SIGHUP` to the container's main
  process replaces the workers one at a time, each new one answering before
  the old one stops: `docker compose kill -s HUP app`.
- **Logs** carry a `worker` field with the worker's number, and every response
  an `X-Server-Worker` header. When there is little to do, a few workers may
  answer most requests; under load all of them do.

With `SERVER_WORKERS` unset or `1`, the server runs as a single process as
before.

## State that survives redeploys

Postgres data plus two app volumes (workspace clones, diff-review backups)
are named volumes, so a redeploy or image rebuild loses nothing.

**Back up the `pgdata` volume and your knowledge-base git repository.**
Everything else is derivable from those two.

## Health

`GET /api/health`. First boot can take a minute or two while it runs migrations
and seeds the knowledge-base repo, so give the container its `start_period`
(~90s) before treating an unhealthy status as a fault.

Migrations run automatically on boot; there is no separate migrate step, in
development or in production.

`GET /api/ready` is the answer worth alerting on. It reports whether the
database is reachable, how old the oldest commit still waiting to be pushed is
and whether this process is the one pushing, whether the git host was reachable
at the last attempt, and how much free space the workspaces volume has. The
status is `ok`, `degraded` (a commit older than ten minutes is waiting, the
last attempt to reach the git host failed, or free space is under a gibibyte)
or `unavailable` (the database cannot be reached, the one case that also
returns a 503). Poll it from your monitoring rather than
the orchestrator: a restart fixes none of the degraded conditions.

Logs are one JSON object per line (`level`, `time`, `module`, `msg`, plus
whatever the line carries). `LOG_LEVEL` sets the verbosity.

---

Stuck on something specific? See [troubleshooting](troubleshooting.md).
