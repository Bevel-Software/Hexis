# UX mock: a shorter Deployment page, with "App registrations"

THROWAWAY MOCK BRANCH. Never merge it, never open a PR from it. It exists so a
cloud agent can finish the mock and Juan can review pictures before any ticket
or product code.

## Why

On 4 Dec 2026 a customer's Microsoft Copilot connection to their Hexis stopped
working. Cause: Copilot signs people in with an OAuth client ID and client
secret that someone registered by hand (`POST /register`) and pasted into
Microsoft's Teams Developer Portal. The MCP SDK gives every registered client
secret 30 days (`DEFAULT_CLIENT_SECRET_EXPIRY_SECONDS` in the SDK's
`server/auth/handlers/register.js`); Hexis does not override it
(`mcpAuthRouter` in `packages/core-backend/src/core/create-core-server.ts`).
After 30 days the token endpoint answers `invalid_client: Client secret has
expired`. Claude re-registers itself; Copilot cannot. Nothing in the app shows
these registrations, their secrets or their expiry, and no admin can fix one
without database access.

## What Juan asked for

A proper interface, built on top of the External agent access page as PR #509
left it (merged into `dev` on 1 Dec, 0.44.0), where an admin can set these
registrations up, see when a secret expires, extend it or issue a new one.
First a mock with screenshots he reviews. No product code and no ticket before
he approves the pictures.

## What is on this branch

The design moved twice on 6 December 2026. First Juan chose the Deployment page
over External agent access. Then, after reviewing the pictures, he chose a
shorter Deployment page: every section starts as a closed row, and App
registrations is one of those rows (see "Decisions" below).

- `packages/core-frontend/src/mock/AppRegistrationsSection.tsx`: the proposed
  section and its dialogs, static data, built from the real design-system
  components. `lean` is the form Juan chose.
- `packages/core-frontend/src/mock/shortDeploymentPage.tsx`: turns the rendered
  Deployment page into closed rows in the browser. Mock only: a product
  version builds the rows into the page.
- `apps/web/mock-app-reg.html` + `apps/web/src/mock-app-reg.tsx`: renders the
  REAL Deployment page on canned data (fetch is stubbed) and mounts the section
  through the page's existing `deploymentPanel` slot, so no product file is
  changed. `ExternalAgentAccessPage.tsx` is as in 0.44.0. Parameters:
  - `s=` the App registrations state: `open`, `ok`, `long`, `empty`, `error`,
    `menu`, `extending`, `extend-failed`, `extended`, `register-form`, `other`,
    `registering`, `register-failed`, `reveal`, `reveal-values`, `registered`,
    `confirm-secret`, `reveal-other`, `values`, `confirm-remove`. `s=today` is
    the page as it ships.
  - `o=` the row that starts open: `kb`, `sso`, `audit`, `marketplace`, `told`
    or `apps`.
  - `u=audit` or `u=kb` an edit that is not saved; `save=saving`, `saved`,
    `restart` or `failed` is where its Save stands.
  - `d=fresh` a deployment where little is set; `d=unverified` sign-on not
    verified.
  - `v=long` the first audited design (long page, line at the top). Without
    `v`, the chosen design.
- `ux-mock/shoot-short.mjs`: the screenshot script for the chosen design. With
  the mock running, `node ux-mock/shoot-short.mjs` retakes 41 states at 1440,
  700 and 375 into `ux-mock/shots-round-5/`.
- `ux-mock/UX-Mock.md` and `ux-mock/shots-round-5/`: the review document.
  Start there.
- `ux-mock/TICKETS.md`: the two tickets drafted from the approved pictures.
- `ux-mock/shots-round-3/` and `ux-mock/shoot.mjs`: the first audited design,
  kept for comparison. Its review document is `UX-Mock.md` at commit
  `b534daec`. `shots-round-1/` and `shots-round-2/` are older still, from when
  it was a row on External agent access.
- `ux-mock/audit-2026-12-04/`: the audits by fresh reviewers. `AUDIT.md` and
  `recheck/` to `recheck-7/` are about the first design. `short-page/` and
  `short-page-recheck/` to `short-page-recheck-3/` are about the shorter page;
  the last is Ready to show, 8 of 8, and `short-page-quick-check.md` covers
  the wording changed after it.
  `STATUS.md` has one line per finding and Juan's decisions. The audit
  skill's scripts are not in the repository: fetch them with `get_skill` from
  the Bevel KB.

Run it: `pnpm install`, `pnpm --filter @bevel-software/platform-shared build`,
then `npx vite --port 5181 --host 127.0.0.1` in `apps/web`, and open
`http://127.0.0.1:5181/mock-app-reg.html?s=open`.

