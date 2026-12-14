# Test report: the Deployment page (commit 4b36db4f2, plan decision D114)

Branch `test/deployment-page`, cut from `feat/spaces-and-nodes` at `4b36db4f2`. `bdcbc38d1` (backend only) was merged in at `d71e16bf9`. The branch head is the commit that adds this report; see `git log -1 origin/test/deployment-page`.

## Result

- `pnpm exec tsc --noEmit -p .` in `packages/core-frontend`: clean (0 errors).
- `pnpm exec eslint` on every test file touched, plus `SetupScreen.tsx`: clean.
- No pins (`it.fails`): none were needed.
- 2 production fixes, listed below for review.

| Suite | Passed | Pinned | Failed |
|---|---|---|---|
| core-frontend `modules/setup/__tests__/setup.test.tsx` (rewritten) | 30 | 0 | 0 |
| core-frontend `modules/setup/__tests__/setup.oidc.test.tsx` | 23 | 0 | 0 |
| core-frontend `modules/setup/__tests__/setup.github.test.tsx` (rewritten around `GitHubConnectionRow`) | 39 | 0 | 0 |
| core-frontend `modules/setup/__tests__/setup.deployment-rows.test.tsx` | 29 | 0 | 0 |
| core-frontend `modules/setup/__tests__/row-status.test.ts` | 8 | 0 | 0 |
| core-frontend `modules/setup/__tests__/useSetupStatus.test.tsx` (unchanged, run as a check) | 6 | 0 | 0 |
| core-frontend `modules/settings/components/__tests__/MarketplaceSection.test.tsx` | 9 | 0 | 0 |
| core-frontend `modules/settings/components/__tests__/DeploymentPage.test.tsx` | 12 | 0 | 0 |
| core-frontend `modules/settings/components/__tests__/DeploymentPage.rows.test.tsx` | 2 | 0 | 0 |
| core-frontend `core/__tests__/CoreAppShell.root-claims.test.tsx` (unchanged, renders `SetupGate`) | 29 | 0 | 0 |
| **core-frontend, 10 suites** | **187** | **0** | **0** |
| core-backend `modules/settings/__tests__/repository-source.test.ts` | 29 | 0 | 0 |
| core-backend `tenancy/__tests__/static-tenant-source.test.ts` | 18 | 0 | 0 |
| **core-backend, 2 suites** | **47** | **0** | **0** |

All runs used `--maxWorkers=2`, with no full package run.

## What changed in the tests

- `__tests__/save-button.ts` (shared helper): the default row is now "Folders and updates", and the "Save and continue" fallback is removed.
- `setup.test.tsx`:
  - Removed: everything about the first-run form, the connection test, the repository fields, branch and folder suggestions, the token username guess, the "still needs" and restart banners, and "Retry initialization".
  - `SetupGate` cases (53a05f5cb):
    - lets the app through when the start is complete or the status call failed, and says nothing ("Loading…") before the answer;
    - "Starting up" for a non-admin, with no cause even if one is sent;
    - "Starting up" for an admin while a start runs;
    - "This deployment could not start", with the cause in an alert, and "Check again" re-reads the status and lets the person in;
    - never renders a form, a field or a Save.
  - Kept and adapted for the per-row form: one form per row, the order of the rows, a row's Save sends only that row, the Save bar's Saved / Restart / failed states, a refused value said in `row-problems-<row>` with the field marked, Advanced opening for a problem inside it, the leftover-branch checkbox, secrets and settings set by the environment, the redirect URI, the root folders, and the sync panel with "Update now" (also when the environment sets the secret, and when it sets the whole knowledge-base section).
- `setup.oidc.test.tsx`:
  - Dropped `variant`.
  - A refused value is asserted in `row-problems-sign-in`, with `aria-invalid` and `aria-describedby` on the field.
  - Removed the case "the setup screen shows the state from the status", which went through the gate: the gate no longer shows the form.
