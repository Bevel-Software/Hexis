# UX mock: App registrations on External agent access

A mock for review. Nothing here is product code, and this branch is never merged.
The pictures are the real External agent access page on canned data, with the
proposed row added for admins. Background and the reason for the work are in
[HANDOFF.md](HANDOFF.md).

Every screen is shown at three widths: 1440 (cropped to the page's 800px
column), 700 and 375. All files are in [shots-round-2/](shots-round-2/).

## The proposal in five lines

- A fourth row, "App registrations", for admins only, under the two rows that
  are there today.
- Closed, its right side says the worst state: "1 secret expired", "1 secret
  expires soon", or "3 active".
- Open: one hint line, a two-way choice (Microsoft Copilot or another agent),
  a name and Register, then the list.
- Each registration says its secret's state first, in words. One button,
  "Extend 1 year", only where a secret is running out or has run out. The rest
  is in the "..." menu.
- Register and "New secret..." open "Save this secret now" with the five
  values Copilot asks for, each with a copy button.

## 1. Today

The page as it is in 0.44.0. Admin view.

<img src="shots-round-2/today-1440.png" width="100%">
<img src="shots-round-2/today-700.png" width="58%"> <img src="shots-round-2/today-375.png" width="31%">

## 2. What a member sees

No change. The new row is for admins only, so a member's page is the same as
today.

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

One expired secret, one that expires in 12 days, one that is fine. On a phone
the secret's state gets its own line, "Extend 1 year" drops under the text and
the menu stays in the row's top corner.

<img src="shots-round-2/open-1440.png" width="100%">
<img src="shots-round-2/open-700.png" width="58%"> <img src="shots-round-2/open-375.png" width="31%">

## 5b. Variant: registrations never expire

The same screen if a registration made here has no expiry, like an API key on
the same page (open question 1). The secret line gives way to "Registered",
"Extend 1 year" goes away, and the closed row always reads "3 active". The menu
and the dialog stay as they are.

| Open, as mocked (expires after a year) | Variant (never expires) |
| --- | --- |
| <img src="shots-round-2/open-1440.png"> | <img src="shots-round-2/open-no-expiry-1440.png"> |
| <img src="shots-round-2/open-700.png"> | <img src="shots-round-2/open-no-expiry-700.png"> |
| <img src="shots-round-2/open-375.png" width="70%"> | <img src="shots-round-2/open-no-expiry-375.png" width="70%"> |

## 6. Registering another agent

Copilot's redirect address is always the same, so it is not asked for. Another
agent needs it, so the choice reveals a second field. On a phone the two fields
take a line each.

<img src="shots-round-2/other-1440.png" width="100%">
<img src="shots-round-2/other-700.png" width="58%"> <img src="shots-round-2/other-375.png" width="31%">

## 7. The menu on a registration

Open on the second row. On a phone the menu opens under its button and covers
part of the row, as the app's other menus do.

<img src="shots-round-2/menu-1440.png" width="100%">
<img src="shots-round-2/menu-700.png" width="58%"> <img src="shots-round-2/menu-375.png" width="31%">

## 8. After "Extend 1 year" on the expired one

The first row is fine again, its button is gone, and the row's summary falls
back to the next worst state.

<img src="shots-round-2/extended-1440.png" width="100%">
<img src="shots-round-2/extended-700.png" width="58%"> <img src="shots-round-2/extended-375.png" width="31%">

## 9. Save this secret now

Opens after Register and after "New secret...". It has no close button: the
only way out is "Done: I've saved it". On a phone a long value wraps so it is
shown whole.

<img src="shots-round-2/reveal-1440.png" width="100%">
<img src="shots-round-2/reveal-700.png" width="58%"> <img src="shots-round-2/reveal-375.png" width="31%">

## 10. No registrations yet

<img src="shots-round-2/empty-1440.png" width="100%">
<img src="shots-round-2/empty-700.png" width="58%"> <img src="shots-round-2/empty-375.png" width="31%">

## 11. The list could not be loaded

<img src="shots-round-2/error-1440.png" width="100%">
<img src="shots-round-2/error-700.png" width="58%"> <img src="shots-round-2/error-375.png" width="31%">

## What changed since round 1

All 36 screenshots were retaken after the last change and each one was looked
at.

- The two fixes round 1 left unverified hold: the dialog's fields are full
  width and no value is cut at 1440 or 700, and at 375 a row's name is no
  longer cut.
- Dialog at 375: long values (client ID, secret, authorization URL) were cut
  after one line. They now wrap and show whole.
- "Another agent" at 375: the name and redirect fields were squeezed so far
  that both placeholders were cut. Each field now takes its own line.
- List rows at 375: the meta line broke in the middle of a fact ("14 people /
  signed in"), and the "..." button sat in a different place from row to row.
  The secret's state now has its own line, facts stay whole, the button under
  the text is left aligned and the menu is always in the top corner.
- Sample data: two registrations carried the names of real products. They are
  now "Acme Copilot (test)" and "Helpdesk assistant".
- The 700 and 375 pictures are cropped to the content, like the 1440 ones.
- New screen: the never-expires variant in 5b.

## What was not done

- `audit-ux` was not run. It does not exist in the environment this was
  finished in: not as a skill, a command, a script or a plugin.
- The create-ui-design skill and the UX principles page named in the handoff
  are not there either, so the checks of its section 9 were not run against
  the text. What was checked instead: every picture by eye for cut, cramped
  or wrong-state content, and a script check on every screen and width for
  text cut by its box, anything wider than the window, content that still
  scrolls, and console errors. All came back clean.
- In the product, the dialog's values should stay fields that can be selected
  from the keyboard and still grow on a phone. The mock uses the wrapping
  block instead, because the field does not grow.

## Open questions

1. **Expiry.** A year with a warning and "Extend 1 year" (screen 5), or no
   expiry at all for registrations made here, like API keys on the same page
   (screen 5b)?
2. **Place.** This row on External agent access, as asked, or a card on the
   Deployment page, where the other workspace-wide setting ("What agents are
   told") went in 0.44.0?
3. **Name.** "App registrations" is Microsoft's own term for this object. Keep
   it, or another name?
4. **Which clients the list shows.** Only those with a secret? And what happens
   to the self-registered ones, such as Claude's?