## The design

- The Deployment page is six closed rows: Knowledge, skills & tools; Single
  sign-on; Audit log; Marketplace; What agents are told; App registrations.
  Each row is a title and one status: the value ("Kept 365 days") or the
  problem ("Secret expired: Acme Copilot fails for 14 people" in red; a dot and
  "Acme Copilot (test): secret expires in 12 days"; a dot and "Unsaved
  changes. Saved: ..."). The whole page fits one
  screen at every width. No line at the top of the page.
- One row is open at a time. An open row's head is its title and the arrow;
  it shows the section as it ships today. Each of the three form sections
  gets its own "Save" in place of the page's one shared button: blue only
  with an edit, kept in the window, with saving, saved, restart and failed
  states. A link ending `#marketplace` or `#app-registrations` opens its row.
- App registrations, open: the blurb "For agents that sign in with a client ID
  and secret, such as Microsoft Copilot." plus "Extending adds a year from
  today and keeps the same secret." where there is something to extend. Then the list, then one button,
  "Register app".
- Each registration: its name (two lines, then cut) and one line with the
  secret's state in words ("Secret expired 5d ago, the 14 people who use it cannot
  sign in"; a dot and "Secret expires in 12 days"; "Secret expires Sep 2,
  2027"). One button, "Extend 1 year", only where the secret is running out or
  has run out. After it: "Extended to <date>, nothing to change in the agent".
  A failure is said on the same line, with "Try again". A "..." menu on every
  row: New secret..., Show client ID and URLs, Remove registration... The first and
  the last ask first, and say who is hit.
- "Register app" opens a dialog: Name, and "Redirect URL (optional)" with one
  line of help. Register (and New secret) then open "Save the secret for <name>
  now": where it goes, the client secret alone, and one closed row with the
  other setup values. "Show client ID and URLs" opens the same values, and says in
  its place in the order that the secret was shown only once.
- The setup values follow Microsoft's form, labels and order: Base URL, Client
  ID, Authorization endpoint, Token endpoint (also the Refresh endpoint),
  Scope. One copy button each.

## Still to do

1. Done: the shorter page built in every state, audited with the `audit-ux`
   skill by fresh reviewers (four rounds), and their findings fixed. The last
   verdict is Ready to show, 8 of 8. The verdict and what is left are in
   UX-Mock.md.
2. Done: the pictures were approved on 6 December 2026.
3. Done: the tickets are drafted in `ux-mock/TICKETS.md`, two of them (the
   rows first, App registrations as one more row). Posted nowhere.
4. Done: both tickets were filed on 6 December 2026 as delivery packages in
   the team's knowledge base, as one change request that waits for approval.
   The rows ticket is delivered first; App registrations waits for it.
5. Done: a third ticket was added to the same change request, for a record of
   what admins do to app registrations on the Audit log page. Its quick mock
   is `apps/web/mock-audit.html` with
   `packages/core-frontend/src/mock/AdminActionsRow.tsx`; the pictures are in
   `ux-mock/shots-admin-actions/` (`node ux-mock/shoot-admin-actions.mjs`).
   One proposal, approved as shown, not audited.
6. Next: approval of that change request. No product code before that.

Standing rules for any further change: the create-ui-design skill, Hexis's
`KnowledgeBase/Engineering/Knowledge/Hexis/UX-Principles.md` (Bevel KB) and
Juan's house style: minimal, title plus one action, no explanatory text beyond
one hint line, one name per thing, no em dashes in UI copy, invented people
and companies only (acme.com). No ticket and no product code before Juan
approves the pictures.

## Decisions (Juan, 6 December 2026)

1. Setup values: one copy button per value, because the agent's form takes
   each in its own field. Add the Base URL; use Microsoft's labels and order.
2. Place: the Deployment page, after "What agents are told".
3. Name: "App registrations".
4. Expiry: a year, with "Extend 1 year".
5. The shorter page: every section of the Deployment page starts as a closed
   row with a title and one status. This replaces the line at the top of the
   page, which the first design had.
6. The leaner App registrations: one line under each name, and the add form
   behind one button.

## Still open for Juan

1. Which existing clients the list shows: only those with a secret, and what
   happens to self-registered ones such as Claude's.
2. One ticket or two. The rows change the Deployment page for everyone and are
   more work than the section itself.
3. The section titles "Marketplace" and "What agents are told": fresh readers
   could not place them from a title and a status.
4. The arrow on a closed row: keep the product's, or change it everywhere.
