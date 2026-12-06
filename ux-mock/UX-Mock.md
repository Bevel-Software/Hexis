# UX mock: a shorter Deployment page, with App registrations

A mock for review. Nothing here is product code, and this branch is never merged.
The pictures are the real Deployment page on canned data, redrawn so that every
section starts as a closed row, with the proposed "App registrations" section as
the last row. Background and the reason for the work are in
[HANDOFF.md](HANDOFF.md).

Every state is shown at three widths: 1440, 700 and 375. All files are in
[shots-round-5/](shots-round-5/). In the mock the rows open and close for real. Everything else is
static: each picture is one state, reached by its address, and the buttons in
App registrations do nothing when clicked.

## What you decided

| Question | Your answer | Where you see it |
| --- | --- | --- |
| The page | The shorter page: every section starts as a closed row, a title and one status | Screen 1 |
| How an admin finds out | The row says it on the first screen. The line at the top of the page is gone | Screens 1 and 2 |
| App registrations | The leaner section: one line under each name, and "Register app" opens a dialog | Screens 4 and 7 |
| Setup values | One copy button per value, plus the Base URL, in the order and with the labels of Microsoft's form | Screens 8 and 10 |
| Place | The Deployment page, after "What agents are told" | Screen 1 |
| Name | "App registrations" | Every screen |
| Expiry | A year, with "Extend 1 year" | Screens 4 and 5 |

The first design, the long page with a line at the top, was audited to "Ready
to show" before you chose this one. Its pictures are in
[shots-round-3/](shots-round-3/) and its review document is this file at commit
`b534daec`.

## Why shorter

You said the page was very long, and that App registrations had more small
lines than other pages. Both were measured.

| | The first design | The shorter page |
| --- | --- | --- |
| Height in a 1440 by 900 window | 3.8 screens | 1 screen |
| Height on a phone, 375 by 812 | 5.3 screens | 1 screen |
| Small grey lines under "App registrations" | 10 | 4 |

Half of the long page was its first two sections. Closing only the Audit log
would have taken under 6% off.

