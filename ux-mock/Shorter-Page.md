# A shorter Deployment page

A proposal in pictures, drawn from the owner's review of
[UX-Mock.md](UX-Mock.md): the page is very long, could sections start closed,
and the App registrations section has more small lines than other pages.

**Not audited.** The "Ready to show, 8 of 8" verdict belongs to the long page in
UX-Mock.md. What is here had one quick check with four fresh readers, nothing
more. Nothing here is product code, and this branch is never merged.

All pictures: [shots-round-4/](shots-round-4/), at 1440, 700 and 375.

## What was measured

The Deployment page with the audited section, in a 1440 by 900 window, is 3,390
pixels tall: 3.8 screens. On a phone (375 by 812) it is 5.3 screens.

| Section | Height at 1440 | Share of the page | Words of help |
| --- | --- | --- | --- |
| Knowledge, skills & tools | 950 | 28% | 173 |
| Single sign-on | 793 | 23% | 117 |
| App registrations (audited) | 451 | 13% | 27 |
| Marketplace | 275 | 8% | 60 |
| Audit log | 234 | 7% | 55 |
| What agents are told | 184 | 5% | 36 |

So the length is not in the Audit log. Closing only the Audit log would take
about 190 pixels off, under 6% of the page. Half the page is the first two
sections.

On the small lines: by words, App registrations is the lightest section on the
page. But under its title it had 10 small grey lines (two under every
registration, a group label, two field labels, the blurb), which is more per
item than any sibling. That part of the feedback holds.

## What was found online

