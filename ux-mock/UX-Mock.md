# UX mock: App registrations on the Deployment page

A mock for review. Nothing here is product code, and this branch is never merged.
The pictures are the real Deployment page on canned data, with the proposed
"App registrations" section added for admins, next to "What agents are told".
Background and the reason for the work are in [HANDOFF.md](HANDOFF.md).

Every state is shown at three widths: 1440, 700 and 375. Each picture shows the
section with "What agents are told" above it, so you can see where it sits; the
first two show the whole page. All files are in [shots-round-3/](shots-round-3/). The mock is
static: each picture is one state, reached by its address, and the section's
buttons do nothing when clicked.

## What you decided on 6 December

| Question | Your answer | Where you see it |
| --- | --- | --- |
| Setup values | One copy button per value, plus the Base URL, in the order and with the labels of Microsoft's form | Screens 9 and 11 |
| Place | The Deployment page, next to "What agents are told" | Screen 1 |
| Name | "App registrations" | Every screen |
| Expiry | A year, with "Extend 1 year" | Screens 2 and 3 |
| How an admin finds out | One line at the top of the Deployment page, only while a secret has expired or expires soon | Screen 1b |

External agent access is back to how it is in 0.44.0: the mock no longer
touches it.

## The proposal in seven points

- A card on the Deployment page, built like the page's other cards: a title,
  one blurb, then the content. Beside the title, the worst state: "1 secret
  expired", "1 secret expires soon" or "3 active".
- While a secret has expired or expires soon, one line at the top of the page
  names the registration, with "Go to it". Nothing shows when all is well.
- The list first, then the form that adds one, under "New registration".
- Each registration says its secret's state first, in words. One button,
  "Extend 1 year", only where a secret is running out or has run out. The rest
  is in the "..." menu: New secret, Show setup values, Remove registration.
- Extending keeps the same secret, and the blurb and the row both say so.
- Register and "New secret..." open "Save the secret for ... now": where it
  goes (Teams Developer Portal, linked), the secret alone, and the other values
  in one closed row.
- The setup values follow Microsoft's own form, field by field: Base URL,
  Client ID, Authorization endpoint, Token endpoint (also the Refresh
  endpoint), Scope.

## 1. Where it sits

The whole Deployment page, today (left) and with the section (right). At 1440
the section starts about three screens down, below the setup form and "What
agents are told".

<img src="shots-round-3/today-1440.png" width="49%"> <img src="shots-round-3/page-1440.png" width="49%">

At 700 and 375:

<img src="shots-round-3/today-700.png" width="24%"> <img src="shots-round-3/page-700.png" width="24%"> <img src="shots-round-3/today-375.png" width="24%"> <img src="shots-round-3/page-375.png" width="24%">

## 1b. The line at the top

The page as it opens, while a secret has expired (red) and while one expires
soon (amber). "Go to it" brings the section into view. When all is well there
is no line, and the page opens as it does today.

<img src="shots-round-3/first-1440.png" width="45%"> <img src="shots-round-3/first-700.png" width="33%"> <img src="shots-round-3/first-375.png" width="18%">

<img src="shots-round-3/first-soon-1440.png" width="45%"> <img src="shots-round-3/first-soon-700.png" width="33%"> <img src="shots-round-3/first-soon-375.png" width="18%">

## 2. The section, one secret expired, one expiring

<img src="shots-round-3/open-1440.png" width="100%">
<img src="shots-round-3/open-700.png" width="58%"> <img src="shots-round-3/open-375.png" width="31%">

## 2b. Variant: registrations never expire

You chose the year, so this is for reference only: the same screen without
expiry.

<img src="shots-round-3/open-no-expiry-1440.png" width="45%"> <img src="shots-round-3/open-no-expiry-700.png" width="33%"> <img src="shots-round-3/open-no-expiry-375.png" width="18%">

## 3. Extend 1 year

While it runs:

