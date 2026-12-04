# UX mock: App registrations on External agent access

A mock for review. Nothing here is product code, and this branch is never merged.
The pictures are the real External agent access page on canned data, with the
proposed row added for admins. Background and the reason for the work are in
[HANDOFF.md](HANDOFF.md).

Every screen is shown at three widths: 1440 (cropped to the page's 800px
column), 700 and 375. All 72 files are in [shots-round-2/](shots-round-2/).
The mock is static: each picture is one state, reached by its address, and the
new row's buttons do nothing when clicked.

## The proposal in six points

- A fourth row, "App registrations", for admins only, under the two rows that
  are there today.
- Closed, its right side says the worst state: "1 secret expired", "1 secret
  expires soon", or "3 active".
- Open: one hint line, then the list, then the form that adds one. Where a
  secret can be extended, the hint adds "Extending keeps the same secret."
- Each registration says its secret's state first, in words. One button,
  "Extend 1 year", only where a secret is running out or has run out. The rest
  is in the "..." menu: New secret, Show setup values, Remove registration.
- After "Extend 1 year" the row says what happened and that nothing changes in
  the agent.
- Register and "New secret..." open "Save this secret now": the secret alone,
  the values that never change in one closed row.

## 1. Today

The page as it is in 0.44.0. Admin view.

<img src="shots-round-2/today-1440.png" width="100%">
<img src="shots-round-2/today-700.png" width="58%"> <img src="shots-round-2/today-375.png" width="31%">

## 2. What a member sees

No change. The new row is for admins only. The audit compared this picture with
"today" and found them identical at all three widths.

<img src="shots-round-2/member-1440.png" width="100%">
<img src="shots-round-2/member-700.png" width="58%"> <img src="shots-round-2/member-375.png" width="31%">

## 3. The new row, closed, when something needs the admin

The admin sees the problem without opening anything.

<img src="shots-round-2/closed-1440.png" width="100%">
<img src="shots-round-2/closed-700.png" width="58%"> <img src="shots-round-2/closed-375.png" width="31%">

## 4. The new row, closed, when all is well

Same wording as the API keys row above it.

<img src="shots-round-2/closed-ok-1440.png" width="100%">
<img src="shots-round-2/closed-ok-700.png" width="58%"> <img src="shots-round-2/closed-ok-375.png" width="31%">

## 5. Open

One expired secret, one that expires in 12 days, one that is fine. The list
comes first, because an admin returns here to keep a registration working. The
form that adds one sits under it, under its own small label. "Expires soon" is
a dot and plain words. On a phone the secret's state gets its own line, the fix
drops under the text and the menu stays in the row's top corner.

<img src="shots-round-2/open-1440.png" width="100%">
<img src="shots-round-2/open-700.png" width="58%"> <img src="shots-round-2/open-375.png" width="31%">

## 5b. Variant: registrations never expire

The same screen if a registration made here has no expiry, like an API key on
the same page (open question 1). The secret line gives way to "Registered",
"Extend 1 year" and both warning states go away, and the closed row always
reads "3 active". The menu and the dialogs stay as they are.

| Open, as mocked (expires after a year) | Variant (never expires) |
| --- | --- |
| <img src="shots-round-2/open-1440.png"> | <img src="shots-round-2/open-no-expiry-1440.png"> |
| <img src="shots-round-2/open-700.png"> | <img src="shots-round-2/open-no-expiry-700.png"> |
| <img src="shots-round-2/open-375.png" width="70%"> | <img src="shots-round-2/open-no-expiry-375.png" width="70%"> |

## 6. Extend 1 year

While it runs, the button says so and is off.

<img src="shots-round-2/extending-1440.png" width="45%"> <img src="shots-round-2/extending-700.png" width="33%"> <img src="shots-round-2/extending-375.png" width="18%">

Done. The row says what happened and that nothing changes in Copilot: the same
secret works again. The row's summary falls back to the next worst state.

<img src="shots-round-2/extended-1440.png" width="100%">
<img src="shots-round-2/extended-700.png" width="58%"> <img src="shots-round-2/extended-375.png" width="31%">

If it fails, the registration's own line says so and the button is back.

<img src="shots-round-2/extend-failed-1440.png" width="45%"> <img src="shots-round-2/extend-failed-700.png" width="33%"> <img src="shots-round-2/extend-failed-375.png" width="18%">

## 7. The menu on a registration

Open on the second row. On a phone the menu opens under its button and covers
part of the row, as the app's other menus do.

<img src="shots-round-2/menu-1440.png" width="100%">
<img src="shots-round-2/menu-700.png" width="58%"> <img src="shots-round-2/menu-375.png" width="31%">

## 8. New secret asks first

The current secret stops working at once, so the product's own confirm says so.

<img src="shots-round-2/confirm-secret-1440.png" width="45%"> <img src="shots-round-2/confirm-secret-700.png" width="33%"> <img src="shots-round-2/confirm-secret-375.png" width="18%">

