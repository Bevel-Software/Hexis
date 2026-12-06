# Tickets, drafted from the approved mock

> **Superseded on 6 December 2026.** Both tickets were filed the same day as
> delivery packages (ticket, specification, implementation plan and pictures)
> in the team's knowledge base, where the delivery runner picks them up. Those
> are the versions to build from. This draft is kept as the first sketch.
> Decided at filing, and different from what is written below: the list shows
> only clients with a secret; the warning starts 30 days before expiry; the
> four actions go to the server log now and to the Audit log in a later
> ticket; the section titles and the arrow stay as they are; the rows ticket
> is delivered first.

Two tickets, written from the pictures in [UX-Mock.md](UX-Mock.md), which were
approved on 6 December 2026. This file is a draft on a throwaway branch. It is
posted nowhere, and nothing here is product code.

- **Ticket 1:** the Deployment page as closed rows.
- **Ticket 2:** App registrations, as one more row.

Ticket 1 first is the plan. If the Copilot fix cannot wait for it, ticket 2 can
ship on the Deployment page as it is today. The design for that case is the
first one, audited to "Ready to show" too: a card at the end of the page and a
line at the top while a secret needs the admin. Its pictures are in
[shots-round-3/](shots-round-3/), its review document is `UX-Mock.md` at commit
`b534daec`.

Words in quotes below are the words on the screen. They went through four
audit rounds and some 300 fresh reads; change them only with a reason.

---

## Ticket 1: The Deployment page as closed rows

### Why

The Deployment page is 3.2 screens long at 1440 by 900 and longer on a phone,
and about half of that is its first two sections. An admin comes for one thing at a
time: fix sign-in, change how long the log is kept. Today they scroll past
everything else to reach it, and nothing on the first screen says whether any
section needs them.

### What changes

Every section starts as a closed row: its title and one status. The whole page
fits one screen at 1440, 700 and 375. Pictures: UX-Mock.md, screens 1 to 3.

**The rows.** Knowledge, skills & tools; Single sign-on; Audit log;
Marketplace; What agents are told; then whatever the page's `deploymentPanel`
slot adds.

**The status of each row**

| Row | Says | When |
| --- | --- | --- |
| Knowledge, skills & tools | Connected to `<host/path of the repository>` | A repository is connected |
| Single sign-on | `<provider label>`, verified | Verified |
| | Dot: `<provider label>`, sign in once to verify | Set up, not verified |
| | Optional, not set up | Nothing set |
| Audit log | Records kept `<n>` days | A number is set |
| | Default, records kept forever | Blank or 0 |
| Marketplace | On | Marked registered |
| | Optional, off | Not marked |
| What agents are told | Includes your description of the knowledge base | A description exists |
| | Optional, no description of the knowledge base | None |
| Any form row with an edit | Dot: Unsaved changes. Saved: `<the status above>` | Closed with an edit that is not saved |

Grey for a value, red for what is broken, a dot and ink for what waits on the
admin. Nothing else is coloured.

**How a row behaves**

- One row is open at a time. Opening a row closes the other. The clicked row
  stays in view when a tall row above it closes.
- An open row's head is its title and the arrow only. The status comes back
  when the row closes.
- An open row shows the section's content as it is today. Fields, help text
  and buttons inside the sections do not change.
- A link that names a section opens its row. `/deployment#marketplace` exists
  today (External agent access links to it) and must keep working.
- By keyboard: each head is one Tab stop, Enter and Space open and close it,
  focus stays on the head.
- On a phone every status sits under its title, so the rows are one height.

**Save, per section.** Today the three form sections share one "Save and
continue" at the end of the page. With rows, each of the three gets its own
"Save" at the end of its row.

| State | The bar at the end of the row |
| --- | --- |
| Nothing changed | "Save", outlined, off |
| An edit | A dot and what is not saved, then "Save", filled. One field in the row: "Not saved, still 365 days". Several: Not saved: "Access token" |
| Saving | "Saving…", off |
| Saved | "Saved" in green, "Save" off again. The row's status shows the new value once closed |
| Saved, needs a restart | "Saved. Restart this deployment to apply it." |
| Failed | "Could not save. Your change is still here." in red, "Save" filled |

The button stays in one place through all states. While the bar has something
to save or to say, it stays at the bottom of the window as long as its row
runs past it, and a field reached by keyboard is never left under it.

### Not in this ticket

- The first-run setup screen. It uses the same form (`SetupScreen`,
  `variant`), where everything is needed in order. It stays open and keeps its
  one button.
- The content inside the five sections. Knowledge and Single sign-on are still
  about a screen and a half once open. Shortening them means cutting help
  text, which is its own decision.
- A line of help above the rows, or new section titles (see "Open").

### For whoever builds it

