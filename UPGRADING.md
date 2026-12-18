# Upgrading and backups

## Upgrading

Pin the version you run in `.env` (`HEXIS_VERSION=0.15.1`) — left unset it
tracks `latest`, and an unplanned `pull` becomes an unplanned upgrade.

The app tells you when it's time: admins see an in-app banner when a newer
release is published, linking to its release notes (set `UPDATE_CHECK=false`
to disable the check — e.g. on air-gapped deployments).

To upgrade, read the
[release notes](https://github.com/Bevel-Software/Hexis/releases) for the
target version first, then:

1. Edit `HEXIS_VERSION` in `.env` to the new version.
2. `docker compose pull app`
3. `docker compose up -d`

Since 0.21.0 every compose file in this repository sets `pull_policy: always`
on the app, so `docker compose up` fetches the image the tag currently names
instead of reusing whatever the host pulled last; if you copied an older
compose file, take the release's.

Database migrations run automatically while the app boots — no manual
steps, but the first start after an upgrade can take a little longer.

### Before you upgrade to spaces (1.0.0)

- **Back up the database and the backups volume first** (see
  [Backups](#backups)). This release moves the content into the database and
  commits to your repository once. There is no way back to an older version
  without that backup: to go back, stop the new version, restore both, and
  only then start the older one.
- **Stop the old version before the new one starts.** The old version cannot
  save a file against the new database: a rolling update, which keeps the
  old container running until the new one is healthy, makes every save on it
  fail. The normal `docker compose pull app && up -d` flow already replaces
  the container.
- **Answer the open requests to join a plugin.** Requests that are still
  waiting are removed by the upgrade, and so are the access level and the
  note on an access request made through a change request. The change
  request itself stays. Whoever still needs access asks again.
- **A GitHub App you connected earlier needs one more permission.** In the
  App's settings on GitHub, set *Pull requests* to *Read and write*, and
  accept the new permission where the App is installed. Without it, Hexis
  cannot mirror a change request as a pull request on GitHub. An App
  made from the Deployment page after the upgrade has it.

### What spaces keep in the database is encrypted (1.0.0)

Content moves into the database with this release, and it is encrypted there
with the key derived from `SECRETS_ENC_KEY`, as names and addresses already
are: the text it holds of pages and files, its earlier versions, changes
waiting to be committed, the members of roles and groups, and the people
named in access rules and access requests. The git repositories on the
backups volume are not encrypted by this.

- **Keep a copy of `SECRETS_ENC_KEY`, and not beside the backups.** (For a
  tenant of a multi-tenant deployment: `TENANT_MASTER_KEY` and the tenant's
  slug, which its key is derived from.) Without it a database backup gives
  back no page text; whoever has both can read everything. Content in a
  space with a repository is in git too; a personal space is in the database
  only.
- **The database takes more room**, about a third more than the text itself,
  and encrypted text does not compress.
- **Names of places are not encrypted**, as before: file paths, branch names,
  and the names of spaces, roles and groups. None of them holds a person's
  name unless somebody typed it there: a personal space is stored and
  addressed as `Personal Knowledge <code>` or `Personal Skills and Tools
  <code>`, and the app shows it under its owner's name, read from their
  account.
- **Erasing an account** also takes the person out of the earlier versions of
  roles and groups.

### No repository is the default one (1.0.0)

A deployment set up before spaces has one repository that everything used
to fall back on. It is now a repository like any other.

- **One repository:** nothing changes. An agent call that names `main` and
  no file still runs on that repository.
- **Several repositories:** an agent call that names a branch but neither a
  file nor a space (listing or creating a branch, opening a change request)
  no longer lands in the oldest repository. It must name its `space`.
- **Personal folders:** `POST /api/plugins/personal` and
  `POST /api/knowledge/personal` are removed. A person's own pages, skills
  and tools are in their personal spaces. Only they can open one, until they
  share it. Erasing the account removes it, shared or not.
- **Old versions:** earlier versions and deleted files of spaces kept in the
  database are removed after 365 days. Set `VERSION_RETENTION_DAYS` to
  change that; `0` keeps them for ever.

### The start no longer maintains a repository (1.0.0)

You can upgrade from any earlier release. At its first start on this release
a deployment's repository is brought to the current layout once, as earlier
releases did at every start: `Groups/` becomes `Plugins/`, each plugin folder
gets its `plugin.json`, and personal plugins move to `Plugins/personal/`.
After that first start the layout is not checked again.

The first start on this release also commits to the repository, once, as
`Bevel Workflow`:

- Each Markdown page that has no id gets one, as an `id:` line at its top.
  The rest of the page is unchanged. One commit per page.
- Each `access.md` is rewritten as a copy of the access settings, which now
  live in the database. Edits made to an `access.md` by hand are no longer
  read.

Expect a number of small commits after the upgrade. A later start adds none.

Apart from that, the start no longer writes files into a repository:

- No `.bevelignore`, `.gitignore` or `access.md` is added at its root. An
  empty repository gets one empty commit, so its default branch exists.
- `KB_TEMPLATE_DIR` is no longer read. Remove it from your `.env`.

### The repository moves from the settings into its space (1.0.0)

Content lives in spaces now, and a repository belongs to its space. A
deployment that was set up with one repository keeps it, with no step for
you to take:

- At the first start, the repository's address, token and default branch
  are copied from the settings and the environment into the database, once.
- After that, `GIT_MODE`, `KB_REPO_URL`, `GIT_TOKEN`, `GIT_USERNAME`,
  `DEFAULT_BRANCH` and `GITHUB_APP_REPOSITORY` are no longer read. The
  server log names the ones your environment still sets. Remove them once
  the first start has gone well. **Keep them for that first start**: without
  them the deployment cannot find its repository and starts as a new one,
  with no space and no content.
- To change the token or the address later, open the space's settings.
  Changing the variable has no effect.
- A multi-tenant deployment: the same holds per tenant, for `kbRepoUrl`,
  `gitToken`, `gitUsername` and `defaultBranch` in its record.

The setup screen at first sign-in is gone. A new deployment starts with no
space and no repository, and an admin makes the first space in the app; each
space brings its own repository. Single sign-on, the
folder names of an older deployment, the hook secret and the GitHub
connection are on the admin's **Deployment** page.

If you copied a compose file from an earlier release, take this release's:
it still passes the variables above through, which the first start needs.

### Agent changes are reviewed on drafts only (1.0.0)

The panel that lists what an agent changed, with accept and revert, works on
a draft. On a default branch a change is live at once and there is nothing to
review; the panel stays empty there. Earlier releases kept a copy of every
page of each branch under the backups volume to compare against. Those copies
are no longer read or written.

### A change that cannot be merged becomes a change request (1.0.0)

When a change saved in Hexis and a change on the git host touch the same
file and cannot be merged, the branch keeps the host's version. The Hexis
change is put on a draft, and a change request into the default branch is
opened as its author, where the conflict is resolved. Nobody is notified:
look for it in the list of change requests. The server log names it too.

### Ignore rules start at a space's root (1.0.0)

A `.bevelignore` applies from the folder it is in, down. The first one that
counts is at the root of a space. A `.bevelignore` above the spaces, such as
the one earlier releases kept at the root of the repository, is no longer
read, written or repaired; it stays in the repository as it is.

If you added rules of your own to the root file, copy them into a
`.bevelignore` at the root of each space they should hide files in. A space
that is the whole repository keeps its root file as before.

### A draft has no working copy on disk (1.0.0)

A draft is read from the repository, and a change to it is saved in the
database until it is committed. Earlier releases also kept one working copy
on disk for each draft someone had opened.

The first start removes those working copies. Before one goes, a file in it
that was never committed is committed, and a commit the git host does not
have is pushed to the draft's branch. Files that git ignores are removed
with it.

A working copy that cannot be pushed (the host refused it or could not be
reached) stays on disk, the log names the draft, and each later start tries
again. Until it succeeds the draft shows without those changes.

`KB_REMOVE_DRAFT_CHECKOUTS` is no longer read. Remove it from your `.env`.

### One queue of changes (1.0.0)

Every change is written to the database and then committed to git from one
queue. The separate queue of commits that earlier releases kept for saves
(`pending_commits`) is removed.

- A file an earlier release had saved and not committed yet is committed at
  the first start, by the platform, with the message "Keep the changes saved
  before the upgrade".
- `merge_branch` and `update_branch` no longer answer `pending-commits`.
  What waits on a branch is committed before the merge.
- `/api/ready` reports the new queue under `commitQueue`: how long the oldest
  change of a default branch has waited for its commit.
- Nothing retries a save in the background or hands it to an agent any more.
  A change that cannot be committed stays in the queue, is tried again every
  minute, and is named in the log.

### The description for agents moves out of the repository (1.0.0)

What an admin tells every connected agent about the deployment was kept in
`mcp-description.md` at the root of the repository. It is kept in the
database now, and edited where it always was: on the **External agent
access** page, under "What agents are told".

At the first start the file's text is copied over, once. After that the
file is no longer read: editing it in git changes nothing, and you can
delete it.

### Staged files move to the backups volume (1.0.0)

Chat attachments and saved tool results belong to the person who staged
them, not to a branch. They are kept in `staged-files/` on the **backups**
volume now, one folder per person, and an hourly job still removes each
within seven days.

Files staged before the upgrade are not carried over: the `tmp/` folders
inside the workspace directories are removed at the first start. A
conversation that refers to a file staged earlier (`__tmp__/…`) has to
attach it again.

### A git lock file left by a stopped server is removed (0.46+)

From 0.46 a lock file git left in a branch's working copy when the server
was stopped mid-write (`index.lock`) is removed by the next write to that
branch, instead of making every write to it fail until someone deletes it.
Each git command the server runs there now holds a lock on the working copy
(`flock`, part of util-linux, which the image ships) for as long as it runs,
and the file is removed only while none does.

- **Stop the old version before the new one starts.** A version before 0.46
  runs git without that lock. Left running beside 0.46 — a deployer that
  starts the new container, waits for it to be healthy and only then stops
  the old one (a rolling update) — its git can be writing a lock file that
  0.46 takes for a leftover and removes, which can damage that branch's
  working copy. The normal `docker compose pull app && up -d` flow already
  replaces the container. Turn rolling updates off for this one release, or
  stop the app first. The same holds for rolling back to a version before
  0.46. Later upgrades need nothing of the kind.
- **Every container that mounts the volumes runs on one host**, as the
  shipped compose files have it. The lock does not reach a container on
  another machine that shares the volume over a file system that does not
  pass locks between machines.

### Personal plugins move to `Plugins/personal/` (0.46+)

The first start of 0.46 moves every personal plugin from
`<plugins root>/personal-<id>/` to `<plugins root>/personal/<email part>-<id>/`,
in one commit per branch, drafts included. The move changes nothing but the
path: identifier, display name, skills, tools and access file go with the
folder as they are. (A separate start-up step, the one that keeps personal
spaces closed, then adds `deny everyone` to the read rules of any personal
folder seeded before that denial existed, as it already did at the old path.)
Links people saved to the old paths stop working.

A folder that cannot move stays where it is and keeps working there; the boot
log's `personal-plugins-layout: partial` line names each one and why. The usual
reason is a plugin or other content already at `<plugins root>/personal/`:
rename it, and the next start moves the rest.

### The `spills` volume is no longer used (0.44+)

Until 0.43 a tool result too large to return was saved in a folder of its own
(`tool-chain-spills`, the `spills` volume), where anyone holding its
reference could read it. From 0.44 it is saved in the calling account's own
folder of the workspace's `tmp/`, on the `workspaces` volume: only that
account reads it back, and an hourly job removes it within seven days.

Nothing reads the old folder any more, and nothing empties it. After
upgrading, take the `spills` mount out of your compose file if you copied an
older one, and delete the volume (`docker volume rm <project>_spills`) or the
folder (`tool-chain-spills` beside the workspaces root, or wherever the
retired `SPILL_ROOT` setting pointed before the upgrade). A reference handed
out before the upgrade no longer resolves.

### Several server-workers (0.43+)

From 0.43 one container can run several server processes behind its one port
(`SERVER_WORKERS`, see
[docs/configuration.md](docs/configuration.md#several-server-workers)). The
default is one, and a deployment that does not set the variable runs as
before. Nothing in your `.env` has to change.

What to expect at this upgrade:

- **One new table.** The migration adds `shared_state`, where the workers
  keep what they must agree on (sign-in attempts, upload and download links).
  It holds nothing that needs a backup of its own.
- **The container's main process is a supervisor** when `SERVER_WORKERS` is
  above one. It starts the workers, restarts one that crashes, and exits if
  they keep failing at start. `docker compose stop` works as before.
- **If you copied a compose file**, add `SERVER_WORKERS` and `DB_POOL_MAX` to
  the app's `environment:` list, or take the release's file: a variable that
  is not listed there does not reach the container.
- **Rolling back** is as for any release that ran a migration: restore the
  database backup you took before upgrading, then start the older release.
  Unset `SERVER_WORKERS` first; an older release does not know it.

### A change request's body is its description (0.32+)

From 0.32 a change request's stored body is exactly its description. Until
now the app appended an "Affected owners" block (the eligible approvers at
the moment of opening) to every request, and kept an access request's level
and note in hidden markers inside its text. The first start on this release
rewrites every stored request once: the level and the note move to columns
of their own, the generated block and the markers are removed, and the
description is kept as it was written. The log says how many were moved, and
the pass records itself in the new `data_migrations` table so it never runs
twice. Nothing in the compose files changes.

Two things to know:

- **Stop the old version before the new one starts.** The rewrite runs once.
  A deployer that starts the new container, waits for it to be healthy and
  only then stops the old one (a rolling update) leaves the old version
  opening requests in the old shape after the rewrite, and those are never
  rewritten: their descriptions keep the generated block. Turn rolling
  updates off for this release, or stop the app first — as the 0.24
  upgrade required.
- **Change-request comments are gone.** No screen ever showed one, so
  anything posted through the API or an agent tool was invisible; the routes,
  the `post_change_request_comment` and `list_change_request_comments` tools
  and the `pr_comments` table are removed. A request's title and description
  can be edited in place instead, in the app and with `update_change_request`.

### Branch workspaces are worktrees of one repository (0.30+)

From 0.30 a deployment holds ONE git repository per knowledge base, on the
**backups** volume (`.kb-repository/`), and every branch's working copy on
the **workspaces** volume is a `git worktree` of it. Opening a branch copies
no history any more. Nothing changes in the compose files: both volumes are
already mounted.

What to expect at this upgrade:

- **The first start takes longer.** The boot converts every full clone the
  previous release left on the workspaces volume into a worktree, one at a
  time, then runs git's automatic garbage collection on the repository once
  (which packs it when git finds enough to pack). Each clone's branch tip, its
  commits not yet pushed, its stash and the files git ignores are carried
  over before the clone is removed. The log says how many were converted. A
  clone with uncommitted changes, or one git cannot read, is left as it is
  and keeps working as a clone; the log names its branch, and the next start
  tries again.
- **Keep the backups volume.** It now holds every commit not yet pushed to
  your remote. A redeploy that drops it while keeping the workspaces volume
  recreates the working copies from the remote, without those commits.
- **Rolling back** to a release before 0.30 needs the workspaces volume
  cleared first (`docker compose down`, then `docker volume rm
  <project>_workspaces`, then start the older release): that release does not
  recognise a worktree. The commits not yet pushed stay in the repository on
  the backups volume, which the rollback leaves in place. A clone the
  conversion left as it was keeps its own unpushed commits on the workspaces
  volume, so archive that volume before clearing it if the log reported any.
- The in-app agent's `execute_command` tool is gone: an agent that calls it
  by name is told the tool is unknown. Every git operation an agent needs is
  a platform tool.

### The knowledge-base layout is no longer read from the environment

`KB_KNOWLEDGE_BASE_DIR`, `KB_SKILLS_DIR` and `KB_PLUGINS_DIR` are retired: the
three root folder names, and the agent guide's file name beside them, are
entered on the Deployment page.

Nothing changes for most deployments: on the first start, each of the three
still set in your environment is imported once into its saved setting and the
log names the variable to delete. A value that is not a usable folder name is
not imported — the start warns and falls back to the default name for that
root, so check the log once after upgrading. Delete the variables from your
`.env` at your
convenience.

One deployment shape does change at the upgrade. Where a value is ALREADY saved
from the app and the variable is still set to something else, the two disagreed
— and until this release the variable won. From now on the saved value wins,
the start warns that the variable is ignored, and those names take effect at
that boot. The import only runs where nothing is saved, so editing `.env`
cannot hand precedence back: if the variable's names are the ones you want,
enter them on the Deployment settings page.

A plugin is named by its manifest: the `name` in `plugin.json` is what the
marketplace publishes, what the plugin's page address uses, and what grants
spell (`plugin/<name>/read`). The manifests the maintenance phase writes name
each folder in slug form (`Sales Team` → `sales-team`), and grants written
before this release already resolved through that slug, so they keep working.
If you wrote a manifest by hand whose `name` differs from the folder's slug,
grants that spelled the folder no longer name that plugin: open the plugin's
page and rename its identifier to the slug the grants use, or respell the
grants. The folder name (or the manifest's `displayName`) stays the label
people see, so nothing is relabelled.

**Downgrading is not supported** once a version's migrations have run: an
older app cannot read a newer database. To go back, restore the backup you
took before upgrading.

### Personal data in the database is encrypted (0.24+)

From 0.24, personal data in the database — emails, display names, avatar
URLs, change-request and review text, and the error messages of merges,
queued commits and plugin join requests, including every copy of a name or
email kept beside an approval, comment, lock or merge — is encrypted with a
key derived from `SECRETS_ENC_KEY`, in addition to the secrets vault it
already sealed. The first boot after the upgrade rewrites existing rows
automatically.

What is not encrypted is what names a place in the repository rather than a
person: branch names and file paths. A draft branch is usually named after
its author (`ada.lovelace/pricing-page`) and a personal folder after its
owner, so those still say who worked where. They are in the repository's own
history too, which this does not change.

Two things are different about this upgrade:

- **Stop the old version before the new one starts.** The normal
  `docker compose pull app && up -d` flow already replaces the container. A
  deployer that starts the new container, waits for it to be healthy and only
  then stops the old one (a rolling update) leaves the old version running on
  a sealed database: it reads names and addresses as ciphertext, so a save it
  accepts in that window can be committed to the knowledge base's git history
  with `pii:v1:…` as its author, and every first sign-in it handles fails.
  Turn rolling updates off for this one release, or stop the app first.
- **There is no way back without a backup.** An older version reads every
  name and address as ciphertext, so a downgrade after the first start means
  restoring the database as it was before. Take a database backup first.

That first start also removes two kinds of data, which is one more reason
for the backup:

- **Duplicate approvals and join requests.** Addresses are compared without
  regard to case or surrounding whitespace from now on. Where one change
  request holds two approvals of the same file at the same version from
  `Ada@example.com` and `ada@example.com`, they are one person's approval
  recorded twice: the earlier row is kept and the later one deleted. The same
  goes for two requests to join one plugin. If your deployment really has two
  people whose addresses differ only in case, give one of them another
  address before upgrading.
- **The name on a refused apply recorded before this release.** A change
  request that could not be applied shows who tried. Older versions kept that
  name without the address it belongs to, so it could not be found again when
  the person's account is erased. The name is taken off those refusals; the
  refusal, its reason and its time stay.

That first start refuses to come up in two cases, and says which:

- Two accounts share one address up to case and whitespace
  (`Alice@example.com` and `alice@example.com` could both exist before).
  The log names the conflicting user ids; merge or delete the duplicates,
  then start again.
- `SECRETS_ENC_KEY` is not a clean hex or base64 spelling of its key: it
  holds a character the encoding does not have, padding where none belongs,
  or bits its last character should not carry. Such a value used to be
  accepted with the odd part skipped, and the key in use is what it decoded
  to. The refusal gives a one-line command that prints that same key spelled
  properly; set the variable to what it prints, and nothing sealed is lost.

And every start after it refuses in one more:

- A sealed row does not open with the configured key. Changing
  `SECRETS_ENC_KEY` is no longer a configuration change but a re-keying of
  the database, and a start under a different key stops instead of locking
  everyone out. Restore the key that sealed the data. The first start has
  nothing sealed to check the key against, which is why this one begins with
  the second.

A process that serves several knowledge bases (`TENANTS_FILE`) seals each
tenant's rows with that tenant's own key, the one derived for it from
`TENANT_MASTER_KEY` that already seals its stored credentials. Nothing new
to set, and a tenant that leaves takes a dump its one key opens
(docs/multi-tenant.md).

What it changes for operations:

- **Losing `SECRETS_ENC_KEY` now loses this data too**, not just stored
  credentials. Keep a copy of the key somewhere safe *outside* the server —
  a database backup can only be read back with the key that was in `.env`
  when it was taken.
- Database dumps contain ciphertext for these columns; ad-hoc SQL against
  them (looking up a user by email in `psql`, say) no longer works — use
  the app or its API instead.

## Backups

Everything that matters lives in Postgres and the named Docker volumes; the
knowledge-base content itself is additionally safe in your git remote — the
deployment only holds working copies of it.

Back up the database before every upgrade (with the default credentials):

```sh
docker compose exec db pg_dump -U bevel bevel > backup.sql
```

The volumes, and what each holds:

- **pgdata** — the Postgres data itself (what `backup.sql` above captures).
- **workspaces** — per-branch working copies of the knowledge base (each a
  git worktree of the repository below), plus scratch files. The copies are
  recreated from the shared repository (which fetches from your git remote);
  knowledge-base edits not yet committed (a write reaches disk before the
  commit worker commits it) and scratch files live only in this volume.
- **backups** — the change-review backup ledger, and the git repositories
  (`.kb-repositories/<key>/`, one per repository) that every branch's working
  copy is a worktree of. A repository kept in `.kb-repository/` by an earlier
  release is moved to `.kb-repositories/primary/` at the first start. It
  holds commits that have not been pushed yet, so keep
  this volume with the workspaces volume: a redeploy that loses it while
  keeping the workspaces recreates the working copies from the remote.

The database dump is the backup that matters. Everything that was pushed
is in your git remote, so workspace copies re-clone. What
was NOT pushed yet — every local commit not on the remote, whether its push
failed or is still pending — lives only in
the repository on the **backups** volume (with the change-review ledger), so
archive that volume too if you want those back; a restore without it starts
from what the remote holds. (A full clone the 0.30 conversion left as it was
keeps its own unpushed commits on the **workspaces** volume instead; archive
that one too while the start log still names such a clone.) Archive volumes
while the app is stopped:

```sh
docker compose down
docker run --rm -v hexis_backups:/v -v "$PWD":/out alpine tar czf /out/backups-volume.tgz -C /v .
```

(`hexis_backups` = `<project>_backups`; `docker volume ls` shows the exact
names. The same line works for any of the volumes.)

(The `https` profile adds **caddy_data** / **caddy_config** — TLS
certificates. Keep them too: Let's Encrypt rate-limits re-issuance.)

To restore on a fresh server:

1. Start only the database: `docker compose up -d db`, then feed it the dump:
   `docker compose exec -T db psql -U bevel bevel < backup.sql`
2. If you archived the backups volume, put it back BEFORE the app first
   starts, so the repository with the unpushed commits is there when the
   working copies are made:
   `docker run --rm -v hexis_backups:/v -v "$PWD":/in alpine tar xzf /in/backups-volume.tgz -C /v`
   (restore the workspaces volume the same way, from its own archive, for
   edits that were not yet committed).
3. Start the rest with the same `.env` (same secrets — they decrypt what the
   database holds): `docker compose up -d`
4. Otherwise the knowledge base is fetched from your git remote on first use.