## 9. Remove registration asks first

<img src="shots-round-2/confirm-remove-1440.png" width="45%"> <img src="shots-round-2/confirm-remove-700.png" width="33%"> <img src="shots-round-2/confirm-remove-375.png" width="18%">

## 10. Show setup values

The values that never change, any time, without the secret.

<img src="shots-round-2/values-1440.png" width="45%"> <img src="shots-round-2/values-700.png" width="33%"> <img src="shots-round-2/values-375.png" width="18%">

## 11. Registering

Register is off until there is a name. Copilot's redirect address is always the
same, so it is not asked for. Another agent needs it, so the choice reveals a
second field, and Register waits for both. On a phone the two fields take a
line each.

<img src="shots-round-2/other-1440.png" width="100%">
<img src="shots-round-2/other-700.png" width="58%"> <img src="shots-round-2/other-375.png" width="31%">

While it runs:

<img src="shots-round-2/registering-1440.png" width="45%"> <img src="shots-round-2/registering-700.png" width="33%"> <img src="shots-round-2/registering-375.png" width="18%">

If it fails, the name stays in the field and the failure is said under it:

<img src="shots-round-2/register-failed-1440.png" width="45%"> <img src="shots-round-2/register-failed-700.png" width="33%"> <img src="shots-round-2/register-failed-375.png" width="18%">

## 12. Save this secret now

Opens after Register and after "New secret...". The secret is the one thing
shown once, so it stands alone. It has no close button: the only way out is
"Done: I've saved it". On a phone a long value wraps so it is shown whole.

<img src="shots-round-2/reveal-1440.png" width="100%">
<img src="shots-round-2/reveal-700.png" width="58%"> <img src="shots-round-2/reveal-375.png" width="31%">

With the closed row opened:

<img src="shots-round-2/reveal-values-1440.png" width="45%"> <img src="shots-round-2/reveal-values-700.png" width="33%"> <img src="shots-round-2/reveal-values-375.png" width="18%">

For an agent that is not Copilot, the hint names "the agent" instead:

<img src="shots-round-2/reveal-other-1440.png" width="45%"> <img src="shots-round-2/reveal-other-700.png" width="33%"> <img src="shots-round-2/reveal-other-375.png" width="18%">

## 13. Where a new registration lands

First in the list, "Not used yet".

<img src="shots-round-2/registered-1440.png" width="45%"> <img src="shots-round-2/registered-700.png" width="33%"> <img src="shots-round-2/registered-375.png" width="18%">

## 14. The edges

No registrations yet:

<img src="shots-round-2/empty-1440.png" width="45%"> <img src="shots-round-2/empty-700.png" width="33%"> <img src="shots-round-2/empty-375.png" width="18%">

The list could not be loaded, row open and row closed:

<img src="shots-round-2/error-1440.png" width="45%"> <img src="shots-round-2/error-700.png" width="33%"> <img src="shots-round-2/error-375.png" width="18%">

<img src="shots-round-2/closed-error-1440.png" width="45%"> <img src="shots-round-2/closed-error-700.png" width="33%"> <img src="shots-round-2/closed-error-375.png" width="18%">

Long names take a second line and are cut after it, with the whole name on
hover. The name field takes 200 characters at most, like the API keys field.

<img src="shots-round-2/long-1440.png" width="45%"> <img src="shots-round-2/long-700.png" width="33%"> <img src="shots-round-2/long-375.png" width="18%">

## The audit (audit-ux)

The mock was audited with the `audit-ux` skill, version 0.6.0. The builder did
not judge its own work: two fresh reviewers did, each without the builder's
notes. It is an expert inspection of a static mock, not a user test.

| Step | Who | Result | Where |
| --- | --- | --- | --- |
| Audit | Fresh reviewer 1 | **Not done, 3 of 8.** No redesign needed | [AUDIT.md](audit-2026-12-04/AUDIT.md) |
| Fixes | Builder | F01 to F11 changed in the mock | this page |
| Recheck | Fresh reviewer 2 | **Not done, 6 of 8** | [recheck/AUDIT.md](audit-2026-12-04/recheck/AUDIT.md) |
| Repairs, quick check | Builder, three fresh readers | Not a verdict | [quick-check.md](audit-2026-12-04/quick-check.md) |

**Where it stands: Not done.** The last verdict is 6 of 8, and a quick check is
not a verdict. Per finding: [STATUS.md](audit-2026-12-04/STATUS.md).

The two rows the recheck failed:

- **One focus** fails on one number. "Show setup values" shows four things to
  copy at one weight, and the secret dialog shows five once its closed row is
  opened. The budget fails at three. The reviewer could not settle this and
  neither can the builder: it is question 5 below.
- **Little to read** failed on three wordings. All three were repaired after
  the recheck, and the quick check read them right (see below). What readers
  still do not understand belongs to the questions on place and name.

What the first audit found in the mock, and what was changed:

