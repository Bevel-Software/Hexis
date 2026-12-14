# Test report: the first repository is a row (commit dbb02f371)

Branch `test/first-repository-row`, from `origin/feat/spaces-and-nodes` at `dbb02f371`.
The branch head is the commit that adds this report (see `git log -1` on the branch).

## Suites run (Postgres 16 on port 55432, 2 workers)

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| modules/settings/__tests__/repository-source.test.ts (rewritten) | 25 | 0 | 0 |
| modules/settings/__tests__/setup.routes.test.ts (rewritten) | 25 | 0 | 0 |
| modules/settings/__tests__/setup.routes.oidc.test.ts | 42 | 0 | 0 |
| modules/settings/__tests__/setup.routes.sync-status.test.ts | 3 | 0 | 0 |
| modules/settings/__tests__/deployment-settings.service.test.ts | 58 | 0 | 0 |
| modules/settings/__tests__/connection-check, git-root-folders, oidc-check | 63 | 0 | 0 |
| modules/repositories/__tests__/repository.store.pg.test.ts | 14 | 0 | 0 |
| modules/repositories/__tests__/repository-registry.test.ts | 15 | 0 | 0 |
| modules/repositories/__tests__/repository-key.test.ts | 3 | 0 | 0 |
| core/__tests__/first-repository-whole-server.pg.test.ts (new) | 6 | 0 | 0 |
| core/__tests__/two-server-workers.pg.test.ts | 16 | 0 | 0 |
| core/__tests__/spaces-whole-server.pg.test.ts | 15 | 0 | 1 (flaky, below) |
| modules/spaces/__tests__/space-sync.test.ts | 8 | 0 | 0 |
| tenancy/__tests__/static-tenant-source.test.ts | 17 | 0 | 0 |
| Total, last run | 310 | 0 | 1 |

Pins (`it.fails`): none.
Production fixes for the lead to review: none. No production file is changed on this branch.

## What is tested

