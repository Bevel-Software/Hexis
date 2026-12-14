# Where content is kept

Content in Hexis lives in **spaces**. Each space holds knowledge, or skills
and tools. When you make a space you choose where its content is kept:

| Way | What you enter | When to choose it |
| --- | --- | --- |
| **Kept by Hexis** | Nothing | You want to start now, or have no git host |
| **Mirror a git repository** | A repository picked from your GitHub organisation, or an address and an access token | The content is, or should be, in a repository of yours |

Readers and agents see no difference between the two. You can change a
space from one to the other later, in the space's settings.

A deployment has nothing to set up first. It starts with no space, and its
first step is to make one.

## Kept by Hexis

The deployment keeps the space's repository itself, on its own storage.
There is nothing to connect.

These repositories are stored in the deployment's **backups** volume, under
`managed-repository/` and `managed-repositories/`. Backing that volume up
backs them up, and losing it loses them. The shipped compose files all give
backups a volume of its own.

They are not reachable from outside Hexis in this release.

## Mirror a git repository

The space shows a repository on a git host, or one folder of it. One
repository can feed several spaces, one per folder. Every change made in
Hexis is a commit pushed to that repository, and changes made there show up
in Hexis.

Any git host that serves https works: GitHub, GitLab, Bitbucket, Azure
DevOps or your own. Enter the repository's address and a token with read
and write access. The token is stored encrypted with the space's
repository, and is replaced in the space's settings.

On GitHub you can skip the token and use the deployment's GitHub
connection.

## The GitHub connection

Optional. It lets a space be made from a repository on GitHub without
creating a token. The deployment gets a GitHub App: an identity of its own
on GitHub, which you install on the repositories it may reach. GitHub
issues the deployment a token that lasts an hour, and the deployment asks
for a new one as it needs it.

An admin sets it up on the **Deployment** page, in the **GitHub
connection** row. Two steps, each offered once the one before is done:

1. **Create the GitHub App.** One press. GitHub asks you to confirm and
   creates an app that belongs to you, or to your organisation if you named
   one.
2. **Install it.** On GitHub, choose the account or organisation and the
   repositories the app may reach.

After that, the **New space** dialog lists the connected organisation's
repositories to pick from.

### Which repositories are offered

The ones the app reaches **that the admin who connected it can write to**,
as they were when last read. A repository the app reaches and that person
cannot write to is not offered.

Two buttons in the row keep this in step with GitHub:

- **Change repositories on GitHub** opens the app's settings on GitHub in
  another tab, where you choose which repositories it reaches. Save there,
  then come back to the tab Hexis is in.
- **Read them again** reads again what can be connected. It sends you to
  GitHub to sign in and straight back. Press it after changing repositories
  on GitHub, or after your own access changed: GitHub does not tell Hexis
  about either.

If an owner of your organisation approved the app after you asked for it,
press **Already installed? Check again**.

### Your deployment must be reachable by your browser

GitHub sends your browser back to the deployment twice, at
`<PUBLIC_BACKEND_URL>/api/setup/github-app/…`. The deployment does not have
to be reachable from the internet, only from the browser you are using.

### Supplying your own GitHub App

Whoever operates the deployment can register the app themselves and supply
it through the environment, in place of the one the Deployment page
creates. Set all five of `GITHUB_APP_ID`, `GITHUB_APP_SLUG`,
`GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_CLIENT_ID` and
`GITHUB_APP_CLIENT_SECRET`. The app needs:

- Repository permissions: **Contents** read and write, **Pull requests**
  read and write, **Metadata** read.
- Callback URL: `<PUBLIC_BACKEND_URL>/api/setup/github-app/callback`.
- **Request user authorization (OAuth) during installation**: on.

That last setting is required. It is how the deployment learns which
repositories of the installation your own GitHub account can write to.

An installation supplied through `GITHUB_APP_INSTALLATION_ID` is the
operator's statement about their own deployment: everything it reaches can
be connected.

## A deployment from before spaces

A deployment that was set up with one repository keeps it. At the first
start on this version, that repository's address and token are copied from
the settings and the environment into the database, once. After that they
are changed in the space's settings.

`GIT_MODE`, `KB_REPO_URL`, `GIT_TOKEN`, `GIT_USERNAME`, `DEFAULT_BRANCH`
and `GITHUB_APP_REPOSITORY` are no longer read after that start. The server
log names the ones still set, so you can remove them. See
[UPGRADING.md](../UPGRADING.md).