- The page: `packages/core-frontend/src/modules/settings/components/DeploymentPage.tsx`.
  The form: `packages/core-frontend/src/modules/setup/components/SetupScreen.tsx`
  (`#setup-settings-form`, with the submit button after Marketplace).
  Marketplace: `MarketplaceSection.tsx`.
- The row already exists: `MoreRow` in `packages/core-frontend/src/shared/mcp/MoreRow.tsx`,
  with `variant="card"` and `group` (one open at a time), as External agent
  access uses it. Build the rows with it, and give the page `card={false}` in
  `PageShell` like that page.
- The mock draws the rows by rearranging the rendered page
  (`packages/core-frontend/src/mock/shortDeploymentPage.tsx`). It is a
  drawing aid. Do not port it.
- **The real work is the save.** One form with one submit becomes three
  saves. To settle before building:
  - Does the settings endpoint take one section's keys alone? Not checked.
  - The form's other answers to a save need a place in a row: the restart
    notices, a kept draft, a save that is refused, and the "Move this
    deployment to another repository?" question
    (`repository-change-confirm`). Only the plain restart notice is drawn.
  - Leaving the page with an edit, and two rows with edits at once, are not
    drawn. Closing a row with an edit keeps the edit and says so on the row.
- The status of the Knowledge row says "Connected". Decide what it reads when
  the repository cannot be reached; the mock has no such state.
- Existing tests to keep green or move: `packages/core-frontend/src/modules/setup/__tests__/`.

### Done when

1. With all rows closed, the page fits one screen at 1440 by 900, 700 by 900
   and 375 by 812, in every state of the table above.
2. Clicking the six heads in order leaves exactly one row open each time, at
   all three widths, and by keyboard.
3. `/deployment#marketplace` arrives with Marketplace open and nothing else.
4. "Save" is off with no edit and filled with one. Its top edge is at the same
   place in every state of one row.
5. In the Knowledge row at 1440 by 900 and 375 by 812, with an edit, "Save" is
   inside the window without scrolling, and so is "Saved" after it.
6. Tabbing through an open row with an edit never leaves the focused field
   under the Save bar.
7. A closed row with an edit says "Unsaved changes. Saved: …" and opens with
   the edit still in its field.
8. No cut text and no sideways scroll at the three widths. A long repository
   address wraps.
9. The first-run setup screen is unchanged.

### Open

1. **The section titles.** Readers new to the product could not place
   "Marketplace" and "What agents are told" from a title and a status. Five
   wordings of the status did not fix it. Rename them, add one line above the
   rows, or leave them.
2. **The arrow.** A closed row points right, as `MoreRow` does everywhere.
   Most fresh readers expected a new page. Keep it, or change `MoreRow` for
   every page that uses it.
3. **One status was read by nobody:** "Unsaved changes. Saved: records kept
   365 days" was written after the last check. Worth one look by a person.

---

## Ticket 2: App registrations

### Why

An agent that cannot register itself, such as Microsoft Copilot, signs people
in with a client ID and a client secret that an admin registers by hand and
pastes into the agent's own setup. The sign-in library gives every such secret
30 days (`DEFAULT_CLIENT_SECRET_EXPIRY_SECONDS` in the MCP SDK's
`server/auth/handlers/register.js`), and the product does not override it.
After 30 days every sign-in through that agent fails with "Client secret has
expired". Nothing in the app shows these registrations or their expiry, and
an admin cannot fix one without database access.

### What it adds

One more row at the end of the Deployment page, admins only: "App
registrations". Pictures: UX-Mock.md, screens 4 to 11.

**The row's status, closed**

| Says | When |
| --- | --- |
| Red: Secret expired: `<name>` fails for `<n>` people | One secret has expired |
| Red: `<k>` secrets expired: their apps fail for `<n>` people | More than one |
| Dot: `<name>`: secret expires in `<d>` days | One expires within the warning window |
| `<first name>` and `<k>` more | All well |
| Optional, no apps registered | None |
| Red: Could not load | The list failed to load |

**The row, open**

- One line of help: "For agents that sign in with a client ID and secret,
  such as Microsoft Copilot." While something can be extended, also:
  "Extending adds a year from today and keeps the same secret."
- The list. Each registration is its name (two lines, then cut) and one line:
  - Red: "Secret expired 5d ago, the 14 people who use it cannot sign in"
  - Dot: "Secret expires in 12 days"
  - "Secret expires Sep 2, 2027"
- "Extend 1 year", only on a registration whose secret has expired or expires
  soon. It acts at once. While it runs: "Extending…". After: "Extended to
  `<date>`, nothing to change in the agent". If it fails: "Could not extend
  the secret, sign-ins still fail", and the button is still there.
- A "⋯" menu on every registration: "New secret…", "Show client ID and URLs",
  "Remove registration…".
- "Register app" under the list.

