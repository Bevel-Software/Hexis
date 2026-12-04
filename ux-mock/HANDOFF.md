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
  `member`, `closed`, `closed-ok`, `closed-error`, `open`, `open-no-expiry`,
  `long`, `other`, `menu`, `extending`, `extend-failed`, `extended`,
  `confirm-secret`, `confirm-remove`, `values`, `registering`,
  `register-failed`, `reveal`, `reveal-values`, `reveal-other`,
  `registered`, `empty`, `error`.
- `ux-mock/shoot.mjs`: the screenshot script. With the mock running,
  `node ux-mock/shoot.mjs` retakes every screen at 1440, 700 and 375.
- `ux-mock/shots-round-1/`: the first screenshots, kept for comparison. They
  show the design before the audit.
- `ux-mock/UX-Mock.md` and `ux-mock/shots-round-2/`: the review document.
  Every screen in reading order, the never-expires variant, what the audit
  found, and the open questions at the end. Start there.
- `ux-mock/audit-2026-12-04/`: the audit by a fresh reviewer (`AUDIT.md`,
  `index.html`: Not done, 3 of 8), the recheck after the fixes (`recheck/`:
  Not done, 6 of 8), `quick-check.md` for the repairs after that, and
  `STATUS.md` with one line per finding. `plan.json` retakes its captures.
  The audit skill's scripts are not in the repository: fetch them with
  `get_skill` from the Bevel KB.

Run it: `pnpm install`, `pnpm --filter @bevel-software/platform-shared build`,
then `npx vite --port 5181 --host 127.0.0.1` in `apps/web`, and open
`http://127.0.0.1:5181/mock-app-reg.html?s=open`.

## The design so far (quick mode of the create-ui-design skill)

- A fourth closed row, admins only, in the same accordion group as API keys.
  Closed, its right side says the worst state: "1 secret expired" (danger),
  "1 secret expires soon" (wait), else "3 active".
- Open: one hint line; then the list; then, under a small "New registration"
  label, a two-way choice (Microsoft Copilot / Another agent, which reveals a
  Redirect address field) and Name + Register. Register is off until filled.
- Each registration: name (two lines, then cut, whole on hover); a meta line
  that leads with the secret's state in words ("Secret expired 5d ago,
  sign-ins fail", a dot and "Secret expires in 12 days", "Secret expires Sep
  2, 2027"), then "14 users so far" and last used. One button, "Extend 1
  year", only where the secret is running out or has run out. The hint says
  "Extending keeps the same secret." After it, the row says "Secret extended
  to Dec 4, 2027. Nothing to change in the agent." A failure is said on the
  same line. A "..." menu on every row: New secret..., Show setup values,
  Remove registration... The first and the last ask first.
- Register (and New secret) open "Save the secret for <name> now": the client
  secret alone, and one closed row "Setup values" with Client ID,
  Authorization URL, Token URL (also the refresh URL) and Scope, each with
  copy. "Show setup values" opens the same values without the secret.

## Still to do

1. Done: every screenshot was read, at all three widths.
2. Done another way: the mock was audited with the `audit-ux` skill by a
   fresh reviewer, and its findings in the mock were fixed. The verdict and
   what is left are in UX-Mock.md, section "The audit".
3. Standing rules for any further change: the create-ui-design skill, Hexis's
   `KnowledgeBase/Engineering/Knowledge/Hexis/UX-Principles.md` (Bevel KB) and
   Juan's house style: minimal, title plus one action, no explanatory text
   beyond one hint line, one name per thing, no em dashes in UI copy, invented
   people and companies only (acme.com).
4. Done: the result is `ux-mock/UX-Mock.md` on this branch, readable on
   GitHub.
5. Next: Juan answers the four questions below and the fifth the audit
   raised (four setup values to copy, or one block: F16). Then a full recheck
   by a fresh reviewer. No ticket and no product code before that.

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
