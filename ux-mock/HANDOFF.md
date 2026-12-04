# UX mock: "App registrations" row on External agent access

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

- `packages/core-frontend/src/mock/AppRegistrationsRow.tsx`: the proposed row,
  static data, built from the real design-system components.
- `packages/core-frontend/src/modules/toolbar/components/ExternalAgentAccessPage.tsx`:
  a 5-line prototype hook that renders the row for admins when
  `window.__APP_REG__` is set.
- `apps/web/mock-app-reg.html` + `apps/web/src/mock-app-reg.tsx`: renders the
  REAL page on canned data (fetch is stubbed). Screens by `?s=`: `today`,
  `closed`, `closed-ok`, `open`, `open-no-expiry`, `other`, `menu`,
  `extended`, `reveal`, `empty`, `error`, `member`.
- `ux-mock/shoot.mjs`: the screenshot script. With the mock running,
  `node ux-mock/shoot.mjs` retakes every screen at 1440, 700 and 375.
- `ux-mock/shots-round-1/`: the first screenshots, kept for comparison. The
  700 and 375 ones predate the last round-1 fix.
- `ux-mock/shots-round-2/` and `ux-mock/UX-Mock.md`: round 2. Every screen
  retaken and looked at, the never-expires variant added, the pictures in
  reading order with the open questions at the end. Start there.

Run it: `pnpm install`, `pnpm --filter @bevel-software/platform-shared build`,
then `npx vite --port 5181 --host 127.0.0.1` in `apps/web`, and open
`http://127.0.0.1:5181/mock-app-reg.html?s=open`.

## The design so far (quick mode of the create-ui-design skill)

- A fourth closed row, admins only, in the same accordion group as API keys.
  Closed, its right side says the worst state: "1 secret expired" (danger),
  "1 secret expires soon" (wait), else "3 active".
- Open: one hint line; a two-way choice (Microsoft Copilot / Another agent,
  which reveals a Redirect address field); Name + Register; then the list.
- Each registration: name; a meta line that leads with the secret's state in
  words ("Secret expired 29 Nov, sign-ins fail", "Secret expires in 12 days",
  "Secret expires 2 Sep 2027"), then people signed in and last used. One
  button, "Extend 1 year", only where the secret is running out or has run
  out. A "..." menu on every row: New secret..., Show setup values, Remove...
- Register (and New secret) open "Save this secret now": Client ID, Client
  secret, Authorization URL, Token URL and refresh URL, Scope, each with copy.

## Still to do

Round 2 did item 1 and item 4. Item 2 is open: the skill it names was not in
the environment round 2 ran in (see "What was not done" in UX-Mock.md).

1. Read every screenshot. Two fixes were applied and are unverified: the
   dialog's fields are now full width (values were cut in a two-column grid),
   and at phone width a row's actions wrap under its text (the name was cut).
2. Run the checks of `references/ui-heuristics.md` section 9 of the
   create-ui-design skill on every state at 1440, 700 and 375.
3. Follow the rules in that skill, in Hexis's
   `KnowledgeBase/Engineering/Knowledge/Hexis/UX-Principles.md` (Bevel KB) and
   Juan's house style: minimal, title plus one action, no explanatory text
   beyond one hint line, one name per thing, no em dashes in UI copy, invented
   people and companies only (acme.com).
4. Put the result where Juan can review it without his computer (see the
   brief the agent was started with).

## Open questions for Juan (ask, do not decide)

1. Expiry: a year with a warning and "Extend 1 year" (as mocked), or no expiry
   at all for registrations made here, like API keys on the same page?
2. Place: this row on External agent access (as he asked), or a card on the
   Deployment page, where PR #509 moved the other workspace-wide setting
   ("What agents are told")?
3. Name: "App registrations" (Microsoft's own term for this object) is a taste
   call.
4. Which existing clients the list shows: only those with a secret, and what
   happens to self-registered ones such as Claude's.