**Register app** opens a dialog: "Name", and "Redirect URL (optional)" with
one line under it: "From the agent's own setup page, if it shows one.
Microsoft Copilot shows none." "Register" is off until there is a name. While
it runs: "Registering…". If it fails: "Could not register `<name>`. Try
again."

**The secret, shown once.** After Register and after New secret: "Save the
secret for `<name>` now". It cannot be closed by accident. Focus opens on the
copy button.

- Where it goes: "For Teams Developer Portal (dev.teams.microsoft.com), OAuth
  client registration." For another agent: "For the agent's OAuth settings.
  Sign-ins fail until it is there."
- "Lost it? Use New secret in the ⋯ menu on its row."
- "Client secret, shown only now", with one copy button.
- One closed row with the other values: "Needed too: Base URL, Client ID,
  endpoints, Scope. Also under ⋯ on its row". After New secret it reads "Not
  changed: …" instead.
- "Done: I've saved it".

**Show client ID and URLs** shows the values the agent's form asks for, in
the order and with the labels of Microsoft's form, one copy button each: Base
URL, Client ID, Authorization endpoint, "Token endpoint, also the Refresh
endpoint", Scope. In the secret's place it says the secret was shown only
once and where New secret is.

**The two actions that cost something ask first**

- New secret: "Issue a new secret for `<name>`? The current one stops working
  now, and the `<n>` people who sign in with it cannot until the new one is in
  `<agent>`."
- Remove registration: "Remove `<name>`? The `<n>` people who sign in with it
  lose access, and it cannot be brought back. Last used `<when>`."

### Behind it

- **Expiry is one year** for a secret made here, and "Extend 1 year" sets it
  to a year from today.
- **Extending keeps the same secret, and that is true today.** The SDK
  refuses a client only while `client_secret_expires_at` is in the past
  (`server/auth/middleware/clientAuth.js`, checked in 1.30.0). Moving the
  date makes the same secret work again.
- **Mind where the date is read from.** `oauth_clients` has a
  `client_secret_expires_at` column, but `getClient` in
  `packages/core-backend/src/modules/mcp/oauth/bevel-oauth-provider.ts`
  rebuilds the client from the `metadata` snapshot, which carries its own
  `client_secret_expires_at`. Extend and New secret must change both, or the
  SDK keeps refusing.
- **New secret** makes a new value, stores it encrypted like the first
  (`clientSecretEncrypted`), and the old one stops at once.
- **Who uses it:** live rows in `agent_connections` for that client, and
  their latest `lastUsedAt`.
- **Remove** has to deal with what points at the client: auth codes, tokens
  and connections all reference `oauth_clients`. Not designed here.
- **Admin only**, on the server too, like the page's other settings.
- **The values:** Base URL is the deployment's public address, the endpoints
  are the ones the OAuth metadata already publishes, Scope is `mcp`.
- **The row goes in through the page's `deploymentPanel` slot**, which is how
  the mock mounts it.
- **Not checked:** which redirect URL a registration for Copilot needs when
  the admin leaves the field empty. The mock assumes the server knows it.
  Confirm before building the dialog.
- This changes what a connecting agent can see fail and recover. Check the
  agent guide rule in `AGENTS.md` and say in the pull request whether the
  guide needs a line.

### Not in this ticket

- Agents that register themselves, unless "Open" below says otherwise.
- Warning anyone outside this page that a secret is about to expire (mail,
  chat, a badge elsewhere).
- A choice of how long a secret lasts.

### Done when

1. An admin can register an app, sees its secret once, and can copy the
   other values again later. A member does not see the row.
2. A secret made here expires a year later, not 30 days.
3. With an expired secret, the closed row says so in red on the first screen,
   and "Extend 1 year" makes the same secret sign in again with nothing
   changed in the agent. Covered by a test that signs in with the old secret
   before and after.
4. After New secret the old secret is refused and the new one works.
5. After Remove the client cannot sign in, and nothing is left pointing at
   it.
6. Every action has its waiting and its failed state, as drawn.
7. In each secret dialog, focus opens on "Copy client secret", and the dialog
   does not close on Escape or a click outside.
8. No cut text and no sideways scroll at 1440, 700 and 375. A long name wraps
   to two lines in the list, and wraps without being cut in the closed row's
   status.

### Open

1. **Which existing clients the list shows.** Only those with a secret? Most
   clients register themselves as public clients with no secret (the schema
   comment says so), and listing them would bury the few that need an admin.
   Suggested: only clients with a secret. To decide: whether that includes
   ones registered through the open `/register` route, and whether their
   30 days become a year too.
2. **The warning window.** The mock shows the dot at 12 days. Suggested: 30
   days before expiry.
3. **Should registering, extending, a new secret and removing go in the Audit
   log?** Suggested: yes.

### Not drawn, so decide while building

The waiting and failed states of New secret and Remove; "Retry" on a list
that did not load; what the list looks like with many registrations.