- Nielsen Norman Group, [Accordions on
  Desktop](https://www.nngroup.com/articles/accordions-on-desktop/): closed
  sections work "when users need only a few pieces of information on the page"
  and when sections are independent. Show everything when people need most of
  the page. Headings must say what is inside, crucial information must not hide
  in a closed panel, and several sections should be able to stay open.
- A practitioner guide to [settings page
  patterns](https://www.saasui.design/blog/saas-settings-page-ux-patterns): a
  single scrolling page "gets unwieldy once there are many groups"; a left
  sidebar with sub-pages scales furthest; tabs suit a few sections.
- Not found: a source that describes how named products lay out their
  deployment settings. The searches returned screenshots without descriptions,
  so no claim is made here about any one product.

An admin opens Deployment for one thing at a time (fix sign-in, change how long
the log is kept, extend a secret), and the six sections do not depend on each
other. That is the case the research says closed sections suit.

## The proposal

**1. Every section is a closed row: a title and one status.** The same row the
product already uses on External agent access. The status is what keeps a
closed row honest: it says the value, or the problem.

<img src="shots-round-4/closed-1440.png" width="100%">
<img src="shots-round-4/closed-700.png" width="58%"> <img src="shots-round-4/closed-375.png" width="31%">

The whole page now fits one screen, at every width. A secret that needs the
admin shows on the first screen, in red or with the dot:

<img src="shots-round-4/closed-soon-1440.png" width="45%"> <img src="shots-round-4/closed-soon-700.png" width="33%"> <img src="shots-round-4/closed-soon-375.png" width="18%">

So the line at the top of the page, decided on 6 December for the long page, is
no longer needed here and is not drawn.

**2. One row opens at a time, with its own Save.** Today the first three
sections share one "Save and continue" at the bottom of the form. With rows,
the open one carries a "Save".

<img src="shots-round-4/audit-1440.png" width="100%">
<img src="shots-round-4/audit-700.png" width="58%"> <img src="shots-round-4/audit-375.png" width="31%">

The two long sections, open. Their content is unchanged: this proposal does not
touch their fields or their help text.

<img src="shots-round-4/kb-1440.png" width="49%"> <img src="shots-round-4/sso-1440.png" width="49%">
<img src="shots-round-4/kb-700.png" width="30%"> <img src="shots-round-4/sso-700.png" width="30%"> <img src="shots-round-4/kb-375.png" width="17%"> <img src="shots-round-4/sso-375.png" width="17%">

"What agents are told", open:

<img src="shots-round-4/told-1440.png" width="45%"> <img src="shots-round-4/told-700.png" width="33%"> <img src="shots-round-4/told-375.png" width="18%">

**3. A leaner App registrations.** One line under each name. The form that adds
one is behind a single button.

<img src="shots-round-4/apps-1440.png" width="100%">
<img src="shots-round-4/apps-700.png" width="58%"> <img src="shots-round-4/apps-375.png" width="31%">

| | Audited | Leaner |
| --- | --- | --- |
| Small lines under the title | 10 | 4 |
| Height at 1440 | 451 | 347 |
| Height at 375 | 699 | 454 |

What changed:

- **One line per registration**, the secret's state. How many people a
  registration serves is said where it matters: on the broken one ("sign-ins
  fail for 14 people"), in the row's menu, and in the Remove confirm.
- **"Register app" opens a small dialog** with the two fields. The group label
  and the field labels leave the page; in a dialog, labels are expected.
- **Kept: "Extending keeps the same secret."** It was cut first. Two fresh
  readers then could not tell Extend from New secret. With it back, the next
  reader answered right. It stays.

After "Extend 1 year", and with nothing registered yet:

<img src="shots-round-4/apps-extended-1440.png" width="49%"> <img src="shots-round-4/apps-empty-1440.png" width="49%">
<img src="shots-round-4/apps-extended-700.png" width="30%"> <img src="shots-round-4/apps-empty-700.png" width="30%"> <img src="shots-round-4/apps-extended-375.png" width="17%"> <img src="shots-round-4/apps-empty-375.png" width="17%">

The menu, with who uses the registration above its actions:

<img src="shots-round-4/apps-menu-1440.png" width="45%"> <img src="shots-round-4/apps-menu-700.png" width="33%"> <img src="shots-round-4/apps-menu-375.png" width="18%">

Register app, empty and filled for an agent that is not Copilot:

<img src="shots-round-4/apps-register-1440.png" width="49%"> <img src="shots-round-4/apps-register-other-1440.png" width="49%">
<img src="shots-round-4/apps-register-700.png" width="30%"> <img src="shots-round-4/apps-register-other-700.png" width="30%"> <img src="shots-round-4/apps-register-375.png" width="17%"> <img src="shots-round-4/apps-register-other-375.png" width="17%">

The dialogs for the secret, the setup values and the two confirms are as in
UX-Mock.md.

**The leaner section alone, on the long page as it is today.** For the case
where the page itself stays as it is: 104 pixels shorter, and the page is still
3.7 screens.

<img src="shots-round-4/lean-long-1440.png" width="45%"> <img src="shots-round-4/lean-long-700.png" width="33%"> <img src="shots-round-4/lean-long-375.png" width="18%">

## What it costs

- **It changes an existing page, not only the new section.** The rows, a Save
  per section and a status line for each of the five existing sections are work
  on the Deployment page as it ships today. That is larger than the App
  registrations ticket and could be its own.
- **First-run setup is a different case.** The same form is the setup screen a
  new deployment opens on, where everything is needed in order. It would stay
  open there.
- **Open sections are still long.** Knowledge is 1.5 screens open and Single
  sign-on 1.4 (2.0 and 1.7 on a phone). Their help text was not touched.
- **One reader wanted the usage on the row**, not in the menu, before choosing
  Remove. One reader is a hint, not a finding.
- **One row at a time** is how the product's rows work today. The research
  above prefers letting several stay open.

## Quick check

Four fresh readers, one picture each at 1440, the audit's four questions.

- **All rows closed:** "It reads as a health overview that you click into for
  detail." First action: the App registrations row, "the only status in red".
  Not understood: what "Marketplace: Registered" and "What agents are told:
  Description set" mean. Both are existing sections.
- **App registrations open, without the "Extending keeps" sentence:** first
  action right. Asked whether Copilot needs changing afterwards: "I think no,
  but the page never says so outright."
- **The menu, same build:** "Extend 1 year versus New secret. I cannot tell the
  difference." And the usage line "sits inside the menu like a menu item but it
  is information".
- **App registrations open, sentence back:** "No, I do not expect to change
  anything in Microsoft Copilot. The line under the section title says
  'Extending keeps the same secret.'"

## How it is drawn

The mock rearranges the real Deployment page in the browser after it renders
(`packages/core-frontend/src/mock/shortDeploymentPage.ts`), so an open row shows
the page's real content. A product version would build the rows into the page.

- `?v=short` every section a closed row; `&o=kb|sso|audit|marketplace|told|apps`
  opens one.
- `?v=lean` the leaner section on the page as it is.
- Without `v`, the audited design.

`node ux-mock/shoot-short.mjs` retakes these pictures.

## To decide

1. **The page as closed rows?** If yes: as part of this work, or its own
   ticket, with App registrations going in as one more row.
2. **The leaner App registrations?** It can go on the long page or the short
   one.
3. **If the page becomes rows:** drop the line at the top, since the row shows
   the problem on the first screen.

Whichever is chosen gets a full audit by a fresh reviewer before it is called
ready.