| Finding | What was wrong | What changed |
| --- | --- | --- |
| F01 | The dialog showed five values to copy at one weight, the one-time secret second | The secret stands alone. The other four wait in one closed row (screen 12) |
| F02 | With a secret expired, the add form sat above the one to repair | The list leads, the form is under it (screen 5) |
| F03 | The switch read as tabs over the list | It sits with the form, under a "New registration" label |
| F04 | Nothing said what "Extend 1 year" did to the secret | Before: the hint says "Extending keeps the same secret." After: the row says nothing changes in the agent (screen 6) |
| F05 | A long name ran over the button, and off the page on a phone | Two lines, then cut, whole on hover, 200 characters at most (screen 14) |
| F06 | "Expires soon" was amber text at 2.81 to 1 | A dot and plain words |
| F07 | Register looked ready with an empty name | Off until filled |
| F08 | Menu items had no icons, "Remove..." did not name its object | Icons, "Remove registration..." (screen 7) |
| F09 | "14 people signed in": ever or now? | "14 users so far" |
| F10 | Dates written by hand in another order than the product's | The page's own formatter |
| F11 | Confirm, waiting, failed and landing states were not drawn | Eleven new states (screens 6, 8 to 14) |

What the recheck added, all small, and what was done after it:

| Finding | What was wrong | What changed |
| --- | --- | --- |
| F16 | Four and five things to copy in the two value views | Nothing. Question 5 |
| F17 | The dialog's hint ran to two lines and no longer said where the secret goes | One line: "Paste it into Microsoft Copilot's OAuth settings now. It is not shown again." The title names the registration |
| F18 | A failed extend was a banner above the list, pushing the list down | Said on the registration's own line |
| F19 | The extended row grew and moved the next button | One line at 1440. At 700 and on a phone it still takes a second line |
| F20 | Long names with spaces were cut after one line | Two lines, then cut |

Four findings (F12 to F15) are in the existing page, not the mock. They are in
the reports and were left alone.

**The quick check after the repairs.** Three fresh readers, one picture each:

- Asked whether anything must change in Copilot after extending, the reader of
  the open row said no, from "Extending keeps the same secret".
- "14 users so far" was read as a running total of people who signed in
  through that registration.
- The reader of the failed extend named what happened and to which item.
- The reader of the dialog said the secret cannot be shown again, the setup
  values can, and the secret goes into Microsoft Copilot's OAuth settings.

What readers still asked, in every round:

- How "Connect another agent" at the top differs from "New registration" at
  the bottom, and how API keys differ from app registrations (question 2).
- What an app registration is, from the closed row alone (question 3).
- Where in Copilot the OAuth settings are. The mock does not say: that screen
  is Microsoft's and differs per Copilot product.

What the evidence says about the open questions, without deciding them:

- **Expiry.** With expiry, readers went straight to the right fix. The variant
  without it has no fix button, no warning states and no question about what
  extending does.
- **Place.** A member's page does not change by one pixel and the admin's page
  stays one screen. But the page then has three things that sound like "add an
  agent".
- **Name.** The reader who saw only the closed row did not understand "App
  registrations". Readers who saw the hint line under it did.
- **Which clients.** One reader looked for Claude in the list and did not find
  it.

One fact checked for F04, by the builder and again by the second reviewer: in
the MCP SDK the product uses (1.30.0), a secret is refused only while its
expiry date is in the past. Moving the date forward makes the same secret valid
again, so "Extending keeps the same secret" is true as long as the product only
moves the date.

## What was not done

- No real person tried the screen, and nothing was tested in the product: the
  mock's buttons do nothing.
- No full recheck after the last repairs. The reviewer advised running one only
  once question 5 is answered, since the failing row cannot pass before.
- Keyboard use of the menu, where focus goes when a layer closes, and what a
  browser that refuses the clipboard shows were not reached.
- In the product, the dialog's values should stay fields that can be selected
  from the keyboard and still grow on a phone. The mock uses the wrapping block
  instead, because the field does not grow.
- At 700 wide the hint with "Extending keeps the same secret." takes two lines.

## Open questions

1. **Expiry.** A year with a warning and "Extend 1 year" (screens 5 and 6), or
   no expiry at all for registrations made here, like API keys on the same
   page (screen 5b)?
2. **Place.** This row on External agent access, as asked, or a card on the
   Deployment page, where the other workspace-wide setting ("What agents are
   told") went in 0.44.0?
3. **Name.** "App registrations" is Microsoft's own term for this object. Keep
   it, or another name?
4. **Which clients the list shows.** Only those with a secret? And what happens
   to the self-registered ones, such as Claude's?

One more, raised by the audit, and the only thing its "one focus" row still
fails on:

5. **Four setup values to copy.** "Show setup values" shows four values, each
   with its own copy button (screen 10). The audit's budget allows one thing
   to copy at a time. Keep four, since Copilot's form asks for each one
   separately, or one block with one copy button? The reviewer recommends
   keeping four.