Guidance on closed sections (Nielsen Norman Group,
[Accordions on Desktop](https://www.nngroup.com/articles/accordions-on-desktop/))
says they fit when people need only a few parts of a page and the parts do not
depend on each other, and asks for two things: headings that say what is
inside, and nothing crucial hidden. An admin opens Deployment for one thing at
a time, and its six sections stand alone. So each row's status says what is
inside, and a row that needs the admin says so while it is closed.

## The proposal in eight points

- Six rows, each a title and one status. The status starts with the state:
  "Records kept 365 days", "On", "Optional, not set up".
- A row that needs the admin says so in red, or with the dot. Nothing else on
  the page is coloured. The App registrations row names the app: "Secret
  expired: Acme Copilot fails for 14 people".
- One row is open at a time. Opening a row closes the other, so the page never
  grows long again. An open row's head is its title and the arrow that closes
  it; the status comes back when the row closes.
- An open row shows the section as it is today. The three sections that are a
  form each get their own "Save", in place of the one shared button at the
  bottom of the page. Save is blue only while there is something to save, and
  says what it did.
- An edit that is not saved is said beside Save while the row is open, and on
  the row once it is closed.
- App registrations lists each registration with one line: its secret's state.
  One button, "Extend 1 year", only where a secret is running out or has run
  out. The rest is in the "..." menu: New secret, Show client ID and URLs,
  Remove registration.
- "Register app" opens a small dialog with two fields. Register and "New
  secret..." then open "Save the secret for ... now": where it goes, the secret
  alone, and the other values in one closed row.
- The setup values follow Microsoft's own form, field by field: Base URL,
  Client ID, Authorization endpoint, Token endpoint (also the Refresh
  endpoint), Scope.

## 1. The page as it opens

Today (left) and the shorter page (right), at 1440. A secret has expired, and
the last row says so.

<img src="shots-round-3/today-1440.png" width="49%"> <img src="shots-round-5/closed-1440.png" width="49%">

At 700 and 375. On a phone every status sits under its title.

<img src="shots-round-5/closed-700.png" width="58%"> <img src="shots-round-5/closed-375.png" width="31%">

## 2. What a closed row says

One secret expires soon:

<img src="shots-round-5/closed-soon-1440.png" width="45%"> <img src="shots-round-5/closed-soon-700.png" width="33%"> <img src="shots-round-5/closed-soon-375.png" width="18%">

All is well:

<img src="shots-round-5/closed-ok-1440.png" width="45%"> <img src="shots-round-5/closed-ok-700.png" width="33%"> <img src="shots-round-5/closed-ok-375.png" width="18%">

A deployment where little is set yet. Every row that can wait starts with
"Optional":

<img src="shots-round-5/closed-fresh-1440.png" width="45%"> <img src="shots-round-5/closed-fresh-700.png" width="33%"> <img src="shots-round-5/closed-fresh-375.png" width="18%">

Sign-on is set up but nobody has signed in with it yet:

<img src="shots-round-5/closed-unverified-1440.png" width="45%"> <img src="shots-round-5/closed-unverified-700.png" width="33%"> <img src="shots-round-5/closed-unverified-375.png" width="18%">

The registrations could not be loaded:

<img src="shots-round-5/closed-error-1440.png" width="45%"> <img src="shots-round-5/closed-error-700.png" width="33%"> <img src="shots-round-5/closed-error-375.png" width="18%">

An edit in the Audit log that is not saved, with the row closed again:

<img src="shots-round-5/closed-unsaved-1440.png" width="45%"> <img src="shots-round-5/closed-unsaved-700.png" width="33%"> <img src="shots-round-5/closed-unsaved-375.png" width="18%">

A very long app name wraps; it is never cut:

<img src="shots-round-5/closed-long-1440.png" width="45%"> <img src="shots-round-5/closed-long-700.png" width="33%"> <img src="shots-round-5/closed-long-375.png" width="18%">

| Row | When all is well | When it needs the admin, or can wait |
| --- | --- | --- |
| Knowledge, skills & tools | Connected to git.acme.com/acme/knowledge | |
| Single sign-on | Microsoft, verified | Dot: Microsoft, sign in once to verify. Optional, not set up |
| Audit log | Records kept 365 days | Default, records kept forever |
| Marketplace | On | Optional, off |
| What agents are told | Includes your description of the knowledge base | Optional, no description of the knowledge base |
| App registrations | Acme Copilot and 2 more | Red: Secret expired: Acme Copilot fails for 14 people. Dot: Acme Copilot (test): secret expires in 12 days. Red: Could not load. Optional, no apps registered |
| Any form row | | Dot: Unsaved changes. Saved: records kept 365 days |

## 3. An existing section, open

The Audit log, open. Its content is the page's own; the row adds the "Save",
which is grey until something changes. The head shows the title and the arrow
only.

<img src="shots-round-5/audit-1440.png" width="100%">
<img src="shots-round-5/audit-700.png" width="58%"> <img src="shots-round-5/audit-375.png" width="31%">

With an edit that is not saved, while it saves, after it, and when it fails.
What is not saved is named beside the button, and the button stays in one
place through all of them.

<img src="shots-round-5/audit-unsaved-1440.png" width="45%"> <img src="shots-round-5/audit-unsaved-700.png" width="33%"> <img src="shots-round-5/audit-unsaved-375.png" width="18%">

<img src="shots-round-5/audit-saving-1440.png" width="45%"> <img src="shots-round-5/audit-saving-700.png" width="33%"> <img src="shots-round-5/audit-saving-375.png" width="18%">

<img src="shots-round-5/audit-saved-1440.png" width="45%"> <img src="shots-round-5/audit-saved-700.png" width="33%"> <img src="shots-round-5/audit-saved-375.png" width="18%">

<img src="shots-round-5/audit-save-failed-1440.png" width="45%"> <img src="shots-round-5/audit-save-failed-700.png" width="33%"> <img src="shots-round-5/audit-save-failed-375.png" width="18%">

The two long sections, open. Their fields and help text are untouched, so they
are still long: Knowledge is about 1.5 screens open and Single sign-on about
1.3 (1.8 and 1.6 on a phone).

<img src="shots-round-5/kb-1440.png" width="49%"> <img src="shots-round-5/sso-1440.png" width="49%">
<img src="shots-round-5/kb-700.png" width="30%"> <img src="shots-round-5/sso-700.png" width="30%"> <img src="shots-round-5/kb-375.png" width="17%"> <img src="shots-round-5/sso-375.png" width="17%">

With an edit, Save stays at the bottom of the window while the row runs past
it, and what it says after a save stays there too. The second picture is a
save that needs a restart. (These pictures show the whole row, so the bar sits
at its end.)

<img src="shots-round-5/kb-unsaved-1440.png" width="49%"> <img src="shots-round-5/kb-saved-restart-1440.png" width="49%">
<img src="shots-round-5/kb-unsaved-700.png" width="30%"> <img src="shots-round-5/kb-saved-restart-700.png" width="30%"> <img src="shots-round-5/kb-unsaved-375.png" width="17%"> <img src="shots-round-5/kb-saved-restart-375.png" width="17%">

When a save fails in the long row:

<img src="shots-round-5/kb-save-failed-1440.png" width="45%"> <img src="shots-round-5/kb-save-failed-700.png" width="33%"> <img src="shots-round-5/kb-save-failed-375.png" width="18%">

Single sign-on while it is not verified:

<img src="shots-round-5/sso-unverified-1440.png" width="45%"> <img src="shots-round-5/sso-unverified-700.png" width="33%"> <img src="shots-round-5/sso-unverified-375.png" width="18%">

Marketplace, and "What agents are told" with its "Edit description" at the end
of the row:

<img src="shots-round-5/marketplace-1440.png" width="49%"> <img src="shots-round-5/told-1440.png" width="49%">
<img src="shots-round-5/marketplace-700.png" width="30%"> <img src="shots-round-5/told-700.png" width="30%"> <img src="shots-round-5/marketplace-375.png" width="17%"> <img src="shots-round-5/told-375.png" width="17%">

## 4. App registrations, open

<img src="shots-round-5/apps-1440.png" width="100%">
<img src="shots-round-5/apps-700.png" width="58%"> <img src="shots-round-5/apps-375.png" width="31%">

All well, nothing registered yet, and the list could not be loaded:

<img src="shots-round-5/apps-ok-1440.png" width="45%"> <img src="shots-round-5/apps-ok-700.png" width="33%"> <img src="shots-round-5/apps-ok-375.png" width="18%">

<img src="shots-round-5/apps-empty-1440.png" width="45%"> <img src="shots-round-5/apps-empty-700.png" width="33%"> <img src="shots-round-5/apps-empty-375.png" width="18%">

<img src="shots-round-5/apps-error-1440.png" width="45%"> <img src="shots-round-5/apps-error-700.png" width="33%"> <img src="shots-round-5/apps-error-375.png" width="18%">

Long names wrap to two lines, then cut:

<img src="shots-round-5/apps-long-1440.png" width="45%"> <img src="shots-round-5/apps-long-700.png" width="33%"> <img src="shots-round-5/apps-long-375.png" width="18%">

## 5. Extend 1 year

While it runs, after it, and when it fails. After it, the row says there is
nothing to change in the agent.

<img src="shots-round-5/apps-extending-1440.png" width="45%"> <img src="shots-round-5/apps-extending-700.png" width="33%"> <img src="shots-round-5/apps-extending-375.png" width="18%">

<img src="shots-round-5/apps-extended-1440.png" width="45%"> <img src="shots-round-5/apps-extended-700.png" width="33%"> <img src="shots-round-5/apps-extended-375.png" width="18%">

<img src="shots-round-5/apps-extend-failed-1440.png" width="45%"> <img src="shots-round-5/apps-extend-failed-700.png" width="33%"> <img src="shots-round-5/apps-extend-failed-375.png" width="18%">

## 6. The menu

Three actions. The two that cost something end in "..." and ask first.

<img src="shots-round-5/apps-menu-1440.png" width="45%"> <img src="shots-round-5/apps-menu-700.png" width="33%"> <img src="shots-round-5/apps-menu-375.png" width="18%">

## 7. Register app

The dialog, empty and filled for an agent that is not Copilot:

<img src="shots-round-5/apps-register-1440.png" width="49%"> <img src="shots-round-5/apps-register-other-1440.png" width="49%">
<img src="shots-round-5/apps-register-700.png" width="30%"> <img src="shots-round-5/apps-register-other-700.png" width="30%"> <img src="shots-round-5/apps-register-375.png" width="17%"> <img src="shots-round-5/apps-register-other-375.png" width="17%">

While it runs, and when it fails:

<img src="shots-round-5/apps-registering-1440.png" width="49%"> <img src="shots-round-5/apps-register-failed-1440.png" width="49%">
<img src="shots-round-5/apps-registering-700.png" width="30%"> <img src="shots-round-5/apps-register-failed-700.png" width="30%"> <img src="shots-round-5/apps-registering-375.png" width="17%"> <img src="shots-round-5/apps-register-failed-375.png" width="17%">

## 8. The secret, shown once

After Register. The secret leads alone. The other values wait in one closed
row, shown open in the second picture.

<img src="shots-round-5/apps-reveal-1440.png" width="49%"> <img src="shots-round-5/apps-reveal-values-1440.png" width="49%">
<img src="shots-round-5/apps-reveal-700.png" width="30%"> <img src="shots-round-5/apps-reveal-values-700.png" width="30%"> <img src="shots-round-5/apps-reveal-375.png" width="17%"> <img src="shots-round-5/apps-reveal-values-375.png" width="17%">

After "Done: I've saved it" the new registration is at the top of the list:

<img src="shots-round-5/apps-registered-1440.png" width="45%"> <img src="shots-round-5/apps-registered-700.png" width="33%"> <img src="shots-round-5/apps-registered-375.png" width="18%">

## 9. New secret

It asks first, and says who cannot sign in until the new secret is in the
agent. Then the same dialog as after Register, saying that only the secret
changed.

<img src="shots-round-5/apps-confirm-secret-1440.png" width="49%"> <img src="shots-round-5/apps-reveal-other-1440.png" width="49%">
<img src="shots-round-5/apps-confirm-secret-700.png" width="30%"> <img src="shots-round-5/apps-reveal-other-700.png" width="30%"> <img src="shots-round-5/apps-confirm-secret-375.png" width="17%"> <img src="shots-round-5/apps-reveal-other-375.png" width="17%">

## 10. Show client ID and URLs

The values again, any time. The secret is not among them: it is shown once.

<img src="shots-round-5/apps-values-1440.png" width="45%"> <img src="shots-round-5/apps-values-700.png" width="33%"> <img src="shots-round-5/apps-values-375.png" width="18%">

## 11. Remove registration

It asks first, and says who loses access and when it was last used.

<img src="shots-round-5/apps-confirm-remove-1440.png" width="45%"> <img src="shots-round-5/apps-confirm-remove-700.png" width="33%"> <img src="shots-round-5/apps-confirm-remove-375.png" width="18%">

## What it costs

- **It changes an existing page, not only the new section.** The rows, a Save
  per section and a status for each of the five existing sections are work on
  the Deployment page as it ships today. That is more work than the App
  registrations section itself.
- **First-run setup is a different case.** The same form is the setup screen a
  new deployment opens on, where everything is needed in order. It stays open
  there. That screen is not drawn.
- **Open sections are still long.** Knowledge and Single sign-on open to about
  a screen and a half. Shortening them means cutting their help text, which
  this mock does not touch.
- **One row at a time.** An admin who wants two sections side by side cannot
  have them. It is how the rows on External agent access already work.
- **The arrow.** A closed row points right, as the product's rows do today.
  Fresh readers expected a new page, not a row that opens in place. Changing
  the arrow would change it on External agent access too.
- **Who uses a registration is no longer on every row.** It is said on the
  broken one, and in the two confirms before an action would cost those
  people. That is what took the small lines from 10 to 4.

## The audit (audit-ux)

The mock was audited with the `audit-ux` skill, version 0.6.0. The builder never
judged its own work: each verdict below is by a fresh reviewer who saw none of
the builder's notes and judged the bar again from nothing, with fresh cold
readers (models that saw one picture and four questions, and nothing else). It
is an expert inspection of a static mock, not a user test.

| Round | Verdict | What failed | Report |
| --- | --- | --- | --- |
| Audit | Not done, 5 of 8 | Rows piled up when several were open; the row statuses; Save had no states | [short-page/](audit-2026-12-04/short-page/AUDIT.md) |
| Recheck 1 | Not done, 7 of 8 | The Marketplace status | [short-page-recheck/](audit-2026-12-04/short-page-recheck/AUDIT.md) |
| Recheck 2 | Not done, 7 of 8 | The open Knowledge row with an edit | [short-page-recheck-2/](audit-2026-12-04/short-page-recheck-2/AUDIT.md) |
| Recheck 3 | **Ready to show, 8 of 8** | Nothing. Five small findings left open | [short-page-recheck-3/](audit-2026-12-04/short-page-recheck-3/AUDIT.md) |

From the first audit on, the App registrations section and its dialogs passed
their checks. Every failure was in the rows around them. Every finding and what
happened to it: [STATUS.md](audit-2026-12-04/STATUS.md). Each report folder
also has an `index.html` with every capture.

**What the audits changed, in short.** One row open at a time, where the first
build let them pile up. Every status starts with its state, and the closed App
registrations row names the app. On a new deployment, what can wait says
"Optional". Save is blue only with an edit, stays in the window while its row
runs past it, and has drawn states for saving, saved, saved but needing a
restart, and failed. An open row's head is the title and the arrow only. A
link that names a section opens its row. The row's menu holds actions only.

**After "Ready to show".** The last reviewer left five small findings (F77 to
F81), none failing a row, and said a quick check would do for them. All five
are closed in the pictures above. The quick check, twelve fresh readers, is in
[short-page-quick-check.md](audit-2026-12-04/short-page-quick-check.md). So the
verdict is on build `f9e6fe66`, and the pictures are that build plus these
wording changes:

- A closed row with an edit says "Unsaved changes. Saved: records kept 365
  days". This last wording was written after the quick check, and no reader
  has seen it.
- Beside Save, the Audit log says "Not saved, still 365 days".
- The secret dialog's closed row starts "Needed too:".
- The blurb says "Extending adds a year from today and keeps the same secret."
- The Save bar has no shadow.

**Measured, at 1440, 700 and 375:** the page with all rows closed fits one
screen in every state; one row open after each click; no sideways scroll, no
cut text and no console error in any state; Save's button in the same place in
every Audit log state; nothing reached by keyboard is left under the Save bar.

**How narrow it is.** The row that took four rounds is "little to read". It is
counted per reader: no reader may list more than one thing in the proposal
that they could not read. In the last round none of 85 did. Counted more
strictly (every item any reader listed), it would still fail, and the last
report says so. What readers who have never seen the product still ask most:

- What "Marketplace", "What agents are told" and "App registrations" are.
  These are the existing section titles and the name you chose. The statuses
  were reworded five times and do not answer it; a title or a line of help
  would.
- Whether the row opens in place. The arrow points right, as the product's
  rows do today, and most readers expected a new page.
- On a new deployment, whether setup is finished. Nothing above the rows says.

## What was not done

- No real person tried the screen, and nothing ran against a server. The rows
  open and close in the mock; Save and every button in App registrations do
  nothing when clicked, and typing in a field does not turn Save on. Those
  states are drawn, one per address.
- Not drawn: the first-run setup screen, leaving the page with an unsaved
  edit, two rows with edits at once, the app's frame around the page.
- Chromium only; no screen reader, no real phone.
- The mock rearranges the real page in the browser. A product version builds
  the rows into the Deployment page and gives each form section its own save.
  That is new work on a page that ships today.

## Still open for you

1. **Which existing clients the list shows.** Only those with a secret? And
   what happens to the self-registered ones, such as Claude's?
2. **One ticket or two.** The rows change the Deployment page for every
   admin and are more work than the App registrations section. They could be
   their own ticket, with App registrations going in as one more row.
3. **The section titles.** Fresh readers could not place "Marketplace" and
   "What agents are told" from the title and a status alone. Renaming them, or
   one line of help above the rows, is a product decision this mock did not
   take.
4. **The arrow.** Keep the product's right-pointing arrow on these rows, or
   change it for all closed rows, External agent access included.

## To approve

If the pictures are right, say so and I will write the ticket from them. If not,
say what to change; nothing here is product code yet.