<img src="shots-round-3/extending-1440.png" width="45%"> <img src="shots-round-3/extending-700.png" width="33%"> <img src="shots-round-3/extending-375.png" width="18%">

Done. The row says what happened and that nothing changes in the agent: the
same secret works again.

<img src="shots-round-3/extended-1440.png" width="100%">
<img src="shots-round-3/extended-700.png" width="58%"> <img src="shots-round-3/extended-375.png" width="31%">

If it fails, the registration's own line says so, with "Try again".

<img src="shots-round-3/extend-failed-1440.png" width="45%"> <img src="shots-round-3/extend-failed-700.png" width="33%"> <img src="shots-round-3/extend-failed-375.png" width="18%">

## 4. The menu on a registration

<img src="shots-round-3/menu-1440.png" width="100%">
<img src="shots-round-3/menu-700.png" width="58%"> <img src="shots-round-3/menu-375.png" width="31%">

## 5. New secret asks first

<img src="shots-round-3/confirm-secret-1440.png" width="45%"> <img src="shots-round-3/confirm-secret-700.png" width="33%"> <img src="shots-round-3/confirm-secret-375.png" width="18%">

## 6. Remove registration asks first

<img src="shots-round-3/confirm-remove-1440.png" width="45%"> <img src="shots-round-3/confirm-remove-700.png" width="33%"> <img src="shots-round-3/confirm-remove-375.png" width="18%">

## 7. Registering

The two fields have labels that stay when they are filled.

Register is off until there is a name. Copilot's redirect URL is always the
same, so the field stays empty for Copilot. Another agent gives you its own,
filled in here.

<img src="shots-round-3/other-1440.png" width="100%">
<img src="shots-round-3/other-700.png" width="58%"> <img src="shots-round-3/other-375.png" width="31%">

While it runs, and if it fails:

<img src="shots-round-3/registering-1440.png" width="45%"> <img src="shots-round-3/registering-700.png" width="33%"> <img src="shots-round-3/registering-375.png" width="18%">

<img src="shots-round-3/register-failed-1440.png" width="45%"> <img src="shots-round-3/register-failed-700.png" width="33%"> <img src="shots-round-3/register-failed-375.png" width="18%">

## 8. Where a new registration lands

First in the list, "Not used yet".

<img src="shots-round-3/registered-1440.png" width="45%"> <img src="shots-round-3/registered-700.png" width="33%"> <img src="shots-round-3/registered-375.png" width="18%">

## 9. Save the secret

Opens after Register. It names Microsoft's page and its address. The secret is
the one thing shown once, so it stands alone and the keyboard starts on its
copy button. No close button: the only way out is "Done: I've saved it".

<img src="shots-round-3/reveal-1440.png" width="100%">
<img src="shots-round-3/reveal-700.png" width="58%"> <img src="shots-round-3/reveal-375.png" width="31%">

With the closed row opened, the five setup values in Microsoft's order:

<img src="shots-round-3/reveal-values-1440.png" width="45%"> <img src="shots-round-3/reveal-values-700.png" width="33%"> <img src="shots-round-3/reveal-values-375.png" width="18%">

After "New secret..." on an existing registration (here one that is not
Copilot): it says sign-ins fail until the new secret is in the agent, and that
the other values have not changed.

<img src="shots-round-3/reveal-other-1440.png" width="45%"> <img src="shots-round-3/reveal-other-700.png" width="33%"> <img src="shots-round-3/reveal-other-375.png" width="18%">

## 10. Show setup values

The same five values, any time. The secret sits in its place in the order and
says why it is not there.

<img src="shots-round-3/values-1440.png" width="100%">
<img src="shots-round-3/values-700.png" width="58%"> <img src="shots-round-3/values-375.png" width="31%">

## 11. The edges

No registrations yet:

<img src="shots-round-3/empty-1440.png" width="45%"> <img src="shots-round-3/empty-700.png" width="33%"> <img src="shots-round-3/empty-375.png" width="18%">

The list could not be loaded:

