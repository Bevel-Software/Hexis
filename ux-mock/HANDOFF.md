# UX mock: "App registrations" on the Deployment page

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

The design moved on 6 December 2026: Juan chose the Deployment page over
External agent access (see "Decisions" below).

- `packages/core-frontend/src/mock/AppRegistrationsSection.tsx`: the proposed
  section, static data, built from the real design-system components.
- `apps/web/mock-app-reg.html` + `apps/web/src/mock-app-reg.tsx`: renders the
  REAL Deployment page on canned data (fetch is stubbed) and mounts the section
  through the page's existing `deploymentPanel` slot, so no product file is
  changed. `ExternalAgentAccessPage.tsx` is back to 0.44.0. States by `?s=`:
  `today`, `open`, `open-no-expiry`, `long`, `other`, `menu`, `extending`,
  `extend-failed`, `extended`, `confirm-secret`, `confirm-remove`, `values`,
  `registering`, `register-failed`, `reveal`, `reveal-values`,
  `reveal-other`, `registered`, `empty`, `error`.
- `ux-mock/shoot.mjs`: the screenshot script. With the mock running,
  `node ux-mock/shoot.mjs` retakes every state at 1440, 700 and 375 into
  `ux-mock/shots-round-3/` (`page` and `today` are the whole page).
- `ux-mock/UX-Mock.md` and `ux-mock/shots-round-3/`: the review document.
  Start there.
- `ux-mock/Shorter-Page.md` and `ux-mock/shots-round-4/`: the proposal after
  Juan's review, drawn by `packages/core-frontend/src/mock/shortDeploymentPage.ts`
  (`?v=short`, `?v=lean`); `node ux-mock/shoot-short.mjs` retakes it.
- `ux-mock/shots-round-1/`, `ux-mock/shots-round-2/`: the earlier rounds, when
  it was a row on External agent access. Kept for comparison.
- `ux-mock/audit-2026-12-04/`: the audits by fresh reviewers (`AUDIT.md` 3 of
  8, then `recheck/` to `recheck-7/`; the last two are Ready to show, 8 of 8),
  `quick-check.md`, and `STATUS.md` with one line per finding and Juan's
  decisions. The audit skill's scripts are not in the repository:
  fetch them with `get_skill` from the Bevel KB.

Run it: `pnpm install`, `pnpm --filter @bevel-software/platform-shared build`,
then `npx vite --port 5181 --host 127.0.0.1` in `apps/web`, and open
`http://127.0.0.1:5181/mock-app-reg.html?s=open`.

## The design so far (quick mode of the create-ui-design skill)

- A card on the Deployment page, admins only, after "What agents are told",
  built like the page's other cards (title, one blurb, then content). Beside
  the title it says the worst state: "1 secret expired" (danger), a dot and
  "1 secret expires soon", else "3 active".
- The blurb: "For agents that sign in with a client ID and secret, such as
  Microsoft Copilot." plus "Extending keeps the same secret." where there is
  something to extend. Then the list; then, under a small "New registration"
  label, a two-way choice (Microsoft Copilot / Another agent, which reveals a
  Redirect address field) and Name + Register. Register is off until filled.
- Each registration: name (two lines, then cut, whole on hover); a meta line
  that leads with the secret's state in words ("Secret expired 5d ago,
  sign-ins fail", a dot and "Secret expires in 12 days", "Secret expires Sep
  2, 2027"), then "14 people have signed in" and last used. One button,
  "Extend 1 year", only where the secret is running out or has run out. After
  it: "Extended to <date>, nothing to change in the agent". A failure is said
  on the same line, with "Try again". A "..." menu on every row: New
  secret..., Show setup values, Remove registration... The first and the last
  ask first.
- Register (and New secret) open "Save the secret for <name> now": "For Teams
  Developer Portal (a link), OAuth client registration. Lost? Use New secret
  in the ⋯ menu.", the client secret alone, and one closed row "Also needed
  now, and shown again later" with the five setup values. "Show setup values"
  opens the same five, and says in its place in the order that the secret was
  shown only once.
- The setup values follow Microsoft's form, labels and order: Base URL, Client
  ID, Authorization endpoint, Token endpoint (also the Refresh endpoint),
  Scope. One copy button each.

## Still to do

1. Done: every screenshot read at all three widths, the mock audited with the
   `audit-ux` skill by fresh reviewers, and their findings in the mock fixed.
   The verdict and what is left are in UX-Mock.md.
2. Standing rules for any further change: the create-ui-design skill, Hexis's
   `KnowledgeBase/Engineering/Knowledge/Hexis/UX-Principles.md` (Bevel KB) and
   Juan's house style: minimal, title plus one action, no explanatory text
   beyond one hint line, one name per thing, no em dashes in UI copy, invented
   people and companies only (acme.com).
3. Done: the confirming recheck by a fresh reviewer (`recheck-7/`) is Ready
   to show, 8 of 8, on the build in `UX-Mock.md`.
4. Juan's review of those pictures (6 December): the page is very long, could
   sections start closed, and the new section has too many small lines. The
   answer is `ux-mock/Shorter-Page.md` with `ux-mock/shots-round-4/`: every
   section as a closed row, and a leaner App registrations. Not audited.
5. Next: Juan decides the three questions at the end of Shorter-Page.md. The
   chosen design then gets a full audit. No ticket and no product code before
   that.

## Decisions (Juan, 6 December 2026)

1. Setup values: one copy button per value, because the agent's form takes
   each in its own field. Add the Base URL; use Microsoft's labels and order.
2. Place: the Deployment page, next to "What agents are told".
3. Name: "App registrations".
4. Expiry: a year, with "Extend 1 year".

## Still open for Juan

1. Which existing clients the list shows: only those with a secret, and what
   happens to self-registered ones such as Claude's.