- `setup.deployment-rows.test.tsx`:
  - The fixture uses the folder settings instead of the repository ones, and the row title is now "Folders and updates", with the closed statuses "Changed from the defaults" and "Defaults".
  - The GitHub connection row is in the row list and the arrival tests.
  - Removed the repository tab, the connection refusal and the first-run cases.
  - Added one case checking that all of these are gone: the repository fields, the tabs, "Test connection", "Save and continue", "Retry initialization" and the repository-change question.
- `setup.github.test.tsx`, new, around `GitHubConnectionRow`:
  - The closed row: its four statuses, including the waiting dot and "Could not be read" in red. It sits at `#github` in the `deployment` group, with no repository picker and no Save.
  - With no app: the manifest posted to GitHub, with the organisation trimmed (blank means the person's own account); Enter in the field does the same; a failure is said in place.
  - With an app and no installation: "Install the app on GitHub" asks for the address, then sends the browser there; "Already installed? Check again" goes through the refresh sign-in; the row has no links.
  - Installed: "Connected to acme through the app hexis-acme". "Change repositories on GitHub" opens another tab without `opener` and shows the `github-managed` notice; when no tab may be opened, the browser goes itself; when the request fails, the tab is closed. "Read them again" goes through the refresh sign-in.
  - Back from GitHub, for all 12 outcomes plus an unknown one: the row arrives open and says the outcome once; only `github` is taken off the address, the rest of it is kept; a reload says nothing.
  - `#github` opens the row.
  - On the page, the row comes after Audit log and before Marketplace, and it is the one row open when the page comes back from GitHub.
- `MarketplaceSection.test.tsx`: no props now. The first-run "Optional" case is replaced by the closed-row statuses "Optional, off" and "On".
- `row-status.test.ts`: the `knowledgeStatus` cases are removed.
- `DeploymentPage.test.tsx` and `DeploymentPage.rows.test.tsx` were not on the list, but they failed on the old shape (8 tests). They are brought to the new rows:
  - no repository fields;
  - the restart notice's current wording;
  - the GitHub row is among six rows;
  - the "Retry initialization" race test is replaced by: the page shows no start failure and no retry.
- Backend:
  - `static-tenant-source.test.ts`: a record that names no username now gives `username: null`, where the test asserted the old frozen `x-access-token`. Added: a record that names `x-access-token` also gives `null`.
  - `repository-source.test.ts`: added rows for `x-access-token` stored, `x-access-token` from the environment fallback, a username with spaces around it (trimmed) and a username of spaces only (`null`).

## Production fixes, for review

1. `39a3ce828` fix: back from GitHub, the GitHub row is the one Deployment row that opens (`SetupScreen.tsx`).
   - Commit `49b2cd200` removed the `RowArrival.Provider` around the rows, and nothing provides it any more.
   - At `/deployment?github=connected#marketplace`, both the GitHub row (`arrivesOpen`) and Marketplace (the anchor) arrived with `open` in one exclusive group. A browser keeps only one of them, possibly Marketplace, which hides the outcome.
   - The fix: `SetupScreen` reads `?github` once, before the row takes it off the address, and provides `RowArrival` to the rows again.
   - Shown by `setup.github.test.tsx` › "GitHubConnectionRow on the Deployment page › back from GitHub: it opens rather than the row the address also names by its anchor".
2. `f0a4757ee` fix: reach `RowArrival` through the settings module's index. This is a lint follow-up to fix 1 (`no-restricted-imports`).

## Pins

None.

## Not run, and notes

- Nothing outside the suites listed above. No Postgres was needed.
- The backend `tsc -p tsconfig.json` reported nothing for the two backend test files. I did not check whether that config includes test files.
- jsdom oddity (not a product issue): in `setup.test.tsx`, `form.contains(field)` was false for the "Folders and updates" form found by role, even though `field.closest('form')` is that form by name. The folder-field test therefore checks through the field's own ancestors.