<img src="shots-round-3/error-1440.png" width="45%"> <img src="shots-round-3/error-700.png" width="33%"> <img src="shots-round-3/error-375.png" width="18%">

Long names take a second line and are then cut, with the whole name on hover.

<img src="shots-round-3/long-1440.png" width="45%"> <img src="shots-round-3/long-700.png" width="33%"> <img src="shots-round-3/long-375.png" width="18%">

## The audit (audit-ux)

The mock was audited with the `audit-ux` skill, version 0.6.0. The builder never
judged its own work: each verdict below is by a fresh reviewer who saw none of
the builder's notes. Each recheck judged the bar again from nothing, with fresh
cold readers (models that saw only one picture and four questions). It is an
expert inspection of a static mock, not a user test.

| Round | Where the proposal sat | Verdict | Report |
| --- | --- | --- | --- |
| Audit | Row on External agent access | Not done, 3 of 8 | [AUDIT.md](audit-2026-12-04/AUDIT.md) |
| Recheck 1 | Row on External agent access | Not done, 6 of 8 | [recheck/](audit-2026-12-04/recheck/AUDIT.md) |
| Recheck 2 | Row on External agent access | Not done, 7 of 8 | [recheck-2/](audit-2026-12-04/recheck-2/AUDIT.md) |
| Recheck 3 | Section on Deployment, your move | Not done, 5 of 8 | [recheck-3/](audit-2026-12-04/recheck-3/AUDIT.md) |
| Recheck 4 | With the line at the top | Not done, 7 of 8 | [recheck-4/](audit-2026-12-04/recheck-4/AUDIT.md) |
| Recheck 5 | | Not done, 7 of 8 | [recheck-5/](audit-2026-12-04/recheck-5/AUDIT.md) |
| Recheck 6 | | **Ready to show, 8 of 8** | [recheck-6/](audit-2026-12-04/recheck-6/AUDIT.md) |
| Recheck 7 | The build these pictures show | **Ready to show, 8 of 8** | [recheck-7/](audit-2026-12-04/recheck-7/AUDIT.md) |

Every finding and what happened to it: [STATUS.md](audit-2026-12-04/STATUS.md).
Each report folder also has an `index.html` with every capture.

**What the audits changed, in short.** The list comes before the add form. The
secret is shown alone, the other values wait in one closed row. "Extend 1 year"
says before and after that the same secret goes on working. "Expires soon" is a
dot and plain words, not amber text. Long names wrap, then cut. The agent switch
is gone: the redirect URL is one labelled field. Every action that costs
something asks first; every action has a waiting and a failed state. "Go to it"
moves keyboard focus to the section. The dialogs name Microsoft's page and
where New secret is, and after New secret they say only the secret changed.

**Measured, at 1440, 700 and 375:** no sideways scroll and no cut text in any
state; no word alone on a line; focus opens on "Copy client secret" in every
secret dialog; Tab, Enter, Tab from the line lands on the first "Extend 1 year";
the page outside the section and the line is the Deployment page as it is.

**Checked in code:** "Extending keeps the same secret" is true for the sign-in
library the product uses (MCP SDK 1.30.0): a secret is refused only while its
expiry date is in the past, so moving the date makes the same secret work
again. The five setup values match the fields of Microsoft's form.

## What was not done

- No real person tried the screen, and nothing ran against a server: the mock
  is static, and only "Go to it" does something when clicked.
- Not reached: Retry, Undo, the menu by keyboard, Escape in "Show setup values".
- Chromium only; no screen reader, no real phone.
- In the product, the dialog's values should stay fields that can be selected
  from the keyboard and still grow on a phone. The mock uses the wrapping
  block instead.
- The line at the top is placed by the mock. In the product the Deployment page
  would render it, which is a small change to that page.

## Still open for you

1. **Which existing clients the list shows.** Only those with a secret? And
   what happens to the self-registered ones, such as Claude's?

## To approve

If the pictures are right, say so and I will write the ticket from them. If not,
say what to change; nothing here is product code yet.