1. `firstRepositoryFactsFrom`: table of 18 outcomes. Managed (nothing set, a branch only, named managed with and without a branch, named managed beside an address and a token). Token (named; inferred from an address and a token; an address only gives an external row with no token; an unknown mode is inferred; the environment's token and username through `fallback`; stored values win over the fallback). GitHub App (external with the app's address and no token, even when a token is set). Halves: an environment token alone, token without an address, token without a default branch, github-app with no repository, github-app with no branch. Each gives a managed row on `main` and an `ignored` that names the way and what was missing. Also: the token is only in the facts sealed, the app's address is read only in the github-app way, and the five former keys are named.
2. `ensureFirst` on Postgres, a fresh database per test: a managed row for a new deployment; an external row with its sealed token and username; the one-time copy into an external row with no token (only token and username are taken, address and branch stay, a later token is not taken); never over an existing token; never into a managed row; eight callers at once make one row and all get the same answer; eight callers at once with different tokens into a row with no token: one token is copied, and its username comes from the same caller.
3. Registry: `byKey`, `urlOf`, `credentialsOf` for `primary`. Managed gives the folder and no token. External gives the address, the sealed token and the row's username, else the username the address implies (`oauth2` for GitLab). External with no token gets the GitHub connection's credential, or no token when the connection does not reach it. A token in the row wins over the connection. A token the row gains is used through credentials already handed out.
4. Whole server, the token way. The host is a local git server over HTTP (`git http-backend`) that answers 401 to anything but the right Basic username and token, so the start can only clone, and a write can only be pushed, with the row's credential. A `file://` or local path would not have proved this: git sends no credential to one. The stored address is written straight into `deployment_settings`, because the setting validated `https://` and this host is `http://127.0.0.1`. The rest is stored through `DeploymentSettingsService.record`.
   - Stored settings: the row is external with the address, branch and username. `credential_sealed` is set, does not contain the token, and opens to it with the deployment's key. All five stored settings are gone. `credentialsOf('primary')` gives the token and the configured name. The host saw only accepted credentials for `deploy-bot`. Status is `complete: true`. A page written through `write_file` reaches the host. A second start leaves the row equal and logs no warning.
   - Environment (`GIT_MODE`, `KB_REPO_URL`, `GIT_TOKEN`, `GIT_USERNAME`, `DEFAULT_BRANCH`, plus `config.gitToken`): the row is copied, and the warning names all five keys and does not contain the token. That warning already appears at the copying start. A later start with the variables changed (another token, username, address and branch) leaves the row equal. The warning is logged again, and the registry still gives the first token and username.
   - Upgrade: an external row with no token takes the stored token once, and the stored settings are cleared.
   - GitHub App way, services only (the server's boot would go to github.com): an external row `https://github.com/acme/kb.git` with no token and no username. Former stored settings are cleared, including a stray stored `gitToken`. With no connection, `credentialsOf('primary').token()` is null.
   - Token way with no default branch: a managed row on `main`, a warning with "without a default branch" and no token in it, status complete, `urlOf` is `<backups>/managed-repository/primary/knowledge-base.git`.
   - New deployment: a managed row on `main`, no warning, `complete: true`, the host never contacted.
5. Setup routes. Status: complete once the phase ran; shut and classified (`kbInit`, no raw text) on a start failure; shut while another worker runs the phase; a non-admin gets only `{complete, isAdmin}`; none of the five former keys is listed, even when the environment sets them; no secret is returned. Save: folder names (200, `restartRequired: true`), colliding names (400, nothing stored), a sign-in the provider accepts, admins only, non-strings refused, old `confirmRepositoryChange`/`seenOpenChangeRequests` fields ignored. `/setup/test-connection` answers 404. One save at a time: in one process, after a failed save, and across two server-workers with the `setupSave` lock. `isComplete(kb)` takes only the context.

What `POST /api/setup/settings` answers for a former key: `400 {"error":"Some settings need fixing.","problems":{"<key>":"Unknown setting."}}`. Nothing is stored. A batch that also carries a valid key is refused whole. It answers the same when the environment sets the key, without naming the variable.

## Existing tests changed or deleted

- Deleted, their whole subject gone: `setup.routes.git-mode`, `setup.routes.repository-change`, `setup.routes.github-app` (choosing the way and repository through setup), `setup.routes.managed-phase` (the save that chose a managed repository), `setup.routes.layout-phase` (the completing save ran the phase under the folder names), `setup.routes.boot-failure` (its still-valid parts, the gate and the save turn across workers, are ported into `setup.routes.test.ts`). In `two-server-workers.pg.test.ts`, the test "the way of having the repository put in effect through one is in effect on the other" (`repositorySource` is gone).
- Rewritten: `repository-source.test.ts` (the `ManagedRepository` tests in it are kept unchanged), `setup.routes.test.ts`.
- Adapted: `setup.routes.oidc` and `setup.routes.sync-status` take the new signature. `deployment-settings.service.test.ts` saves the former keys with `by: 'deployment'` where a test is about storage mechanics; the secret-on-screen and blank tests use the SSO keys; `defaultBranch` is no longer on the screen. `repository.store.pg.test.ts`: "writes the facts over the row on every call" is replaced, since that is no longer the rule. `repository-registry.test.ts`: `byKey('primary')` answers the row. `space-sync.test.ts`: the fixture has `username`.
- Frontend setup-screen tests: left alone, as asked.

## Item 5: what still reads the former settings

- `grep -rnE "resolve\('(gitMode|kbRepoUrl|gitToken|gitUsername|defaultBranch)'\)" packages/core-backend/src --include=*.ts | grep -v __tests__` finds only a COMMENT, at `modules/settings/deployment-settings.service.ts:978` ("the git runner's credentials read `resolve('gitToken')` on every call"). That is stale: git reads the row through the registry now. Apart from that, only `repository-source.ts` reads them (the one-time read). `connection-check.ts` still uses `'kbRepoUrl'`/`'gitToken'` as field labels in its answers; it reads no setting.
- Enterprise tenants (`tenancy/static-tenant-source.ts`): a tenant record's `kbRepoUrl`, `gitToken`, `gitUsername` and `defaultBranch` become `KB_REPO_URL`, `GIT_TOKEN`, `GIT_USERNAME` and `DEFAULT_BRANCH` in the `settingsEnv` it builds, and also `config.gitToken`/`config.gitUsername`. So YES, they reach the copy, the same way a single-tenant deployment's variables do (tested in `static-tenant-source.test.ts`). The consequences for the lead:
  1. A record with no `defaultBranch` gets a managed row on `main`, and its `kbRepoUrl`/`gitToken` are ignored (with a warning). `TenantRecord.defaultBranch`'s doc comment ("absent, the tenant's admin enters it on the setup screen") is stale: there is no such field any more.
  2. Every start of such a tenant logs the "still sets" warning. The only way to remove it is to edit the tenants file.
  3. A token rotated in the tenants file after the first start is never taken, because the row already has one. Rotation has to go through the space's settings.
  4. `gitUsername` defaults to `x-access-token` both in the tenant path (`DEFAULT_GIT_USERNAME`) and in single-tenant `core-config.ts` (`GIT_USERNAME || 'x-access-token'`). `fallback.username` is therefore never empty, and every copied token row gets the username `x-access-token`, even on GitLab or Bitbucket, where `gitUsernameForUrl` would have answered `oauth2` / `x-token-auth`. Run-time behaviour is the same as before the commit (the old code fell back the same way), but it is now frozen into the row, while the brief says "the username when one was set". Not pinned (the intent is unclear); the current behaviour is asserted in `static-tenant-source.test.ts` so a change shows.

## Other observations (not pinned)

- A deployment from before rows that kept its own repository, has no `gitMode` stored and has a stray `GIT_TOKEN`/`GITHUB_TOKEN`/`GH_TOKEN` in its environment is inferred as `token` without an address. It gets a managed row on `main` with a warning, even when its stored `defaultBranch` named another branch. This follows the stated rules ("a token means token"; half-named means managed on `main`), but such a deployment would come up on `main` instead of its branch.
- `core/__tests__/spaces-whole-server.pg.test.ts` > "access.md written from the rules through the whole server > commits a generated access.md after a grant through set_access, and nothing more when written again" is flaky: it failed 2 of 3 runs, with "expected 6 to be 4" and "expected 6 to be 5" at line 765 (commit count after two syncs). It passed once. I did not establish whether it is flaky before this commit; it is timing-sensitive (fixed sleeps of 8 s and 5 s).
- Test files are excluded from `tsc` (`tsconfig.json` excludes `__tests__`). A check with them included found 53 errors. The feature-related ones are fixed: `two-server-workers` (`repositorySource`) and `space-sync` (`username`). The rest are in unrelated test files and were not checked against the base.

## Not run

- The GitHub App way through the whole server's boot and git: it needs github.com and a real installation. The row, the clearing and the registry's use of the connection are tested; the real connection's credential for `primary` is not.
- Frontend tests.
