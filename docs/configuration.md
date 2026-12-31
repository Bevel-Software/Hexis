# Configuration reference

Every setting Hexis reads, and where it comes from.

Four values are **required** before first boot. Everything marked
*Deployment page* can be left unset and set in the app by an admin, under
**Deployment**. **Anything set in the environment wins over the Deployment
page**, so a value you pin in `.env` cannot be changed out from under you in
the UI.

A repository is not configured here. Content lives in spaces, and a
repository is connected where its space is made: see
[repository.md](repository.md). The rows marked *upgrade only* are for a
deployment that was set up with one repository before spaces.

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
| `GIT_MODE` / `KB_REPO_URL` / `GIT_TOKEN` / `GIT_USERNAME` / `DEFAULT_BRANCH` / `GITHUB_APP_REPOSITORY` | upgrade only | The one repository of a deployment set up before spaces. Read once, at the first start on this version, and copied into the database; ignored after that, with a log line naming the ones still set. A new deployment sets none of them. See [repository.md](repository.md#a-deployment-from-before-spaces). `PROTECTED_BRANCHES` is no longer read: a repository's default branch is its one protected branch |
| `GITHUB_APP_ID` / `GITHUB_APP_SLUG` / `GITHUB_APP_PRIVATE_KEY` / `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_CLIENT_SECRET` | no | A GitHub App you registered yourself, in place of the one the Deployment page creates. All five together. The private key is the PEM, with its line breaks written as `\n` or in base64 |
| `GITHUB_APP_INSTALLATION_ID` | no | The installation of that app to use, in place of installing it from the Deployment page |
| `DOMAIN` | with the `https` profile | Public host name served by the bundled Caddy; also derives the public origins (`https://<DOMAIN>`) and `TRUST_PROXY=1` unless set explicitly |
| `PUBLIC_BACKEND_URL` / `PUBLIC_FRONTEND_URL` | production | Public origins for OAuth redirects + post-login bounces (derived from `DOMAIN` when set) |
| `TRUST_PROXY` | behind a proxy | Reverse-proxy hop count, so `req.ip` and the login rate limit see the real client (defaults to `1` when `DOMAIN` is set) |
| `OIDC_ISSUER_URL` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | Deployment page | Generic OIDC SSO; the login method appears once all three are set |
| `OIDC_SCOPES` / `OIDC_PROVIDER_LABEL` | Deployment page | Scopes requested from the issuer (default `openid profile email`) and the name of the SSO button on the login screen |
| `ALLOWED_EMAIL_DOMAINS` | Deployment page; needed with multi-tenant SSO | Signup allow-list for SSO auto-provisioning |
| `LOGIN_PASSWORD` | no | `false` hides password login and rejects the endpoint |
| `PORT` | no | Backend port (default 3001) |
| `KB_DIR_NAME` | no | Directory name of the KB clone inside each workspace |
| `KB_SYNC_SECRET` | Deployment page | Bearer secret a git host's webhook or a pipeline presents to `POST /api/sync` so pushes made outside Hexis show up at once — see [git-sync.md](git-sync.md) |
| `KB_SAVE_BUNDLE_WINDOW_MS` | no | How long a draft's saves wait before they can become one commit per person, in milliseconds (default `180000`, three minutes). A save that conflicts with the default branch waits until the conflict is settled, and one whose commit could not be made is tried again later. Applies to drafts Hexis holds without a clone |
| `KB_DRAFT_MIRROR_INTERVAL_MS` | no | Push such drafts' commits to the git host in the background, on this interval in milliseconds (a whole number, `1000` or more). Unset (the default), each commit is pushed inside the request that made it. See [git-sync.md](git-sync.md#5-drafts-and-changes-hexis-has-not-pushed-yet) |
| `KB_KNOWLEDGE_BASE_DIR` / `KB_SKILLS_DIR` / `KB_PLUGINS_DIR` | retired | The three top-level folders are entered on the Deployment page only. A deployment that still sets one has its value imported into the saved setting on the first start after upgrading (with a log line naming the variable to delete); a saved value that differs wins, and the variable is ignored |
| `VERSION_RETENTION_DAYS` | no | How many days earlier versions and deleted files are kept in spaces that are kept in the database, such as personal spaces (default `365`). `0` keeps them for ever. A file that is not deleted always keeps what it holds now |
| `S3_BUCKET` | Deployment page | Turns on the file storage — see [File storage](#file-storage). Unset (the default), Hexis keeps every file in git or the database, as before. This and the `S3_*` variables below can also be entered in the app, under Deployment, Object storage |
| `S3_ENDPOINT` | Deployment page | The address of the service, for one that is not AWS (MinIO, Cloudflare R2, Hetzner, Backblaze, …). Unset: AWS |
| `S3_REGION` | Deployment page | The bucket's region (default `us-east-1`, which most services that are not AWS accept) |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | Deployment page | The keys Hexis signs in to the bucket with. Set both, or neither: with neither, the AWS SDK's own search applies (an instance role, the shared credentials file) |
| `S3_FORCE_PATH_STYLE` | Deployment page | `true` puts the bucket in the path (`https://host/bucket/key`), `false` in the host name. Default: `true` when `S3_ENDPOINT` is set, else `false` |
| `S3_MIN_FILE_MB` | Deployment page | From what size, in megabytes, a text file goes to the bucket (default `10`). A smaller text file stays in the space, where it is searched. Every file that is not text goes to the bucket, however small. Decimals are allowed (`0.5`) |
| `S3_MAX_FILE_MB` | Deployment page | The most one file kept in the bucket may be, in megabytes (default `100`, at most `20480`, which is 20 GB). Its parts go to the bucket straight from the client, so the server never holds it |
| `TENANT_ID` | no | Slug branding credential prefixes (default `bevel`). Also the folder of the bucket a file storage keeps this deployment's files under |
| `DB_SCHEMA` | no | The Postgres schema this deployment's tables live in (default `public`). Set it to keep several knowledge bases in one database, each on a schema of its own. Applied as a connection startup parameter, so a non-default schema needs a direct connection or session-mode pooling; the process refuses to start on a connection that lost it |
| `TENANTS_FILE` / `TENANT_MASTER_KEY` / `TENANT_IDLE_MINUTES` | multi-tenant | Serve several knowledge bases from one process, one per host name — see [multi-tenant.md](multi-tenant.md) |
| `INTERNAL_TOKEN_SECRET` | no | Dedicated HMAC key for internal (loopback) tool tokens; unset, one is derived from `JWT_SECRET` |
| `EMBED_SHARED_SECRET` | no | Shared secret the Atlassian connector presents to the embed mint (`POST /api/embed/token`). Unset on a deployment with no connector pointed at it, which makes that one route answer 404 — nothing else about the embed depends on it. An agent's `open_page` mints through the authenticated MCP session instead, on every https deployment. The embedded view needs an **https** public address: a chat host runs the view in a sandboxed https iframe that loads this deployment's embed bundle and calls its embed routes, and no browser lets an https document load scripts from or fetch from a plain-`http:` origin, so `open_page` on an http deployment answers the page's text and its address in the app and says so |
| `UPDATE_CHECK` | no | `false` disables the release check behind the admin upgrade banner, the app's one outbound request (air-gapped deployments) |
| `GIT_TIMEOUT_MS` | no | Default ceiling on a git command (default 120000, two minutes). Raise it for a large repository on a slow git host. Two paths set their own: the clones and pushes made at boot get at least ten minutes, and the connection test for a space's repository gives up after twenty seconds |
| `LOG_LEVEL` | no | Log verbosity of the server (`debug`, `info`, `warn`, `error`; default `info`) |
| `SERVER_WORKERS` | no | How many server processes answer requests (default `1`, at most `64`). See [Several server-workers](#several-server-workers) |
| `STATE_BACKEND` | no | Where the server keeps what its processes must agree on: `memory` or `postgres`. Unset, it is `memory` for one worker and `postgres` for several; `memory` with several is refused |
| `DB_POOL_MAX` | no | The most database connections each server-worker opens (default `10`, lowered automatically above eight workers) |

## File storage

Optional. Name a bucket and Hexis keeps large files in a bucket of any service that speaks S3, and not in git or the database.

**Where to set it.** In the app, an admin opens Deployment, Object storage and enters the bucket, the service address and the keys. A save checks that the bucket can be written, read and deleted from, and applies at once, without a restart. The secret key is stored encrypted (it needs `SECRETS_ENC_KEY`). The same settings can be given as the `S3_*` variables above; a variable that is set wins, and its field is then locked in the app.

**What goes there.** Whether a file is text is decided by the extension of its path, never by a type the client names or by its bytes. So a file goes to the same place uploaded alone, out of a `.zip` or copied as its bytes. Text saved in the app's editor on the default branch, or written by an agent in a space kept in the database, stays in the space whatever its extension, so that it can be edited there again.

- With a file storage, every file that is not text (an image, a PDF, a video, an archive, a Photoshop file), and every text file of `S3_MIN_FILE_MB` (10 MB by default) or more. Every file kept in the bucket, text or not, is at most `S3_MAX_FILE_MB`. A smaller text file stays in the space: its git repository, or the database of a space that has none. The database holds text of up to 4 MB, so in such a space a larger text file goes to the bucket too, and a smaller one that is not UTF-8 is refused.
- Without a file storage, files are kept as they always were: in the space, and a file that is not text at most 50 MB. A space kept in the database takes text only.

**What git holds.** One line in place of the file, its address: `hexis-file://<key>?size=…`, with `&version=…` when the bucket keeps versions. Hexis computes no hash of a file it keeps in the bucket; an address written before this release also carries `sha256=…`. It names no bucket and holds no secret. A clone made outside Hexis shows that line. Everybody who reads the file through Hexis (the app, an agent, a download, a page that shows the image) gets the file, under the access rules of its path.

**Earlier versions.** Turn on versioning for the bucket and a file's history shows and opens its earlier versions. Each upload is an object of its own, on the default branch too, and so is a draft's save. Only a save whose bytes Hexis itself writes to the bucket over a file already kept there (an entry of a `.zip` that replaces it) is a new version of the same object, on the default branch. The same bytes saved again are stored again. How long versions are kept is the bucket's own lifecycle rule.

In a bucket without versioning:

- A space kept in the database keeps the current file only, and its history shows no earlier version.
- A space kept in a git repository keeps each saved file as an object of its own and removes none: git's history and the drafts made before a save still name them, as they name every earlier state of a file git holds.

**Example**, for a MinIO or another S3-compatible server:

```
S3_BUCKET=hexis-files
S3_ENDPOINT=https://s3.example.com
S3_ACCESS_KEY_ID=…
S3_SECRET_ACCESS_KEY=…
```

The keys need to put, get, list and delete objects in that bucket and to list its object versions (on AWS, `s3:ListBucketVersions`; the check on save and a permanent delete ask for that list whether or not the bucket keeps versions). With versioning on they also need to read and delete object versions (on AWS, `s3:GetObjectVersion` and `s3:DeleteObjectVersion`). Nothing else.

**Deleting a file permanently.** A normal delete leaves the file's earlier states in the bucket, as git's history and open drafts still name them. Whoever may delete the file can also delete it permanently: in the app, Delete on a file kept in the bucket offers "Delete permanently"; an agent passes `permanently: true` to `delete_file`. Every state and version of that file then leaves the bucket, on every branch, and nothing brings it back. Its entries in the history stay and say the file is no longer available. This works on the default branch only. Listing and deleting versions is used for this and for the check when the settings are saved, which removes its own test object.

**Downloads come from the bucket.** When an agent or an HTML page asks to download a file kept in the bucket (`request_file_download`), it gets a link the bucket itself answers, signed for 15 minutes, so the file is not downloaded through the Hexis server (the server reads only its first bytes, to say what kind of file it is). Such a link answers a `Range` request, so a cut download resumes, and works again until it expires. A file in the bucket asked for by its own path does not count toward the 500 MB limit of one download, which bounds what Hexis itself serves: a folder's zip is packed by Hexis, so the stored files in it count toward it, and the link to such a zip, like every link to bytes Hexis serves, works once. The address in `S3_ENDPOINT` must therefore be one that people's browsers and agents can reach, not one only the server sees. The bucket stays private: without the bucket's keys, only a signed link opens a file.

**The app reads the bucket itself.** Opening a file kept in the bucket, showing it (an image on a page, a PDF) and downloading it in the app use the same kind of link, given once the person's access to the file has been checked and also signed for 15 minutes. The browser gets the bytes from the bucket, so a download of any size does not pass through Hexis. The app gives a stored file of up to 200 MB to its viewer for that kind of file (some stop earlier and say so, a workbook at 25 MB), and shows stored text of up to 25 MB; any other stored file opens as a note with a Download button. An earlier version of a file kept in the bucket, opened from the file's history, is read from the bucket through Hexis and stops at 2,048 MB.

**Uploads go to the bucket too.** Every client uploads the same way: the app's upload button and a drop on a folder, an HTML page's `uploadFile`, and an agent. `request_file_upload` checks the write and answers an upload address; the client reads the addresses of the file's parts (16 MB each) from it and sends each part with `PUT`, then `apply_file_upload` checks that the first bytes are of the kind the extension names (each entry of a `.zip` too) and lands the file. A file kept in the bucket goes to it straight (an S3 multipart upload with signed parts), so a large upload never passes through Hexis or a reverse proxy in front of it. The upload address works for that one upload, for 12 hours or until the file is landed. The address of a part in the bucket lasts at most 1 hour, so a client reads the addresses a page at a time as it sends. An upload not applied within 12 hours is removed.

**The bucket's rules.** A browser sends the parts to the bucket, and reads the files it opens from there, from the app's own address, so the bucket needs a CORS rule for it. Hexis sets two rules itself each time an admin saves the Object storage settings: a CORS rule that lets the app's address (`PUBLIC_FRONTEND_URL`) send `PUT` and `GET` and read `ETag`, and a rule that removes unfinished uploads after one day (on a service that offers lifecycle rules; versitygw does not, and Hexis then drops an unfinished upload itself when its 12 hours are over). Each is kept under an id of this deployment's folder, so other rules of the bucket stay. The keys therefore also need to read and set the bucket's CORS and lifecycle rules (on AWS, `s3:GetBucketCORS`, `s3:PutBucketCORS`, `s3:GetLifecycleConfiguration` and `s3:PutLifecycleConfiguration`). A CORS rule takes a few minutes to spread on some services (about three on Hetzner), so the first upload from a browser works a few minutes after saving. A bucket set only through the `S3_*` variables, or set up before Hexis set these rules, gets them when the settings are next saved in the app; until then uploads from a browser fail, and so does opening a stored file in a viewer.

Things to know:

- With a file storage one file kept in the bucket is at most 100 MB by default. `S3_MAX_FILE_MB`, or "Largest file" on the Object storage screen, changes that, up to 20,480 MB (20 GB). Without a file storage one file is at most 50 MB.
- A `.zip` that an agent or an HTML page uploads lands as its entries, unless the upload asks to keep it as one file (`unzip: false`). It is opened in memory, so this stops at the smaller of `S3_MAX_FILE_MB` and 2,048 MB. When `S3_MAX_FILE_MB` is more than 2,048 MB, a `.zip` above 2,048 MB and within `S3_MAX_FILE_MB` is kept in the bucket as one file and not unpacked, and the answer of `request_file_upload` says so.
- What else still stops at 2,048 MB: a file kept in the space rather than the bucket (a draft with a checkout on the server's disk, a path in no space), and reading a file of the bucket through Hexis itself (`read_file`, a zip of its folder, a copy of it into a space). A larger file is refused there with `stored-file-too-large-to-read`, and is downloaded with the link `request_file_download` gives.
- A deployment keeps its files under a folder of the bucket named after its `TENANT_ID` (`bevel` unless set), so several deployments can share one bucket. Give each its own `TENANT_ID` to tell their files apart. Do not change it once files are kept there: the files saved before would no longer be found. Below that folder a space's files are under its own id, as `<space id>/<file id>/<state id>`.
- Do not remove the bucket setting once files are kept there: their addresses stay in history and in drafts, and the files cannot be read until the setting is back. It does not break the deployment: folders still list, text still opens, and each file that was kept in the bucket says it is not available until the setting is back. A file deleted from the bucket by hand says it is no longer available. A zip of a folder leaves such files out and holds the rest. Removing the setting deletes nothing from the bucket, and a setting given by an `S3_*` variable stays in force until the variable is unset.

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
spec-compliant provider, or configure it on the Deployment page, which shows you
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
  can sign in. You can also set the list in the Deployment page's Single
  sign-on row; that value applies only while the environment variable is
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

Versions before 0.46 wrote the guide into the repository. A copy that still
carries the platform's own header is recognised and never served.

The **Agent guide file** setting that let you give the written guide another
name is gone: the guide is read as `AGENTS.md` on every deployment. A name a
deployment saved earlier is ignored; the first start on this version removes
the copy written under it like any other.

## Configuring by environment instead of the Deployment page

Most values the Deployment page holds have an env var (`OIDC_ISSUER_URL`,
`ALLOWED_EMAIL_DOMAINS`, `KB_SYNC_SECRET`, …). Setting them in the environment
pins them against later change in the UI, which is what you want for a
deployment managed by config-as-code. A space's repository is not one of
them: it is kept with the space.

The folder names are the exception: `KB_KNOWLEDGE_BASE_DIR`,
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
