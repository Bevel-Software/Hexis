# UX audit, full recheck: Hexis, the shorter Deployment page with "App registrations" (mock)

**tl;dr:** Not done, 7 of 8, and close. The page is what the owner chose, and the three failing rows of the audit are down to one. Rows now close each other (row 4 passes). Save has its states and a link opens its row (row 6 passes, on the drawn states). Row 5 still fails, narrowly: the Marketplace status is listed by 20 of 26 fresh readers of the closed page, and one reader of 75 lists it together with a second status. Three wording changes and eight reads should clear it. Nothing needs the owner.

**Verdict:** Not done, 7 of 8. Row 5 fails. Rows 1, 2, 3, 4, 6, 7 and 8 pass. Row 5's failing finding is F45, which the audit raised and which is fixed only in part. The verdict is narrow, and section 1 says exactly what it hangs on.

**The one thing:** An admin opens Deployment for one thing at a time, sees on one screen what is set and what needs them, and opens that one row. For this request: see that a secret expired, and extend or replace it.

**The aim:** "A proper interface where an admin can set these registrations up, see when a secret expires, extend it or issue a new one", on "the shorter page": every section a closed row with a title and one status, so the page fits one screen; no line at the top; one line under each registration; "Register app" as one button that opens a dialog (all decided by the owner). **Met?** Yes. Measured: every closed state fits one screen at 1440 by 900, 700 by 900 and 375 by 812, and only one row can be open.

**Keep:**
- Six rows, one status each, one screen. Red only where something is broken, a dot where something waits.
- One row open at a time, with the clicked row kept in view.
- Statuses that start with a state: "Microsoft, verified", "Records kept 365 days", "Optional, off".
- The closed App registrations row naming the app: every reader of an expired or expiring secret opened that row first and knew which app.
- Save off until there is an edit, filled and stuck in view while there is one, "Saving…", "Saved" with the new value in the head, "Could not save. Your change is still here."
- "Extending keeps the same secret." Every reader of the open row used it.
- The Register dialog, the secret dialogs, "Show client ID and URLs" and both confirms.

**Cut list:** Empty. The one item of the audit (F58) is fixed.

**Move list:** Nothing.

**Fix list:**
1. Marketplace status: state only. "On", as the fresh page already says "Optional, off" (F45).
2. The unsaved status says which value is in force (F61).
3. After Save in a long row, "Saved" stays where the button was (F62).
4. Draw one saved state that needs a restart, inside the row (F63).
5. The redirect field, the audit status on a fresh deployment, and the small ones (F52, F67, F64 to F70).

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | Nine of nine readers of the closed page with an expired secret call it an admin settings page with a status per row and open App registrations first (D0 to D4, E6, E7; D17, D18 with a long name). Three of three open it for a secret that expires soon, four of four open Single sign-on when it is unverified, three of three open Audit log for an unsaved edit. Seven of seven readers of the open row press "Extend 1 year" on the right registration. After extending the reader moves to the next registration (D37). In the busiest state the reader copies the secret first (E18). All match the task map. [Blurred first screen](annotated/squint-closed-1440.png) |
| 2 | Aim met | Pass | Measured: all eight closed states fit one screen (the last row ends at y 405 of 900 at 1440 and 700, at y 517 of 812 at 375; with a very long app name 424, 440 and 550). Today's page is 3.18 screens. Set up, see expiry, extend and new secret are drawn with confirm, waiting, failure and result. No line at the top. One line under each name at 1440 and 700. "Register app" opens a dialog |
| 3 | One reader, one job | Pass | The page and the section render only in the admin branch. Everything starts behind a closed row. Nothing belongs to another reader |
| 4 | One focus | Pass | F44 is fixed. Measured at 1440, 700 and 375: clicking the six heads in order leaves one row open after each click (`stackOpen` 1,1,1,1,1,1), by keyboard too, and the clicked head is inside the window each time. No state holds a choice, more than one filled action, or more than one thing to copy outside the two decided value states. The blurred pictures agree: the red status closed, the red line and two outlined buttons with App registrations open, the one blue Save in a row with an edit ([closed](annotated/squint-closed-1440.png), [open](annotated/squint-apps-open-1440.png), [an edit](annotated/squint-audit-unsaved-1440.png)) |
| 5 | Little to read | **Fail** | Reading load is inside the budget and the cut list is empty. The cold reads fail it, narrowly. F45's own check fails: 20 of 26 readers of a closed page that shows "On: your people can add skills as Claude plugins" list it under question 4 (publish or install, who, skills against plugins). One reader of 75 lists two of the proposal's items (D15: that status and "Microsoft, unverified"). A second, asked which value is in force beside "unsaved changes", answers the wrong one and lists the Marketplace status too (E5). [Picture](annotated/f45-f47-closed-ok-1440.png) |
| 6 | Actions tell the truth | Pass, on the drawn states | Save is off without an edit and filled with one (measured). "Saving…", "Saved" with "Records kept 90 days" in the head, and "Could not save. Your change is still here." with the edit kept are drawn and open by address at three widths. Readers tell them apart: saved (D25, E19, and D24 by its signs), failed (D28 presses Save again), waiting (D29 waits). A reader asked what Save saves answers this section only (D27). `#marketplace` and `#app-registrations` open their row (measured). Register is off until a name is typed, both costly menu actions have a named confirm, a refused copy keeps its message (driven). Open P2 findings, none an action that lies: F62, F63 |
| 7 | The edges hold | Pass | No cut text, no sideways scroll, no console error and no control without a name in 167 captures. Empty, error and long names are drawn and hold; a very long name in the closed status wraps and is not cut. Keyboard: six Tab stops in page order, Enter and Space open and close, focus stays on the head with a ring, and a head opened by keyboard closes the other row and stays in view. Tab stays inside every dialog. P3 findings only: F66, F68 |
| 8 | Craft and consistency | Pass | Built like the sibling page, External agent access: 48rem shell, no outer card, the same row and the same arrow, rows in one group. Titles on x 377, statuses end on x 1041, arrows on x 1049 in all six rows; six heads 44px at 1440 and 700, 62px at 375. In the open row both "Extend 1 year" on x 904, menu buttons on x 1022, Save ends on x 1063. P3 findings only: F65, F59 |

This is a review rubric, not a usability score or a customer verdict.

**What the verdict hangs on, plainly.** Row 5 is judged by cold reads, counted per reader, as every earlier recheck of this design did: a reader who lists more than one of the proposal's items under question 4 fails the row. Seventy-four of 75 readers list none or one. One lists two (D15). Three more readers of the same picture list one each, so D15's second item is a one-reader hint. I still fail the row, for three reasons. The rule as written and as applied before fails on one such reader. The item D15 shares with 19 other readers is the status the audit raised as F45, and F45's own acceptance check fails outright. And a fix must be shown to work before a row passes. Read the softest way (count D15's second item as a hint), the row passes and the verdict is Ready to show, 8 of 8 with open P2 findings. Read the bar's literal way (items across all readers), ten different items are each not understood by someone and the row fails clearly. This is a judgment; the counts are in the table below.

**How row 6 was judged.** The mock is static. Clicking Save does nothing, and typing does not turn Save on (measured: typed 90, Save still off, head unchanged). Its states are drawn by address, like every other state of this mock, and the earlier rechecks judged a static state on what it draws and says. I do the same. The audit failed this row because the new Save had no drawn states at all; it now has them, readers tell them apart, and what is missing is secondary (F62, F63). What clicking leads to is "not reached" and is in the limits.

| Budget (worst state named per line) | Here | Today's page (reference) | Pass at | Fails at |
| --- | --- | --- | --- | --- |
| Reading load, words | Closed page: 1 counted, 33 words of status in six rows, 49 words on the page. App registrations open: 20 words of help (49 counted with the list's data; 59 in `long`). Register dialog: 13. Secret dialogs: 34 and 36. "Show client ID and URLs": 55, most of it the decided labels. A Save failure adds 8 words to its row | 202 on the first screen, 563 on the page | 40 | more than 60 |
| Sentences of help per open group | 2 in App registrations when something can be extended, 1 otherwise. 0 in the Register dialog (one long label, F52). 2 lines in the secret dialogs | 2 to 9 per section | 1 | 3 |
| Choices before the action | 0 in every state | 0 | 1 | 2 |
| Things to copy in view | 0 on the page. 1 in the secret dialogs. 5 and 6 in the decided states (`values`, `reveal-values`), not counted | 0 | 1 | 3 |
| Kinds of filled action | 0 on the closed page and in App registrations. 1 in a form row with an edit (Save), in the Register dialog and in the secret dialogs. Never 2: one row is open at a time | 1 (Save and continue, 2.8 screens down) | 1 | 2 |
| Outlined actions competing | 2 kinds in App registrations (Extend 1 year, Register app; Retry and Register app in `error`). 2 in the sign-on row (its test button and Save, off) | 1 | 2 | 4 |
| Text sizes | 3 on the closed page (15, 13, 11.5). 4 in the open App registrations row (13, 12.5, 11.5, and 14 for the "⋯" glyph only). 4 where the product's failure banner shows (13.5) | 3 | 4 | 6 |
| Screenfuls | 1.0 closed, at every size. 1.0 with App registrations open at 1440 and 700, 1.16 at 375 by 812. The longest existing row alone: 1.44 at 1440, 2.05 at 375 by 812 (its own length) | 3.18 at 1440, 3.88 at 375 | 1 | more than 1.5 |

Between pass and fail the auditor decides. Two sentences of help in the open section hold, as in every earlier recheck. The existing sections opened alone hold far more than the budget (212 words in Knowledge, skills & tools, 119 to 125 in Single sign-on, 58 in Audit log). That is the product's page as it ships: reported under F60 and not counted. Their length also sets the 1.44 and 2.05 screens.

### Cold reads

Seventy-five fresh reads were run for this recheck, on pictures taken for this recheck, of the current build (`97b21e8e`). Each reader was a fresh model started with the local `claude` command in a new empty working folder that held only `screen.png`, with a new empty home folder, standard input closed, the two extra-directory variables unset and no MCP servers. Each got the bar's four questions; eleven got a fifth, named in the table. Answers were written outside the readers' folders, and after the run every folder held only `screen.png`. The reader lists are `cold-reads/readers.tsv`, `readers-2.tsv` and `readers-3.tsv`, the questions are in `cold-reads/prompts/`, and every answer is in Appendix A, word for word.

**How I counted.** Per reader, under question 4 only, and only what the reader did not understand inside the proposal: a row's status, the row frame with its Save, and the App registrations section with its dialogs. An answer to a fifth question is evidence for a finding and is not added to the count. Not counted, as in the earlier rechecks: a closed row or menu the reader would skip; the page behind a dialog; the inside of an existing section; a right guess; what only the admin can know (which field they edited, where their own agent keeps a value); the owner's decisions ("Extend 1 year" and what it counts from, Microsoft's labels, the five values). And two things the brief sets apart:

- **An existing title.** "What agents are told", "Marketplace", "Knowledge, skills & tools", "Audit log" and "Deployment" are the product's. A reader who cannot tell what such a row is for lists the title (code t). Where the reader quotes the status and cannot read its words, it is the status and it counts.
- **The name "App registrations".** Decided by the owner. A reader who reads the status right ("three apps are registered: Acme Copilot and two others") and asks what an app registration is lists the name (code n). It is not counted and is raised once for the owner in section 13.

Counted codes: **M** the Marketplace status after "On:" (F45). **A** what "fails" in the App registrations status (F46). **S** which value is in force beside "unsaved changes" (F61). **U** what "unverified" means (F69). **K** "Records kept forever": a setting or a fixed fact (F67). **O** whether setup is finished on a fresh deployment (F48). **R** the redirect field (F52). **P** whose "its 14 people" are (F70). **B** whether the pale Save is off. **V** whether the values in the secret dialog's closed row must be pasted.

Listed and not counted: **n** the name. **t** an existing title. **w** "Includes your description": what else is included (read right). **k** "Records kept forever": a default or a choice, should I change it (read right). **g** what Register gives (guessed right). **e** which field holds the unsaved edit (the admin's own context, F64). **x** existing content, decided, or behind a dialog.

| Reader | Picture (width) | Purpose and first action | Counted | Listed, not counted |
| --- | --- | --- | --- | --- |
| D0 | `closed` (1440) | Settings with a status per row. Opens App registrations | 1: M | n, w |
| D1 | `closed` (1440) | Same | 1: M | t. Which 14 people and since when: the open row says |
| D2 | `closed` (1440) | Same | 1: M | t, w |
| D3 | `closed` (1440), fifth: what each status says | Same. Reads five statuses as "no action", one as "act". Marketplace: "switched on" | 1: A | t |
| D4 | `closed` (375 by 812) | Same | 1: M | t |
| D5 | `closed-ok` (1440) | Opens the first row, "first in the list" | 1: M | n, w, t |
| D6 | `closed-ok` (1440) | Same | 1: M | n, w |
| D7 | `closed-ok` (1440) | Same | 1: M | n, w |
| D8 | `closed-ok` (1440), fifth: what each status says | Same. Reads all six right: "Nothing on the page asks for action" | 1: M | n, t |
| D9 | `closed-fresh` (1440) | Setup page. Opens the first row: connected, and the only one not marked optional | 0 | n, t, k |
| D10 | `closed-fresh` (1440) | Opens What agents are told: "the most useful gap to fill" | 1: O | n, t |
| D11 | `closed-fresh` (1440), fifth: what each status says | Opens the first row. "Nothing on the page is marked as required or broken" | 0 | n, t, k |
| D12 | `closed-fresh` (375 by 812) | Opens What agents are told | 1: K | n, t |
| D13 | `closed-soon` (1440) | Opens App registrations (the dot) | 1: M | w, t |
| D14 | `closed-error` (1440) | Opens App registrations: "Could not load" | 1: M | n. The error gives no reason |
| D15 | `closed-unverified` (1440) | Opens Single sign-on (the dot) | **2: U, M** | n, w |
| D16 | `closed-unsaved` (1440) | Opens Audit log (the dot), expects to save or discard | 1: S | n, t |
| D17 | `closed-long` (1440) | Opens App registrations | 1: A | t. The long name is hard to read |
| D18 | `closed-long` (375 by 812) | Same | 1: A | t |
| D19 | `apps-register-form` (1440) | Types a name. Skips the redirect field, for the right reason | 0 | g. Behind the dialog |
| D20 | `apps-other` (1440) | Checks the fields, presses Register | 1: R | Behind the dialog |
| D21 | `apps-menu` (1440) | Closes the menu, presses Extend 1 year on Acme Copilot | 1: P | When to pick New secret: guessed right. x |
| D22 | `apps-menu` (1440), fifth: Extend against New secret | Same. Tells the two apart from "Extending keeps the same secret." | 0 | x |
| D23 | `apps-extend-failed` (1440) | Presses Extend 1 year again | 0 | Why it failed. x |
| D24 | `audit-saved` (1440) | Checks 90. Names "Saved" and the head as the result of a save | 1: B | n, x |
| D25 | `audit-saved` (1440), fifth: did a change take effect? | "Yes": the green "Saved", Save greyed, "Records kept 90 days" | 0 | x |
| D26 | `audit-unsaved` (1440), fifth: the value before? | Checks 90, presses Save. "It was 365 days" | 0 | n, t, x |
| D27 | `audit-unsaved` (1440), fifth: what does Save save? | Same. "Only the Audit log setting" | 0 | S, guessed right. x |
| D28 | `audit-save-failed` (1440) | Presses Save again | 0 | Why it failed. x |
| D29 | `audit-saving` (1440) | Waits | 1: S | x |
| D30 | `audit` (1440) | Checks 365; would type and Save | 0 | Save greyed: guessed right. n, x |
| D31 | `kb-unsaved` (1440) | Presses Test connection, then Save | 1: S | e, x |
| D32 | `kb` (1440) | Presses Test connection | 0 | x. Sees no Save (nothing to save) |
| D33 | `apps-open` (1440) | Presses Extend 1 year on Acme Copilot | 0 | x. Closed menus |
| D34 | `apps-open` (1440), fifth: change anything in Copilot? | Same. "No", from "Extending keeps the same secret." | 0 | x |
| D35 | `apps-open` (375 by 812) | Same | 0 | x |
| D36 | `apps-ok` (1440) | Looks at the list; Register app for a new agent | 1: M | t. Closed menus |
| D37 | `apps-extended` (1440) | Presses Extend 1 year on the test registration | 0 | x |
| D38 | `apps-fresh-empty` (1440) | Opens What agents are told | 1: O | k, t |
| D39 | `apps-error` (1440) | Presses Retry | 1: M | t |
| D40 | `apps-long` (1440) | Presses Extend 1 year on the long-named one | 0 | x |
| D41 | `apps-reveal` (1440) | Copies the secret, then Done | 1: V | "Also under ⋯ on its row": guessed right. x |
| D42 | `apps-reveal-other` (1440) | Copies the secret. Skips the closed row: "the same as before" | 0 | Where the agent's settings are: the admin's own. x |
| D43 | `apps-values` (1440) | Opens the portal, copies each value | 0 | Decided labels. x |
| D44 | `apps-confirm-secret` (1440) | Cancels: the test secret has 12 days left | 0 | x |
| D45 | `apps-confirm-remove` (1440) | Cancels: used two hours ago | 0 | x |
| D46 | `marketplace` (1440) | Opens the registration steps to check | 0 | x |
| D47 | `told` (1440) | Presses Edit description | 1: M | n |
| D48 | `sso-unverified` (1440) | Presses Test sign-in configuration | 0 | x |
| D49 | `apps-registered` (1440) | Presses Extend 1 year on Acme Copilot | 0 | x |
| D50 | `apps-register-failed` (1440) | Presses Register again | 1: R | Why it failed. x |
| E1 | `closed-unverified` (1440) | Opens Single sign-on | 1: M | n, w |
| E2 | `closed-unverified` (1440) | Same | 1: M | n, w |
| E3 | `closed-unverified` (375 by 812) | Same | 1: M | n, t |
| E4 | `closed-unsaved` (1440) | Opens Audit log | 1: M | n, t |
| E5 | `closed-unsaved` (1440), fifth: which value is in force? | Same. Answers that 365 days is probably the edit not yet saved: wrong | 1: M | n, w. The fifth answer is F61's evidence |
| E6 | `closed` (1440) | Opens App registrations | 1: M | t, w |
| E7 | `closed` (375 by 812) | Same | 0 | t |
| E8 | `closed-soon` (1440) | Opens App registrations (the dot) | 1: M | t |
| E9 | `closed-soon` (375 by 812) | Same | 1: M | t |
| E10 | `closed-ok` (375 by 812) | Opens the first row | 0 | n, t. "On", but no switch here: read right |
| E11 | `closed-error` (1440) | Opens App registrations | 1: M | n, t |
| E12 | `kb-unsaved` (1440) | Presses Test connection, then Save | 0 | e, x |
| E13 | `apps-other` (1440) | Checks the fields, presses Register | 1: R | g. Behind the dialog |
| E14 | `apps-other` (1440) | Same | 1: R | g. Behind the dialog |
| E15 | `apps-register-form` (1440) | Types a name. Skips the redirect field, for the right reason | 0 | g. Behind the dialog |
| E16 | `apps-menu` (1440) | Presses Extend 1 year on Acme Copilot | 0 | x |
| E17 | `apps-reveal` (1440) | Copies the secret, then Done | 0 | x |
| E18 | `apps-reveal-values` (1440) | Copies the secret, then the five values | 0 | Decided labels |
| E19 | `audit-saved` (1440) | "It says 90 and shows Saved, so nothing needs doing" | 0 | n, x |
| E20 | `closed-fresh` (1440) | Opens What agents are told | 1: O | k, n, t |
| G1 | Knowledge row after Save (1440), fifth: did a change take effect? | Presses Test connection. "I can't tell that anything was just changed" | 0 | x. The fifth answer is F62's evidence |
| G2 | The same (375 by 812), fifth | Same. "Nothing confirms a recent change" | 0 | x |
| G3 | Knowledge row after a failed save (1440) | Presses Test connection, then Save again | 0 | e. Why it failed. x |
| G4 | `audit-unsaved` (375 by 812) | Checks 90, presses Save. "The saved value is 365 days and the box now says 90" | 0 | n, x |

One reader lists more than one item: D15. Per item, counted: M 23 readers (20 of the 26 who saw a closed page with that status, and D36, D39, D47 beside an open row). R 4 of the 6 readers of the Register dialog, all three readers of `other`. A 3 of the 9 readers of an expired closed row, two of them on the long name. S 3 readers, and one more wrong when asked (E5). O 3 of 6 readers of a fresh deployment. U, K, P, B, V one each. Not counted: n 26 readers, w 11, k 4, e 3, g 4.

Counted harder, with **w** and **k** added (a status that is read right and leaves a question open), thirteen readers list more than one: D0, D2, D5, D6, D7, D13, D15, D38, E1, E2, E5, E6, E20. Counted with the name **n** added as well, most readers of a healthy closed page do. I do not count these: w and k are understood, and n is the owner's.

**Purpose and first action against the task map.** They match in every state that asks for something. In the two states that ask for nothing: on the healthy page all five readers open the first row because it is first (the audit's reader opened the cut quote; that is gone). On a fresh deployment four of six open "What agents are told" as "the most useful gap to fill" and two open the first row; none calls a row required.

**The builder's twelve earlier reads** (U1 to U8, V1 to V4) are printed in Appendix A as they came. They saw two earlier steps of the wording and are not counted. What they add: the history of the App registrations status ("3 agents registered" drew "the title says apps, the status says agents" from four readers; "3 apps registered" drew "what kind of apps" from two), which is why I put the question that is left down to the name; the same reading of the saved state (U6); and two items that come back in mine, the redirect field (U5) and whose "its 14 people" are (U8).

It is a proxy for a first-time reader, not a user test.

### The best version

Repairs, not a redesign. The shape the owner chose is right and is built.

- **As it opens:** six closed rows, a title and one status each, on one screen. A status is a state in a few words. Where a title is the product's and a cold reader cannot place it, the status does not try to explain it: "On", "Optional, off".
- **One row open at a time**, as built.
- **An open form row:** Save appears, in view, once something has changed. After a save the same place says "Saved", and says so when a restart is needed. A row with an edit says which value is still in force.
- **App registrations open:** as built.
- **Leaves the page:** nothing.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `97b21e8e`. The mock page `mock-app-reg.html?<query>` on the dev server that was already running. It was not restarted.
- **What the mock is:** the real Deployment page on canned data (every `/api/` call is stubbed), with the new section mounted through the page's own slot. The mock then rearranges the rendered page in the browser into rows. A product version would build the rows into the page.
- **What works in the mock:** the rows open and close for real, by click and by keyboard, one open at a time. The fields inside the existing sections are the real form and take typing.
- **What is static:** the per-section "Save" does nothing when clicked; its saving, saved and failed states are drawn by address. Typing does not change a row's status or its Save; the unsaved state is drawn only by `u=`. The App registrations buttons do nothing; its states are reached by `s=`. The buttons inside the existing sections call stubs and were not judged.
- **Scope:** the proposal is the row frame around all six sections (heads, statuses, opening and closing, the per-section Save, the page with no outer card) and the whole App registrations section with its menu and dialogs. The inside of the five existing sections is the product as it ships; findings only about it are in F60, "existing product, report only", and fail no row.
- **States, 51 and extras:** the closed page in eight states; each existing section open, with an edit, saving, saved and failed; a fresh deployment with each row open; both links that name a section; App registrations open in 21 states with every dialog; today's page as the reference. Each at 1440, 700 and 375 by 900; the closed page and six open states also at 375 by 812. Extras driven by the check scripts: the Knowledge row saving, saved and failed; the same row scrolled to its end; two rows with edits.
- **Driven:** every row head by click, in order and back, without closing; the same from the end of a long open row; Tab through the closed page; Enter and Space on a head; a head opened by keyboard while another row is open; Tab into an open row and back; typing into Audit log, closing, opening again, reloading; clicking the drawn Save; both links, also with another row asked for; hover; every dialog's first focus, Tab trail and Escape; Register enabling; a copy refused and a copy allowed; Tab through the Knowledge row with the Save bar stuck.
- **Who audited:** a fresh reviewer who did not build the screen and saw none of the builder's notes or pictures. Read: the request and the owner's decisions as given, the audit being rechecked, the status file with the builder's claims (each checked here), the builder's twelve cold-read answers, and the code of the mock, the Deployment page, the setup form and the sibling row.
- **Files:** `make-plan.mjs` writes `plan.json` and `plan-phone.json`. `check-rows.mjs` (the row frame; `measures/rows.json`, short form in `rows-brief.json`), `check-apps.mjs` (the section and its dialogs, the earlier audit's script with the path changed; `measures/apps.json`, short form in `apps-brief.txt`), `check-extra.mjs` and `shots-extra.mjs` (`extra.json`, `boxes.json`). `summarise.mjs` prints the budget numbers. `annotate-spec.json` draws the marked pictures. `cold-reads/` holds every answer, the questions and the reader lists.

## 3. Against the reference and the sibling

The reference is the Deployment page as it ships (`s=today`). The sibling is External agent access, the product's page that already uses closed rows with a status. This dev server serves only the mock page, so the sibling is compared from its code (`ExternalAgentAccessPage.tsx`, `MoreRow.tsx`), as in the audit.

![Today's page and the shorter page, first screens at 1440](annotated/pair-today-closed-1440.png)

| Shape | Today's page | The shorter page | External agent access (from code) | Same, on purpose, or by accident? |
| --- | --- | --- | --- | --- |
| Jobs on the page | Five, all open at one weight | Six, all closed | One open, closed rows below | Different on purpose: the owner |
| Steps to finish the lead job (extend a secret) | Not possible | Open the row, press Extend 1 year | | New |
| Choices asked of the reader | 0 | 0 | 0 | Same |
| Section headings | 4 at 15px and one small capital label | 6 row titles at 13px | Row titles at 13px | Same as the sibling, on purpose |
| Words on the first screen, and in total | 202 counted; 563 | 49; 49 | | Different on purpose |
| Filled actions | 1, at the end of the form | 0 closed; 1 in a row with an edit | 1 | Different on purpose |
| Column width, where the title starts | 896px shell with one outer card; title at x 296 | 768px, no outer card; title at x 360 | 768px, no outer card | Same as the sibling, on purpose |
| Page height in screenfuls | 3.18 (1440), 3.88 (375) | 1.0 closed; at most 1.47 with the longest row open (2.05 at 375 by 812) | About 1 | On purpose |
| How the page ends | "Save and continue" after the last field | The last row | The last row | On purpose |
| Do open rows close each other | No rows | **Yes** (the audit: no) | Yes: rows share a group | Same as the sibling now |
| What a closed row says | No rows | Always a status | A status only when there is one to give | Different on purpose: the owner |
| Where a section's result of a save shows | Banners above the form | "Saved" or a failure line beside the row's Save | | Different; the restart notices have no place yet (F63) |

**The parts.** The row is the sibling's card row, class for class: border, radius, surface, head padding, title weight, status size and colour, the arrow that turns a quarter when open, 12px between rows. Inside the open App registrations row the buttons, the menu, the confirm and the dialogs are the product's own components. Save and its failure banner are the product's Button and Banner.

![The audited build and this build, closed, a secret expired](annotated/pair-before-after-closed-1440.png)

## 4. The three most important conclusions

### 4.1 The structure is done

Measured: one row open at a time at every width, by click and by keyboard, with the clicked row in view. The worst page a reader can reach is the longest existing section on its own. The audit's row 4 failure, its stacked budgets and its 3.2 screen page are gone. The owner's decisions hold: every reader of a page that needs the admin went to the right row and took the right action.

### 4.2 A status that explains is still the one readers trip on

Every status now starts with its state, and the state is read: asked what each status says, readers answer "switched on" for Marketplace. What follows "On:" is not read: "I cannot tell whether your people can add skills as Claude plugins means publishing them or installing them" (seven readers in those words), who "your people" are, how skills differ from plugins. Twenty of 26. On the fresh page the same row says only "Optional, off", and readers then say the title does not tell them what a marketplace is, which is the product's. The description does not buy understanding; it adds its own questions. The same happens, mildly, with "Includes your description of the knowledge base" (eleven readers ask what else is included, or whether it needs them). The rule the audit proposed stands: a status states, it does not describe.

### 4.3 The new Save works where the row is short, and loses its result where the row is long

![Audit log with an edit, and after Save](annotated/pair-audit-unsaved-saved-1440.png)

In Audit log the four states read exactly as meant. In Knowledge, skills & tools the same design puts "Saved" 29px below the window at 1440 by 900 and 372px below it on a phone, because the bar that held Save is only stuck while there is an edit. Two readers asked whether a change took effect answered that they could not tell. The product's own notices after a save (a restart is needed, something is still missing) have no place in the row yet.

## 5. Task map

| Surface and state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All rows closed, a secret expired (`closed`) | Admin | See what needs them | The red status on App registrations | Open that row | The row, open | Five calm rows | F46, small |
| A secret expires soon (`closed-soon`) | Admin | The same, with time | The dot on App registrations | Open it now or later | | | None |
| All well (`closed-ok`) | Admin with an errand | Change one setting | Nothing leads | Open the row they came for | | | F45 |
| A fresh deployment (`closed-fresh`) | Admin after first setup | See what is set | Nothing leads | Open what they want | | | F48, F67 |
| Sign-on not verified (`closed-unverified`) | Admin | Finish sign-on | The dot on Single sign-on | Open, test | | | F69 |
| An edit not saved (`closed-unsaved`) | Admin | Finish the edit | The dot on Audit log | Open, Save | | | F61 |
| The list did not load (`closed-error`) | Admin | Get the list | "Could not load", red | Open, Retry | Not reached | | None |
| A very long app name (`closed-long`) | Admin | See what needs them | The red status, two or three lines | Open that row | | | None |
| A form row open, no edit | Admin | Look, or change one setting | Its fields | Type | Not reached: typing does not turn Save on in the mock | Save, off | Limit |
| A form row with an edit | Admin | Save it | The blue Save, stuck in view | Save | "Saved" and the new value in the head | The other rows, closed | F62, F64, F68 |
| Saving; saved; save failed | Admin | Wait; done; try again | "Saving…"; "Saved"; the red line | None; none; Save again | | | F62, F63, F65 |
| App registrations open, a secret expired | Admin | Get sign-ins working | The red line on that registration | Extend 1 year | The green line; the head changes to the next thing | The hint, the other registrations | F70 |
| Extending; extend failed | Admin | Wait; try again | The registration's line | None; Extend 1 year again | | | F66 at 375 |
| All well; none yet; did not load | Admin | Look; add; retry | The list; Register app; the banner | | | | None |
| The menu | Admin | A rarer action | The menu | Pick | A confirm or a dialog | | None |
| New secret confirm; Remove confirm | Admin | Decide | The sentence | Cancel, or the named action | The secret dialog; not reached | | None |
| Register dialog | Admin | Add an agent | Name | Register | The secret dialog | The redirect field | F52 |
| Secret dialog, after Register and after New secret | Admin | Save the secret | The secret | Copy, then Done | The new registration first in the list | The closed row of values | None |
| Show client ID and URLs | Admin | Paste the values | The values | Copy each, Done | | The note on the secret | None |
| A link that names a section | Admin | Arrive at that section | That row, open | | | | None |

## 6. Findings

Each finding says where it belongs: **in the proposal** (the builder fixes it in the mock), **existing product** (report only), or **the owner's decision**. None of the new findings is the owner's. F44 to F60 keep their numbers; their status is in section 7. Three of them are still open and are restated here first, because they carry the verdict or come next.

### F45, still open. The Marketplace status reads as a state now, and readers cannot read the rest (P1 by the bar's rule, Observed). In the proposal

![All well: the two statuses readers still question](annotated/f45-f47-closed-ok-1440.png)

"On: your people can add skills as Claude plugins". The state half is fixed: asked, readers say "It is switched on" (D3, D8). The rest is listed by 20 of 26 readers of a closed page that shows it. "I cannot tell whether it means publishing them or installing them" (D1, D2, D4, D6, E1, E4, E9). "Who your people covers" (D7, D13, D39, D47). "Mixes skills and plugins without saying how they differ" (D14, D15, E3, E5, E11). It is the one item that turns a reader with any second question into a reader with two (D15), and it is why row 5 fails. On the fresh page the row says "Optional, off"; all six readers then say the title does not tell them what a marketplace is, and that is the product's title, not the status.

**Smallest change:** state only: "On". The fresh page's "Optional, off" stays. If the builder wants a second half, it must survive a read: "install" for "add" answers the commonest question and leaves the other two.

**Acceptance:** of three fresh readers of `closed-ok`, none quotes the Marketplace status's words as not understood under question 4 (the title "Marketplace" may still be listed), and a reader asked what each status says answers "it is on". Then the row 5 check in section 12.

### F52, still open in part. In the Register dialog filled for another agent, every reader lists the redirect field (P3 now, Observed). In the proposal

![The Register dialog filled for another agent](annotated/f52-other-1440.png)

"Redirect URL, only if the agent's setup shows one", placeholder "Microsoft Copilot needs none". With the dialog empty the fix works: both readers skip the field and say why (D19, E15). With the field filled the placeholder is gone, and all three readers list it: "I can't tell whether this app needs one, or what happens if I leave it blank or get it wrong" (D20, E13, E14; D50 after a failure). Part of that is the admin's own knowledge of their agent. One item per reader.

**Smallest change:** keep the label short and move the two facts to where they stay visible when the field is filled: label "Redirect URL (optional)", and under it "From the agent's own setup page, if it shows one. Microsoft Copilot shows none." Or leave it: it fails no row alone.

**Acceptance:** the audit's check: a fresh reader of `register-form` and one of `other` do not list the redirect field.

### F48, still open in part. On a fresh deployment half the readers cannot tell whether setup is finished (P3 now, Observed). In the proposal

![A fresh deployment](annotated/f48-f67-closed-fresh-1440.png)

![The audited build and this build, a fresh deployment](annotated/pair-before-after-closed-fresh-1440.png)

The repair works as asked: four rows say "Optional", no reader calls an optional row required, and readers no longer open one row because it alone lacks the word. Three of six still write that nothing says whether setup is complete or what the next step is (D10, D38, E20). The admin who just finished setup knows; a colleague who opens the page later does not. See F67 for the one row that is neither "Connected" nor "Optional".

**Smallest change:** F67's. No line above the rows: the owner chose a title and one status.

**Acceptance:** of three fresh readers of `closed-fresh`, at most one writes that they cannot tell whether setup is finished.

### F61. "Records kept 365 days, unsaved changes" does not say which value is in force (P2, Observed). In the proposal. Caused by F50's fix

![An edit not saved, closed](annotated/f61-closed-unsaved-1440.png)

F50 asked for the saved value beside "unsaved changes", and its check passes: with the row open, a reader asked for the value before the edit answers 365 (D26). With the row closed there is no field to compare with. "I can't tell whether 365 days is the saved value or the unsaved one" (D16). Asked which value is in force, a reader guessed the wrong one: "365 days is the pending edit and an older saved value is still in force" (E5). While saving: "I can't tell which number is in force right now" (D29). In the Knowledge row: "The status says Connected while there are unsaved changes, so I cannot tell if it describes the saved settings or the ones on screen" (D31). One reader guessed right and added "the page does not say so" (D27).

**Smallest change:** put the two halves in an order that says it, for example "Unsaved changes, still 365 days" and "Unsaved changes, still connected to git.acme.com/acme/knowledge". The builder picks the words.

**Acceptance:** two fresh readers of `closed-unsaved`, asked "which value is in force now?", both answer 365 days; a reader of `audit-saving` does not list it.

### F62. After Save in a long row, nothing in view says it was saved (P2, Measured and Observed). In the proposal. Caused by F49's fix

![The Knowledge row with an edit, and right after Save](annotated/pair-kb-unsaved-saved-1440.png)

![The Knowledge row right after Save, marked](annotated/f62-kb-saved-1440.png)

The bar that holds Save is stuck to the bottom of the window only while the row has an edit. After a save it lets go, and Save with its "Saved" note drops to the end of the row. Measured for Knowledge, skills & tools (`o=kb&u=kb&save=saved`): "Saved" sits at y 929 of 900 at 1440, y 962 of 900 at 700 and y 1184 of 812 at 375. Single sign-on at 375 by 812 has its Save at y 1034. On the first screen the only sign is that the bar and the words ", unsaved changes" are gone. Two fresh readers, asked whether a change took effect, both answered that they could not tell: "The page shows no Saved message, no unsaved-changes notice, no test result and no Save button in view" (G1), "Nothing confirms a recent change" (G2). A failure does stay in view, in the stuck bar (G3 read it right). Audit log is short, so there it works.

**Smallest change:** keep the bar stuck while it says "Saved", until the next edit or until the row closes.

**Acceptance:** `?s=ok&o=kb&u=kb&save=saved` shows "Saved" inside the window at 1440 by 900 and at 375 by 812 without scrolling (`check-rows.mjs`, `open-kb-saved`, `note.y`), and a fresh reader of that picture asked "did a change take effect?" says yes.

### F63. The product's other answers to a save have no place in the row (P2, Unverified: not drawn). In the proposal

The setup form answers a save in four ways besides the plain one: a failure with its reason, "Saved. This deployment needs a restart to pick the branch settings up", "Saved. One of those settings only takes effect when the server starts, so restart it when convenient", and "Saved what you filled in, but this deployment still needs ..." (`SetupScreen.tsx`). Today they are banners above the form. The audit named this under F49. The repair draws the plain three states, for a setting that "applies without a restart". The Knowledge row holds settings that need one (the folders, the branches). A bare "Saved" there would say less than the product knows, and the product's own code warns that a save which looks untouched reads as a save that failed.

**Smallest change:** draw one more state by address: the Knowledge row after saving a folder name, with the restart sentence where "Saved" is. The other two notices follow the same place.

**Acceptance:** that state opens at three widths, the sentence is inside the window with the row open at 1440 by 900 and 375 by 812, and a fresh reader says the change is saved and a restart is needed.

### F64. With an edit in a long row, nothing marks which field was changed (P3, Observed). In the proposal

"I do not know which change is unsaved. Nothing on the page marks the edited field" (D31, and E12 and G3 in the same words). The admin who just typed knows. The admin who comes back to a closed row that says "unsaved changes", or who is told "Could not save. Your change is still here", has ten fields to compare. Not counted for row 5: it is the admin's own context.

**Smallest change:** name the field in the status when one field is changed ("Access token changed, not saved"), or mark the changed field. Or leave it.

**Acceptance:** a fresh reader of `kb-unsaved` names the changed field.

### F65. Save moves when its state changes (P3, Measured). In the proposal. Caused by F49's fix

![After a failed save](annotated/f65-audit-save-failed-1440.png)

In Audit log at 1440 the button's top is at y 400 with no edit, 413 with an edit and while saving, 400 after a save and 467 after a failure. The stuck bar brings its own padding, and the failure line is put above the button. After a failed save the pointer that pressed Save rests on the red line, 54px above the button it needs again. The row is 265, 274 and 329px tall in turn.

**Smallest change:** one box for the Save bar in every state, and the failure line beside the button on its row (under it at phone width).

**Acceptance:** the top of Save is the same in `audit`, `audit-unsaved`, `audit-saving`, `audit-saved` and `audit-save-failed` at each width (`measures/boxes.json`).

### F66. At 375 the failed extend leaves one word alone (P3, Measured). In the proposal. Caused by F54's fix

![The failed extend at 375](annotated/f66-extend-failed-375.png)

F54 shortened the line to "Could not extend the secret, sign-ins still fail". At 375 it breaks after "still", and "fail" stands alone.

**Smallest change:** a space that does not break between "still" and "fail", as was done for "Try again" and "is there".

**Acceptance:** `check-apps.mjs`: the line's last line in `extend-failed` at 375 holds more than one word.

### F67. On a fresh deployment "Records kept forever" is the one status that makes readers stop (P3, Observed). In the proposal

Four rows say "Optional", the first says "Connected", and Audit log says "Records kept forever". Five of six readers of a fresh deployment stop there. "I can't tell whether that is a default or a choice someone made" (D9, D11). "I can't tell if that is a default I should change" (D38, E20). "I cannot tell if forever is a choice or a fixed fact" (D12, the one counted). It is the default, and changing it is as optional as the four rows that say so. This is the audit's own rule for F48, one row further: mark every row that can wait the same way.

**Smallest change:** "Optional, records kept forever". With five "Optional" and one "Connected", the page also answers F48's last question.

**Acceptance:** of three fresh readers of `closed-fresh`, none lists the Audit log status.

### F68. With the Save bar stuck, the field that has keyboard focus can sit under it (P3, Measured). In the proposal. Caused by F49's fix

![Keyboard at 375: the focused field is behind the Save bar](annotated/f68-focus-under-bar-375.png)

Tab through Knowledge, skills & tools with an edit drawn. At 375 by 812 the focus lands on the "Knowledge folder" field at y 769 to 806 while the bar covers y 752 to 812: the field is typed into unseen. At 1440 by 900 the same happens to the "Advanced" toggle (y 875 to 893 under a bar from y 840). The standard is WCAG 2.2, Focus Not Obscured (Minimum).

**Smallest change:** bottom scroll padding on the page's scroll area, as tall as the bar, while a bar is stuck.

**Acceptance:** `check-extra.mjs`: no stop in `kbUnsavedTab` is marked "UNDER THE BAR" at either size.

### F69. "Microsoft, unverified" does not say what is not verified (P3, Observed). In the proposal

![Sign-on not verified](annotated/f69-closed-unverified-1440.png)

All four readers open this row first, which is the job. One writes: "Unverified does not say what is unverified (the domain, the connection, or something else) or whether sign-on works in the meantime" (D15). The audit's reader of the same picture asked the same. Two readers across two audits, so a finding by the team's rule. The section's own line says more: sign in once to confirm.

**Smallest change:** the next step in the status, as the section has it: "Microsoft, sign in once to verify".

**Acceptance:** of two fresh readers of `closed-unverified`, none lists the status.

### F70. "None of its 14 people can sign in": whose people (P3, Observed). In the proposal

"Does not say whether these are users of the app or people assigned to it" (D21; the builder's reader U8 said the same of the same words). The confirms say it the way readers understood in every earlier recheck: "the 2 people who sign in with it".

**Smallest change:** the confirms' words: "Secret expired 5d ago, the 14 people who sign in with it cannot". Check that it stays on one line at 1440 and 700.

**Acceptance:** two fresh readers of `apps-open` or `apps-menu` do not ask who the people are.

### Hints, no finding

One reader each, or read right by everyone who raised it.

- "Includes your description of the knowledge base": eleven readers ask what else is included or whether anything needs doing, and all read it right. F47's check passes. If F45 is shortened, "Description set" would match it.
- "Secret expired: Acme Copilot fails for 14 people": three of nine ask what fails, signing in or the app (D3; D17 and D18 on the long name). See F46 in section 7. [Picture](annotated/f46-closed-1440.png)
- What Register gives: five readers note the dialog does not say (D19, E13, E14, E15, and the builder's U5). All five expect a secret shown once, which is what happens. No sentence needed.
- "The Save button looks greyed out next to Saved, so I cannot tell whether it is disabled or just styled lightly" (D24). Three other readers of the same picture read it as "nothing left to save".
- The closed row in the secret dialog, "Paste these too: ...": "I can't tell whether I must paste those for things to work, or only on first setup" (D41). Carried over unchanged from the build that was Ready to show; the other two readers of it had no question.
- With a very long app name the closed status is two lines at 700 and three at 375, and the row is taller than the other five. It wraps and is never cut, which is the right trade.
- At 375, after "Extend 1 year" the list still moves up 36px, because the button's line leaves the first registration (the audit measured 55px). A phone flow was not promised.
- When a tall row above closes, the clicked head moves up to its place (from y 823 to 361 in the worst case measured). It stays in view at every width, which is what F44's check asks.

### F60. Inside the five existing sections (existing product, report only)

Unchanged from the audit, and no row fails on these: 212 words of help in Knowledge, skills & tools, 119 to 125 in Single sign-on, 54 to 61 in the other three; field hints at 2.61 to 1 and 2.35 to 1; the long dash in "Unverified, sign in once to confirm"; and the shared parts numbered earlier (the "⋯" glyph at 2.61 to 1, the closed row in the secret dialog 18px tall, a dialog whose title moves when its content grows). Readers' questions that come back: "fills in the versions" (D31, D32, E12, G1, G2, G3), no unit beside "Keep events for" (D27, D28, D29), whether shortening the period deletes old records at once and without a warning (D24, D26, D27, D28, D29, D30, E19, G4), whether to save before or after the sign-on test (D48), and what "Mark as not registered" checks (D46).

## 7. Status per finding, F44 to F60

The builder's claims were each checked here. "Fixed and verified" means this recheck ran the acceptance check and it passed.

| ID | Priority | Status | The check, and its result |
| --- | --- | --- | --- |
| F44 | P1 | **Fixed and verified** | Click the six heads in order without closing: open rows count 1 after each click at 1440, 700 and 375 by 812 (`check-rows.mjs`, `stackOpen` 1,1,1,1,1,1; back up the page the same). The clicked head is inside the window after each click, also from the end of the longest row. A head opened by Enter closes the other row and keeps focus and its ring. Asking for two rows by address opens one |
| F45 | P1 by the bar's rule | **Fixed in part, open** | Half one fails: of five readers of `closed-ok` four list the status (D5 to D8; E10 does not), and 20 of 26 closed-page readers do. Half two passes: asked, readers say it is switched on (D3, D8). Restated above |
| F46 | P1 by the bar's rule | **Fixed in part**, what is left is a hint | No reader asks what a number counts. None reads the row as a problem with single sign-on. "Acme Copilot and 2 more" is read as three apps (D8). One of seven readers of `closed` asks what "fails" (D3), and both readers of the long name do. What an app registration is: the name, the owner's (section 13) |
| F47 | P2 | **Fixed and verified** | Of five readers of `closed-ok`, none says the status is cut off and none opens that row first. Eleven readers across pictures ask what else is included (hint) |
| F48 | P1 by the bar's rule | **Fixed in part** | None of six readers of a fresh deployment calls an optional row required. They do not all open one row for that reason: four open "What agents are told" as the most useful gap, two the first row. Three still cannot tell whether setup is finished. Restated above, with F67 |
| F49 | P2 | **Fixed in part** | Passes: `audit` shows Save off and outlined, `audit-unsaved` filled (measured). With the first row open and an edit drawn, Save is inside the window at y 853 of 900 and y 765 of 812 without scrolling. Saving, saved and failed open by address at three widths. A reader of the saved state says it is saved and the value is 90 (D25, E19; D24 by its signs). A reader says Save saves this section only (D27). Left: F62 (the result in a long row), F63 (the restart notices), and the small F65 and F68 |
| F50 | P3 | **Fixed and verified**; the fix caused F61 | A reader of `audit-unsaved` asked for the value before answers 365 days (D26; G4 unasked) |
| F51 | P2 | **Fixed and verified** | `?s=ok#marketplace` opens with the Marketplace row open and the others closed at three widths (`hashMarketplace`); `#app-registrations` the same, also when another row is asked for by `o=`. The head is in view |
| F52 | P2 | **Fixed in part**, P3 now | `register-form`: D19 and E15 do not list the field and skip it for the right reason. `other`: D20, E13 and E14 list it. Restated above |
| F53 | P3 | **Fixed and verified** | Three readers of `menu` do not list "Show client ID and URLs" (D21, D22, E16). The dialog's title follows |
| F54 | P3 | **Fixed and verified**; the fix caused F66 at 375 | The reader of `extend-failed` presses "Extend 1 year" and does not ask what to press (D23) |
| F55 | P3 | **Fixed and verified** | In `closed-error` the status is rgb(179, 38, 30), the colour of the expired status in `closed`, at three widths |
| F56 | P3 | **Fixed and verified** | At 375 the six heads are 62px and every status starts on x 33, in seven closed states. With a very long app name that row is 96px (three lines of data). The list's own move after an extend is smaller, 36px, and listed as a hint. [Before and after](annotated/pair-before-after-closed-375.png) |
| F57 | P3 | **Fixed and verified** | The failure banner's last line in `register-failed` at 375 is "Try again." |
| F58 | P3 | **Fixed and verified** | In `apps-open` the word "people" shows once; the open head reads "1 secret expired" |
| F59 | P3 | **Not fixed, left on purpose** | Its check still fails: of 31 readers of an all-closed page, none expects the row to open in place; 29 name a detail page, screen or panel. My weighing: leave it. The arrow is the sibling's, the row opens where the reader clicked, nothing is lost and no way back is needed. It fails no row. If it is ever changed, change it in the shared row for both pages |
| F60 | Report only | Existing product, unchanged | Listed above |

The earlier findings' checks on the carried-over parts (the list rows, the menu, the secret dialogs, the values dialog, the confirms) were run again by `check-apps.mjs` and hold as the audit's section 7 lists them: one thing to copy and first focus on "Copy client secret" in the secret dialogs; long names end before the button (892 against 904 at 1440) and take two lines at 375 with the whole name in the title; the menu opens 5px under its button with equal right edges inside the window, three icons on one line; registrations at 102, 159 and 216 below the row's top in `open`, `extending`, `extended` and `extend-failed` at 1440 and 700; no "·" and no long dash in any head, in the section or in a dialog; the secret dialog's hints one line each at 1440 and 700; "is there." and "on its row." together; Tab stays inside every dialog; Escape closes both confirms; a refused copy keeps its message and selects the secret; an allowed copy says "Copied".

## 8. The look: colour, spacing, type, separation

![The closed page at 1440, blurred](annotated/squint-closed-1440.png)

On the closed page the eye lands on the page title and then on the one red status: the task map's first focus. With nothing wrong, nothing leads ([all well](annotated/squint-closed-ok-1440.png)).

![App registrations open at 1440, blurred](annotated/squint-apps-open-1440.png)

With the row open the eye goes to the red line under the first registration and the two outlined buttons. No blue. That is the task.

![Audit log with an edit, blurred](annotated/squint-audit-unsaved-1440.png)

In a form row with an edit the blue Save is the only colour, and it is the task. With no edit the row has no colour at all ([no edit](annotated/squint-audit-1440.png), [after a save](annotated/squint-audit-saved-1440.png)). In the Knowledge row the stuck Save is the one blue thing at the bottom of the window ([picture](annotated/squint-kb-unsaved-1440.png)). In the dialogs the eye goes to the one filled button and the field above it ([Register](annotated/squint-apps-register-form-1440.png), [the secret](annotated/squint-apps-reveal-1440.png)).

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale; under a dialog most of the picture is the scrim):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `today` | 44.0% | 54.8% | 0.0% | none on the first screen |
| `closed` | 13.0% | 86.3% | 0.0% | red 0.02 (one status) |
| `closed-ok` | 13.1% | 86.2% | 0.0% | none |
| `apps-open` | 27.6% | 71.2% | 0.0% | red 0.04, the amber dot |
| `audit` | 23.8% | 75.3% | 0.0% | none (the audit: blue 0.14 with nothing to save) |
| `audit-unsaved` | 24.1% | 74.8% | 0.1% | blue 0.13 (Save), the dot |
| `audit-saved` | 23.8% | 75.3% | 0.0% | the green word only |
| `audit-save-failed` | 24.7% | 74.1% | 0.2% | blue 0.14, red 0.02 |
| `kb-unsaved` | 34.4% | 64.2% | 0.1% | blue 0.14 |
| `apps-register-form` | 7.6% | 1.3% | 0.1% | blue 0.13 (Register, off) |
| `apps-reveal` | 8.5% | 2.8% | 0.4% | blue 0.37 (Done) |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Red `#b3261e` (6.5 to 1) | A secret expired, an action, a load or a save failed, a destructive menu item and confirm button | One meaning: broken, or a loss. "Could not load" on the closed row has joined it |
| Amber dot | A secret expires soon, sign-on is not verified, an edit is not saved | One meaning: waits for the admin. Always beside words in ink |
| Green `#337b58` (5.1 to 1) | "Extended to ...", "Saved" | One meaning: it worked |
| Blue | Save in a row with an edit; Register; Done in the secret dialog | The one main action, and only when there is something to do |
| Ink | Titles, names, the dotted statuses | Text that names a thing or asks for the admin |
| Grey `#73706a` (4.9 to 1) | Calm statuses, hints, field labels | Passes contrast at 11.5px |
| Faint grey `#a3a099` (2.6 to 1) | The row arrows, the "⋯" glyph; the existing sections' field hints | Icons only inside the proposal. The hints are F60 |

What to change: nothing in colour.

**Spacing by relationship** (read from the boxes at 1440):

| Relationship | Expected | In use here | On today's page |
| --- | --- | --- | --- |
| Inside one item (title and status in a head; a name and its line) | 4 to 8 | Head: 12 above and below the text. Name to its line: the lines touch | Label to field about 4 |
| Between related controls (Extend and the menu button; "Saved" and Save) | 8 to 12 | 12; 12 | |
| Padding of an open row | 12 to 16 | 16; the stuck Save bar 12 above and below (F65) | 24 in each section |
| Between rows | the sibling's 12 | 12 | 40 between sections |
| Hint to list; list to Register app; last field to Save | 8 to 16 | 16; 16; 16 under the field's hint | Not measured |
| Page title to the first row | the product's own | 16 | 16 to the outer card |

One gap between rows, one padding, one step inside an open row. What to change: F65 only.

**Type.** 15 semibold for the page title. 13 semibold for the six row titles, 13 medium for registration names. 12.5 for the hint, buttons and the existing sections' labels. 11.5 for statuses, the line under each name, "Saved" and the existing hints. 14 only for the "⋯" glyph, 13.5 only in the product's failure banner. The smallest text a person must read is a status at 11.5 in `#73706a`, which passes. What to change: nothing.

**Separation.** Closed: six outlined rows on the pale canvas, no shadow, no outer card (6 boxes, 0 shadows; today 8 boxes and 2 shadows). Open App registrations: the row's outline, the list's own outline inside it, dividers between registrations, as in the audit. A row with an edit adds one divider above the stuck Save bar, which is right for a bar that floats over content. What to change: nothing.

**Proportion.** The closed page uses 405 of 900px at 1440 and 517 of 812px at 375 (480 in the audit: every status now has its own line on a phone). The rest is empty canvas under the last row, which is fine. With App registrations open the row takes 334px and everything is in view at 1440 and 700.

## 9. Craft

- **Lines:** fine. Page title on x 360 with the rows' outer edge; row titles on x 377; statuses end on x 1041; arrows on x 1049. In the open row: hint and Register app on x 377, names on x 390, both Extend buttons on x 904, three menu buttons on x 1022, Save's right edge on x 1063 with the list's.
- **Matching sizes:** fine. Six heads 44px at 1440 and 700 and 62px at 375, in every closed state but the long name. Extend 106 by 28; menu buttons 28 by 28; Save 62 by 36.
- **Icons in one place:** fine. One arrow per row, one menu button per registration, three menu icons on one line.
- **Menus:** fine. Every item has an icon; the destructive one says what it removes.
- **Popovers attach:** fine. The menu opens 5px under its button, right edges equal, inside the window at three widths.
- **Nothing left behind:** both confirms close on Escape. A closed row keeps nothing open; a row closed with an edit says so in its head.
- **Hover and focus:** fine on the heads: a tint on hover, one 2px ring on keyboard focus. Under the stuck bar: F68.
- **Reachable without scrolling:** every row head, always. Save with an edit, always. "Saved" in a long row is not: F62.
- **Things that move:** Save between its states: F65.
- **Words at the edges:** one word alone at 375: F66. Every dialog line ends with more than one word at every width.

**Measured, no finding:**

- No cut text, no sideways scroll, no page overflow, no console error and no control without a name in 167 captures.
- The closed page fits one screen in eight states at 1440 by 900, 700 by 900 and 375 by 812.
- Tab reaches the six heads in page order and nothing else on the closed page. Enter opens, Space closes, focus stays on the head. With App registrations open, Tab goes on into the row: Extend, menu, Extend, menu, menu, Register app.
- Opening a row does not move its own head when nothing above it closes.
- Typing 90 into Audit log, closing the row and opening it again keeps 90. A reload brings 365 back, as on today's page.
- Two rows drawn with edits each say "unsaved changes" in their own head.
- "Saved" at 5.1 to 1 and the red failure text at 6.5 to 1 pass contrast.
- In the Register dialog both fields keep their labels when filled; focus starts on Name; Register is off until a name is typed.

## 10. What our principles lack

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| A closed row's status states; it does not describe the section. When the title is not understood, a description in the status adds questions instead of answering one | The team's UI heuristics, words and states (the audit proposed the first half; the second is new) | F45, F47's hint |
| A status that shows a value beside "not saved" says which of the two is in force | The team's UI heuristics, words and states | F61 |
| A bar that sticks to the window while there is work keeps the result of that work in the same place, keeps one size in every state, and leaves room so that the focused control is never under it | The team's UI heuristics, actions and their results | F62, F65, F68 |
| A proposal that moves a control draws every answer the product already gives through it, not only the plain one | The audit skill, under capture (the audit proposed it; F63 is the part left) | F63 |
| If one row of a list is marked optional, every row that can wait is | The team's UI heuristics (the audit proposed it) | F67 |
| The bar's cold-read rule does not say whether "more than one item" is counted per reader or across readers, nor what to do with one reader in many | The audit skill's bar | The row 5 judgment here |

## 11. What to try with real people

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "People say Copilot stopped signing them in this morning. Fix it." (from the app's home) | Do they find Deployment and the red row? Do they expect a new page? |
| "Keep the audit log for 90 days." | Do they find Save once they type? Do they look for a sign that it was saved? |
| "Change the access token for the knowledge repository." | After Save, do they know it was saved? Do they scroll to look? |
| "Change the retention, then check single sign-on before you save." | What do they think the Audit log row says now: 365 or 90? |
| "This is a new deployment. Is anything left to do?" | Which row do they open first, and can they say when they are done? |
| "Register a helpdesk agent that is not Copilot." | Do they fill the redirect field? |
| "Is the marketplace on, and what does that give your colleagues?" | Can they say what it is from the row alone, or do they open it? |

The audit cannot answer these. It names them.

## 12. Ranked work

**Pass 1, structure:** nothing. The cut list is empty.

**Pass 2, truth:** F62 (the result of a save in a long row), F63 (the restart notices), F61 (which value is in force).

**Pass 3, words:** F45 (carries row 5), then F52, F67 with F48, F69, F70, F64.

**Pass 4, craft:** F65, F66, F68.

**Outside the mock, report only:** F60.

**The shortest path to pass.** Only row 5 fails.

1. Marketplace status: "On" (F45). This is the change that matters: it removes the item 20 readers share.
2. Audit log with an edit: "Unsaved changes, still 365 days", and the same order in the Knowledge row (F61).
3. Fresh deployment: "Optional, records kept forever" (F67). One word, and it answers F48's last question too.
4. Then eight fresh reads, the four questions only: `closed-ok` twice, `closed` once, `closed-unverified` twice, `closed-unsaved` twice, `closed-fresh` once. **Row 5 passes when no reader lists more than one of the proposal's items**, counted as in section 1, and no reader quotes the Marketplace status's words as not understood.

F69 ("Microsoft, sign in once to verify") makes step 4 safer, since "unverified" was D15's second item. F62 and F63 do not fail a row; do them in the same round, because they are the two places where the new Save says less than it knows. The rest is polish.

None of it needs the owner.

## 13. Decisions for the owner

No decision is needed for the verdict.

**Decided, and not counted against any row:** the shorter page (every section starts as a closed row with a title and one status); no line at the top; the leaner App registrations (one line under each name, "Register app" as one button that opens a dialog); the place (the Deployment page, after "What agents are told", admins only); the five setup values with one copy button each, in the order and with the labels of Microsoft's form; the name "App registrations"; expiry of one year with "Extend 1 year".

**For the record, with the evidence, once, no action asked:**

- **The name on a closed row.** Twenty-six of 75 readers write that they cannot tell what an app registration is or why one would be registered. They read the status right. The builder has now tried three statuses to answer it ("3 agents registered", "3 apps registered", "Acme Copilot and 2 more"), and the question stayed each time, so it belongs to the name standing alone on a closed row, without the line that explained it on the long page. Every reader who had a reason to open the row (an expired or expiring secret, a failed load) opened it, and the open row's first line answers the question. An admin who registered the apps knows. Recommendation: leave it.
- **"Extend 1 year".** Four readers ask whether the year counts from today or from the old date (D21, D22, D33, D49); three wonder how an expired secret can be extended (D35, D40, E16). The result line answers the first after the click.
- **Microsoft's labels.** "Token endpoint, also the Refresh endpoint" and "Scope" are asked about by the readers of both value dialogs (D43, E18), as in every earlier recheck.

**Still open and the owner's, not a finding:** which existing clients the list shows. No reader raised it.

## 14. Limits

- This is an expert inspection of a mock. It is not a user test.
- **The mock, as given.** It renders the real Deployment page on canned data (every `/api/` call is stubbed), mounts the new section through the page's own slot, then rearranges the rendered page in the browser into rows. A product version would build the rows into the page. The rows open and close for real, by click and by keyboard, one open at a time; the fields inside the existing sections are the real form and respond to typing. Everything else is static. The per-section "Save" does nothing when clicked; its saving, saved and failed states are drawn by address. Typing in a field does not change that row's status or its Save; the unsaved state is drawn only by `u=`. The App registrations buttons do nothing; its states are reached by `s=`. The buttons inside the existing sections call stubs and were not judged. There is no app frame around the page, so how an admin reaches Deployment was not judged. The same form is also the first-run setup screen of a new deployment, where it would stay open and in order; that screen is not drawn. Dates are relative to today.
- **A note for whoever opens the running mock instead of the pictures:** type into a field and Save stays off. That is the mock, not the design; the pictures show the design.
- **Not reached, and so not passed:** that typing turns Save on and changes the head; that pressing Save leads to the drawn states; a save that needs a restart, and the product's other notices after a save (F63); leaving the page with an unsaved edit; saving one row while another has an edit; the page's own load failure and loading state inside the row frame; that the App registrations clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…" and "Remove registration…"; the page after a removal; where focus goes when the menu or a dialog closes after a real click; Escape and arrow keys in the menu; Escape in the Register dialog and in "Show client ID and URLs" (the mock gives them no close handler).
- **Judgments.** Row 5's verdict is a judgment on a narrow count, set out in section 1 with both other readings. Which reader items count as the proposal's, the owner's, an existing title's or the admin's own is a judgment, printed per reader. Row 6 is passed on what the drawn states show and say, as the earlier rechecks of a static mock did. Rows 3 and 8 are passed on what the drawn states show and measure. Priorities are judgments.
- **Cold reads.** Readers D0 to D50, E1 to E20 and G1 to G4 were run by this reviewer with fresh models, as described in section 1. D0 was the trial run of the method; its answer is kept and counted. They are a proxy for first-time readers. Readers saw the page with no app frame, and most took the product for a setup of Claude because the Marketplace status names Claude; that is not counted. The builder's U1 to U8 and V1 to V4 saw earlier wording and are evidence only of what readers do with the layout. In Appendix A the readers' long dashes are printed as hyphens, because this repository does not take them; nothing else was changed.
- **The sibling page** was compared from its code, not from a capture: this dev server serves only the mock page.
- The fact behind "Extending keeps the same secret" was not read again; earlier rechecks read it in the sign-in library's code.
- Contrast figures are computed from the page's styles. This is not a full accessibility audit: no screen reader was used, and the mock's row heads are buttons added in the browser, not the product's own row.
- Chromium only. No Firefox, no Safari, no real phone, no zoom, no dark theme.
- The capture script is the skill's, run from a scratch copy with the two local changes the earlier reviewers recorded (it starts Playwright's own browser first, and it waits 150 ms for a box that is not on the page). No further change was needed. Pictures are at device scale 1.
- To keep the folder small, captures that add nothing were removed after the checks (listed at the end of `capture-summary.txt`); their measures are kept.
- The reviewer changed no code, did not build the screen, did not edit `STATUS.md` or any earlier audit folder, and wrote only inside this folder.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.

## Appendix A. Every cold-read answer, word for word

Long dashes in the answers are printed as hyphens. Nothing else is changed. The four questions: 1. What is this page for? 2. What would you do first? 3. What do you expect to happen after that? 4. What on this page do you not understand, or would you skip?

### This recheck's readers, D0 to G4 (the current build, `97b21e8e`)

#### Reader D0: `closed`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six areas of an organisation's Claude setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click "App registrations". It is the only row in red, and it says "Secret expired: Acme Copilot fails for 14 people".

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps, with Acme Copilot marked as broken. There should be a way to renew or replace the expired secret. Once that is done, the row should stop being red and the 14 people should be able to use Acme Copilot again.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to agents, but "Includes your description of the knowledge base" does not tell me what else is in there or whether I need to act.
   - "Marketplace" is vague. "Your people can add skills as Claude plugins" does not say where they add them from or whether anyone approves them.
   - "App registrations" does not say what an app is here, or which secret expired and when.
   - I would skip Knowledge, Single sign-on, and Audit log. They all look healthy and need no action.

#### Reader D1: `closed`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows the status of six parts of an organization's AI agent setup: the knowledge source, single sign-on, the audit log, the marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would click "App registrations". It is the only row in red, and it says a secret has expired and Acme Copilot is failing for 14 people.

3. **What do I expect to happen after that?** I expect a detail page that lists the registered apps, with Acme Copilot marked as broken. There should be a way to renew or replace the expired secret. After I do that, the red warning should clear and the app should work again for those 14 people.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the label does not say so.
   - "Knowledge, skills & tools" bundles three things, yet the status only mentions a connected git repository. I can't tell where skills and tools stand.
   - "Marketplace" says people can add skills "as Claude plugins". I am not sure whether that means they publish skills or install them.
   - I can't tell which 14 people are affected or since when.
   - I would skip Single sign-on and Audit log. Both look healthy and need no action.

#### Reader D2: `closed`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows the status of six parts of an organisation's Claude setup: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations.

2. **What would I do first?** I would click "App registrations". It is the only row in red, and it says a secret expired and Acme Copilot is failing for 14 people.

3. **What do I expect to happen after that?** I expect a detail page that lists the registered apps and marks Acme Copilot as broken. It should let me create or paste a new secret, after which the error clears and the app works again for those 14 people.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to agents, but the name does not say so.
   - "Includes your description of the knowledge base" does not tell me whether anything needs doing.
   - "Marketplace" is vague. I cannot tell whether "your people can add skills as Claude plugins" means publishing them or installing them.
   - I would skip "Single sign-on", "Audit log" and "Knowledge, skills & tools". They all look healthy.

#### Reader D3: `closed`, 1440 by 900, the four questions and a fifth: "For each of the six rows, say in a few words what the grey or coloured text on its right tells you, and whether it asks you to do something."

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's Claude setup is configured, with one row per area and a short status for each.

2. **What would I do first?** I would click the last row, "App registrations". It is the only one in red and it reports a failure.

3. **What do I expect to happen after that?** I expect a detail page to open that lists the registered apps, with Acme Copilot marked as having an expired secret. I expect a way to create or paste a new secret there, after which the 14 affected people can use it again.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions given to the agents, but the title does not say so clearly.
   - "Knowledge, skills & tools" shows only a git address. It does not say whether the sync is working or when it last ran.
   - "Fails for 14 people" does not say what fails: signing in, or the app itself.
   - I would skip the five grey rows for now, since they all look fine.

5. **The six rows:**
   - **Knowledge, skills & tools** - Connected to a git repository at git.acme.com/acme/knowledge. No action asked.
   - **Single sign-on** - Sign-in goes through Microsoft and has been verified. No action asked.
   - **Audit log** - Records are kept for 365 days. No action asked.
   - **Marketplace** - It is switched on, so staff can add skills as Claude plugins. No action asked.
   - **What agents are told** - The agents' instructions include your description of the knowledge base. No action asked.
   - **App registrations** - In red: a secret has expired and Acme Copilot is failing for 14 people. Yes, this asks me to act, though it does not say how; I assume I must renew the secret.

#### Reader D4: `closed`, 375 by 812, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It lets an administrator manage how an AI assistant is set up for a company: its knowledge source, sign-in, audit log, plugin marketplace, agent instructions and app registrations.

2. **What would I do first?** I would tap "App registrations". It is the only row in red, and it says a secret has expired and Acme Copilot is failing for 14 people.

3. **What do I expect to happen after that?** I expect a detail screen that lists the registered apps and shows the expired secret for Acme Copilot. It should offer a way to renew or replace the secret. Once that is done, the red warning should go away and the app should work again for those 14 people.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the title does not say so plainly.
   - "Knowledge, skills & tools" combines three things, but the subtitle only mentions one git connection, so I can't tell where skills and tools are managed.
   - "Marketplace" says "your people can add skills as Claude plugins". I am not sure whether this means publishing plugins or installing them.
   - I would skip Single sign-on and Audit log for now. Both look healthy ("Microsoft, verified" and "Records kept 365 days").

#### Reader D5: `closed-ok`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six areas of an organisation's Claude setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click the top row, "Knowledge, skills & tools". It is first in the list, and it shows a connected git repository (git.acme.com/acme/knowledge), which looks like the base the other settings build on.

3. **What do I expect to happen after that?** I expect a detail page to open for that row. It should show the connected repository, its sync status, and options to change or disconnect it, and maybe a list of the skills and tools found in it.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions or system prompt given to agents, but the label does not say so, and "Includes your description of the knowledge base" does not tell me what else is in there.
   - "App registrations: Acme Copilot and 2 more" is vague. I can't tell whether these are apps that connect to Claude or apps Claude connects to.
   - "Marketplace" says people can add skills as Claude plugins, but not where the skills come from or whether anyone has to approve them.
   - I would skip "Single sign-on" and "Audit log". Both look finished (verified, 365 days kept) and need no action.
   - The page has no explanation text, no search, and no sign of which rows need attention, so everything looks equally "done".

#### Reader D6: `closed-ok`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's Claude setup is configured: knowledge source, sign-in, audit log, marketplace, agent instructions and registered apps. Each row shows its current status on the right.

2. **What would I do first?** I would click "Knowledge, skills & tools", the top row. It says it is connected to git.acme.com/acme/knowledge, and I would want to check that connection is the right one.

3. **What do I expect to happen after that?** I expect a detail page or panel to open for that row. It should show the connected repository and let me change or disconnect it, and probably list the skills and tools it provides.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to agents, but the status "Includes your description of the knowledge base" does not tell me what else is in there.
   - "App registrations" is vague. "Acme Copilot and 2 more" does not say what these apps are or why they are registered.
   - "Marketplace" I only partly understand. I cannot tell whether "your people can add skills as Claude plugins" means they publish skills or install them.
   - I would skip "Single sign-on" and "Audit log". Both look already set up (Microsoft verified, records kept 365 days) and need no action.

#### Reader D7: `closed-ok`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six areas of an organisation's Claude setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations.

2. **What would you do first?** I would click the top row, "Knowledge, skills & tools". It is first in the list and says it is connected to git.acme.com/acme/knowledge.

3. **What do you expect to happen after that?** I expect a detail page to open for that row, because each row has an arrow on the right. It should show the connected repository and let me change or disconnect it, and perhaps list the skills and tools it provides.

4. **What do you not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to agents, but the status "Includes your description of the knowledge base" does not tell me what else is in there.
   - "App registrations: Acme Copilot and 2 more" is vague. I can't tell what an app is here or why it is registered.
   - "Marketplace" says people can add skills as Claude plugins, but I don't know where the marketplace is or who "your people" covers.
   - I would skip "Single sign-on" and "Audit log". Both look already set up (Microsoft verified, records kept 365 days) and seem to need no action.
   - Nothing on the page tells me whether anything needs my attention. Every row reads as a settled status, so there is no obvious next step.

#### Reader D8: `closed-ok`, 1440 by 900, the four questions and a fifth: "For each of the six rows, say in a few words what the grey or coloured text on its right tells you, and whether it asks you to do something."

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's Claude setup is configured, in six areas, each with a one-line status.

2. **What would I do first?** I would click the top row, "Knowledge, skills & tools", because it is first and looks like the core of the setup.

3. **What do I expect to happen?** Each row has a small arrow on the right, so I expect a detail page for that area to open. There I would expect to see the connected repository and options to change it.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions given to agents, but the title does not say so plainly.
   - "App registrations" is unclear. I cannot tell what "Acme Copilot and 2 more" are, or what registering an app does.
   - "Marketplace" is slightly unclear: I cannot tell whose marketplace it is or where people add the skills.
   - I would skip "Audit log" and "Single sign-on", because both look finished.

5. **The text on the right of each row** (all of it is grey; none is coloured):

| Row | What the text tells me | Asks me to do something? |
|---|---|---|
| Knowledge, skills & tools | It is connected to a git repository at git.acme.com/acme/knowledge. | No |
| Single sign-on | Sign-in goes through Microsoft, and it is verified. | No |
| Audit log | Records are kept for 365 days. | No |
| Marketplace | It is switched on, and staff can add skills as Claude plugins. | No |
| What agents are told | The instructions include my description of the knowledge base. | No |
| App registrations | Three apps are registered: Acme Copilot and two others. | No |

Nothing on the page asks for action. Every row reads as a status that is already set up, with no warnings or errors.

#### Reader D9: `closed-fresh`, 1440 by 900, the four questions

1. **What is this page for?** It is a settings page titled "Deployment" for setting up an AI agent product for an organization. It lists six areas, each with its current status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click "Knowledge, skills & tools". It is the only row that is already connected (to git.acme.com/acme/knowledge) and the only one not marked optional, so it looks like the core setting to check.

3. **What do I expect to happen after that?** I expect a detail page or panel to open showing the connected repository. It would probably let me check the connection, change the repository, or disconnect it.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. From the status text I guess it is a description of the knowledge base given to the agents, but the title does not say that.
   - "App registrations" is vague. I can't tell which apps, or what registering one does.
   - "Marketplace" does not say what it is a marketplace of.
   - "Records kept forever" on the audit log leaves me unsure whether that is a default or a choice someone made.
   - I would skip the four rows marked "Optional" (single sign-on, marketplace, what agents are told, app registrations) for now.

#### Reader D10: `closed-fresh`, 1440 by 900, the four questions

1. **What is this page for?** It is a settings page for a "Deployment" of AI agents. It lists six areas an admin can set up: knowledge/skills/tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click "What agents are told". The knowledge base is already connected, but this row says there is no description of it, so it looks like the most useful gap to fill.

3. **What do I expect to happen after that?** I expect a detail page or panel to open with a text box where I can describe the knowledge base for the agents. After saving, the row's status should change from "no description" to something showing it is set.

4. **What do I not understand, or would skip?**
   - "App registrations" is unclear. I can't tell what kind of apps are meant or why I would register one.
   - "Marketplace" is vague. I don't know what is being offered or to whom when it is turned on.
   - "What agents are told" is an unusual label. I guess it means instructions or a system prompt, but the status only mentions a knowledge base description, so the scope is unclear.
   - "Records kept forever" for the audit log gives the retention but not what is recorded.
   - I would skip single sign-on, marketplace, and app registrations for now, since they are all marked optional.
   - The page has no overall "done" or "next step" signal, so I can't tell whether the deployment is ready to use as it stands.

#### Reader D11: `closed-fresh`, 1440 by 900, the four questions and a fifth: "For each of the six rows, say in a few words what the grey or coloured text on its right tells you, and whether it asks you to do something."

1. **What is this page for?** It is a settings page called "Deployment". It lists six areas an administrator can set up for an AI agent deployment, and shows the current state of each.

2. **What would I do first?** I would click the top row, "Knowledge, skills & tools", to check that the connected repository is the right one. Nothing on the page is marked as required or broken, so there is no obvious forced first step.

3. **What do I expect to happen after that?** I expect a detail page or panel for that row to open, because each row ends in a small arrow. There I would expect to see the repository connection and be able to change it.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is a description of the knowledge base given to the agents, but the title alone does not say so.
   - "App registrations" does not say which kind of apps or why I would register one.
   - "Marketplace" does not say what is being offered or to whom.
   - I would skip all four rows marked "Optional" until I needed them.
   - "Records kept forever" makes me pause, as I cannot tell whether that is a default or a choice someone made.

5. **The text on the right of each row** (all of it is grey; I see no coloured text):
   - **Knowledge, skills & tools** - "Connected to git.acme.com/acme/knowledge". It is linked to that repository. It asks nothing of me.
   - **Single sign-on** - "Optional, not set up". Sign-on is not configured. It does not ask me to act; it only says I could.
   - **Audit log** - "Records kept forever". Log records are never deleted. It asks nothing of me.
   - **Marketplace** - "Optional, off". The feature is switched off. It does not ask me to act.
   - **What agents are told** - "Optional, no description of the knowledge base". No description has been written. It does not ask me to act, though it hints that something is missing.
   - **App registrations** - "Optional, no apps registered". No apps have been added. It does not ask me to act.

#### Reader D12: `closed-fresh`, 375 by 812, the four questions

1. **What is this page for?** It is a settings page called "Deployment". It lists six areas an admin can set up for an agent system: knowledge, sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status.

2. **What would I do first?** I would tap "What agents are told". It says there is no description of the knowledge base, and the knowledge base is the one thing already connected, so that looks like the most useful gap to fill.

3. **What do I expect to happen after that?** I expect a detail screen to open with a text box where I can describe the knowledge base for the agents. After saving, I expect to come back here and see the row's status change from "Optional, no description" to something showing it is set.

4. **What do I not understand, or would skip?**
   - "App registrations" is unclear. I cannot tell which apps, or what registering one does.
   - "Marketplace" is vague. It does not say what is offered or to whom.
   - "Audit log: Records kept forever" does not say what is recorded, and I cannot tell if "forever" is a choice or a fixed fact.
   - "Knowledge, skills & tools" shows only a knowledge repository link, so I do not know where skills and tools come in.
   - I would skip Single sign-on, Marketplace, and App registrations for now, since all are marked optional.

#### Reader D13: `closed-soon`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows the status of six parts of an organisation's Claude setup: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click "App registrations". It is the only row with a yellow warning dot, and it says the secret for "Acme Copilot (test)" expires in 12 days.

3. **What do I expect to happen after that?** I expect a detail page that lists the registered apps. It should show the expiring secret and offer a way to renew or rotate it.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions or system prompt given to agents, but the label does not say so.
   - "Includes your description of the knowledge base" does not tell me what else is included.
   - "Marketplace" is vague. I cannot tell whether "your people" means all staff or only admins, or where the skills come from.
   - I would skip the single sign-on, audit log, and knowledge rows. They all look healthy and need no action.

#### Reader D14: `closed-error`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six parts of an organization's Claude setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click the "App registrations" row. It is the only one in red and says "Could not load".

3. **What do I expect to happen after that?** I expect a detail page for app registrations to open. It should either load the list properly or show a fuller error with a way to retry.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I would guess it is the instructions given to agents, but the label does not say so.
   - "App registrations" is unclear. I cannot tell which apps are registered or with what, and the error gives no reason.
   - "Marketplace" says people can add "skills as Claude plugins". I am not sure how skills and plugins differ here.
   - I would skip the rows that look healthy: Single sign-on ("Microsoft, verified"), Audit log ("Records kept 365 days") and Knowledge, skills & tools (connected to a git repository).

#### Reader D15: `closed-unverified`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six parts of an organisation's Claude setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations.

2. **What would I do first?** I would click the "Single sign-on" row. It is the only one with a yellow dot, and it says "Microsoft, unverified", so it looks like the one thing that needs attention.

3. **What do I expect to happen after that?** I expect a detail page for single sign-on to open. It should show the Microsoft connection and give me a way to finish verifying it, such as a "Verify" button or steps to follow. Once that is done, I expect the yellow dot to go green or disappear.

4. **What do I not understand, or would skip?**
   - **"What agents are told"** is unclear. I guess it is the instructions given to the agents, but the status "Includes your description of the knowledge base" does not tell me what else is in there.
   - **"App registrations"** is vague. "Acme Copilot and 2 more" does not say what an app registration is or why I would have three.
   - **"Unverified"** does not say what is unverified (the domain, the connection, or something else) or whether sign-on works in the meantime.
   - **"Marketplace"** is a little confusing: "your people can add skills as Claude plugins" mixes skills and plugins without saying how they differ.
   - I would skip "Audit log" and "Knowledge, skills & tools". Both look set up and fine.

#### Reader D16: `closed-unsaved`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page for an organization's Claude setup. It lists six areas, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click the "Audit log" row. It is the only one with a yellow dot, and it says "unsaved changes."

3. **What do I expect to happen after that?** I expect it to open the audit log settings, showing the 365-day retention setting with a pending edit. There should be a way to save or discard it. After saving, the yellow dot should go away.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I would guess it is the instructions or system prompt given to agents, but the label does not say so clearly.
   - "Unsaved changes" on the audit log is unclear. I can't tell whether 365 days is the saved value or the unsaved one.
   - "App registrations: Acme Copilot and 2 more" does not say what an app registration is or does.
   - I would skip "Knowledge, skills & tools," "Single sign-on," and "Marketplace." They look connected, verified, or on, so nothing seems to need attention.

#### Reader D17: `closed-long`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six areas of a company's Claude setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click the "App registrations" row. It is the only one in red, and it says a secret has expired and sign-in fails for 14 people.

3. **What do I expect to happen after that?** I expect a detail page listing the app registrations, with the expired one flagged. There should be a way to enter or rotate a new secret, after which the error clears and those 14 people can connect again.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the system instructions given to agents, but the label does not say so.
   - The long registration name (`acme-copilot-production-tenant-europe-west-3-…`) is hard to read. I can't tell what the app does or what exactly "fails" for those people.
   - I don't know whether the Marketplace being "On" is the intended setting or something to review.
   - I would skip the Knowledge, Single sign-on and Audit log rows, because they look healthy.

#### Reader D18: `closed-long`, 375 by 812, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment." It shows how Claude is set up for a company: the knowledge source, sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would tap "App registrations." It is the only row in red, and it says a secret expired and something is failing for 14 people.

3. **What do I expect to happen after that?** I expect a detail page to open that shows the expired registration and gives me a way to renew or replace the secret. Once that is done, the red warning should go away and the 14 people should be working again.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions given to the agents, but the title does not say so clearly.
   - The long name "acme-copilot-production-tenant-europe-west-3-registered-by-platform-team-2026" is hard to read, and I can't tell what exactly "fails" for the 14 people (sign-in? a tool?).
   - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace). They all look healthy and need no action.

#### Reader D19: `apps-register-form`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page. The open dialog, "Register an app", is for registering an agent app (such as a Microsoft Copilot) so it can sign in.

2. **What would I do first?** I would type a name for the app in the "Name" box, which is already focused. The "Register" button looks greyed out until I do.

3. **What do I expect to happen after that?** The "Register" button becomes active. After I click it, the dialog closes and the new app appears in the "App registrations" list, probably with a secret and an expiry date. I would expect to be shown the secret once so I can copy it.

4. **What do I not understand, or would skip?**
   - I would skip the "Redirect URL" field. It says it is only needed if the agent's setup shows one, and that Microsoft Copilot needs none.
   - I cannot tell what registering actually gives me, because the dialog does not say whether I get a secret, an ID, or something else.
   - The dialog covers the explanatory text under "App registrations" ("For agents that sign…"), so I cannot read what these registrations are for.
   - The "What agents are to…" row is cut off, so its meaning is unclear.
   - Behind the dialog, one secret expired 5 days ago for "Acme Copilot". That looks more urgent than registering a new app, but the dialog does not address it.

#### Reader D20: `apps-other`, 1440 by 900, the four questions

1. **What is this page for?** It is a Deployment settings page for an organization's AI agents. The open dialog registers a new app (an agent that signs in), here named "Helpdesk assistant (EU)" with a redirect URL.

2. **What would I do first?** I would check that the name and redirect URL are right, then click the blue "Register" button.

3. **What do I expect to happen after that?** The dialog closes and "Helpdesk assistant (EU)" appears in the App registrations list with a secret expiry date. I would also expect to be shown a client ID and secret to copy into the agent's setup, probably only once.

4. **What do I not understand, or would skip?**
   - The "Redirect URL, only if the agent's setup shows one" label is vague. I can't tell whether this app needs one, or what happens if I fill it in wrongly.
   - The dialog hides part of the text behind it, so I can't read the full explanation under "App registrations" or the full "What agents are to…" row.
   - "Acme Copilot" has a secret that expired 5 days ago, flagged in red. That looks more urgent than registering a new app, but the dialog is in the way; the half-hidden button next to it probably says "Extend 1 year".
   - I would skip the rows above (Knowledge, Single sign-on, Audit log, Marketplace). They look already set up and unrelated to this task.

#### Reader D21: `apps-menu`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page. It manages how an organisation's agents are set up: knowledge source, single sign-on, audit log, marketplace, and app registrations. The open section, "App registrations", manages the client secrets that apps like Microsoft Copilot use to sign in.

2. **What would you do first?** I would click "Extend 1 year" on the "Acme Copilot" row. Its secret expired 5 days ago and its 14 people cannot sign in, so it is the only urgent thing on the page. I would first close the open menu, which belongs to the "Acme Copilot (test)" row.

3. **What do you expect to happen after that?** The red warning on that row should be replaced by a new expiry date about a year out. The "1 secret expired" label in the section header should disappear. The 14 people should be able to sign in again without anyone re-entering a secret, because the page says extending keeps the same secret. After that I would extend "Acme Copilot (test)" too, since it expires in 12 days.

4. **What do you not understand, or would skip?**
   - I am not sure whether "Extend 1 year" counts from today or from the old expiry date.
   - It is unclear when I should choose "New secret..." instead of extending. I assume it is for a leaked secret, and that it would break the app until the new secret is pasted in.
   - "What agents are told" is vague. I guess it is the instructions or description given to agents, but I would not know without opening it.
   - "None of its 14 people can sign in" does not say whether these are users of the app or people assigned to it.
   - The Helpdesk assistant row's buttons are hidden behind the open menu, so I cannot tell if it has the same actions.
   - I would skip the five rows above (knowledge, sign-on, audit log, marketplace, what agents are told), since they all look healthy. I would also skip "Remove registration..." and "Register app".

#### Reader D22: `apps-menu`, 1440 by 900, the four questions and a fifth: "What is the difference between "Extend 1 year" and "New secret…"? Say what on the page tells you."

1. **What is this page for?** It is a "Deployment" settings page for an admin. It manages how an organisation's agents are set up: the knowledge source, single sign-on, audit log, marketplace, and app registrations. The open section, "App registrations", manages the client IDs and secrets that agents such as Microsoft Copilot sign in with.

2. **What would I do first?** I would click "Extend 1 year" on the Acme Copilot row. Its red text says "Secret expired 5d ago, none of its 14 people can sign in", so it is the only thing actually broken.

3. **What do I expect to happen after that?** The same secret becomes valid for another year, and the 14 people can sign in again without anyone changing settings in Copilot. The red warning on the row and the "1 secret expired" label in the header should go away, replaced by a new expiry date. After that I would also extend "Acme Copilot (test)", which expires in 12 days.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague; the hint "Includes your description of the knowledge base" suggests it is the instructions given to agents, but I am not sure.
   - I can't tell whether "Extend 1 year" adds a year from today or from the old expiry date.
   - The open menu covers the right side of the Helpdesk assistant row, so I can't see whether it has the same buttons.
   - I would skip the five collapsed rows at the top; they all show a healthy status. I would also stay away from "Remove registration…", which is red and destructive.

5. **Difference between "Extend 1 year" and "New secret…"?**
   - "Extend 1 year" keeps the existing secret and only pushes its expiry date out. The page says so directly: "Extending keeps the same secret."
   - "New secret…" is not explained on the page. From its name and key icon, I infer it creates a replacement secret, which would then have to be entered into the app that uses it. The "…" at the end suggests a further step or confirmation before anything happens, whereas "Extend 1 year" has no ellipsis and looks like it acts immediately.
   - "Extend" is the visible button on each row, while "New secret…" is tucked into the "…" menu, which suggests extending is the routine action and a new secret is the less common one.

#### Reader D23: `apps-extend-failed`, 1440 by 900, the four questions

1. **What is this page for?**
   It is an admin settings page called "Deployment". It shows how a company's knowledge base and AI agents are set up: the connected git repo, single sign-on, audit log, marketplace, agent instructions, and app registrations. The open section manages the client secrets that apps like Microsoft Copilot use to sign in.

2. **What would you do first?**
   I would click "Extend 1 year" on the Acme Copilot row. Its secret has expired, an earlier extend attempt failed, and sign-ins are failing right now.

3. **What do you expect to happen after that?**
   I expect the red error to go away and the row to show a new expiry date about a year out. The "1 secret expired" warning in the header should clear, and Acme Copilot should sign in again with the same secret. If it fails again, I would open the "…" menu to look for another option, such as creating a new secret.

4. **What do you not understand, or would you skip?**
   - The error does not say why the extend failed, so I can't tell whether retrying will help.
   - I don't know what is in the "…" menus.
   - "What agents are told" is vague; I assume it is the instructions given to agents, but I'd have to open it to be sure.
   - Helpdesk assistant has no "Extend" button. I assume that's because its expiry is far off, but the page doesn't say.
   - I would skip the top five rows for now. They all look healthy.
   - Acme Copilot (test) expires in 12 days. I would extend it second; it is not urgent.

#### Reader D24: `audit-saved`, 1440 by 900, the four questions

1. **What is this page for?** It is a "Deployment" settings page for an admin. It controls how AI agents are set up for a company: their knowledge source, sign-on, audit log, marketplace, instructions, and registered apps. The Audit log section is open and shows that records are kept for 90 days.

2. **What would I do first?** I would check that 90 days is the right retention period in the "Keep events for" box. If it is not, I would type a new number and press Save.

3. **What do I expect to happen after that?** The green "Saved" label would appear next to the button, and the row summary would change to "Records kept N days". The new setting would apply right away, with no restart. Records older than the new limit would be removed.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I cannot tell what it contains without opening it.
   - "App registrations" says "Acme Copilot and 2 more", but it is unclear what an app registration does here.
   - The Save button looks greyed out next to "Saved", so I cannot tell whether it is disabled or just styled lightly.
   - The description says "unset" keeps records forever, while the help text says "blank, or 0". These mean the same thing but are worded differently.
   - It does not say whether shortening the period deletes old records immediately, or whether that can be undone.
   - I would skip Single sign-on and Knowledge, skills & tools, since they already show as connected and verified.

#### Reader D25: `audit-saved`, 1440 by 900, the four questions and a fifth: "Did the person just change something here, and did it take effect? Say what on the page tells you."

1. **What is this page for?** It is a "Deployment" settings page for an admin. It controls how connected AI agents are set up: their knowledge source, sign-on, audit log, marketplace, instructions, and registered apps. The Audit log section is open, and it sets how long records of agent activity are kept.

2. **What would I do first?** Nothing needs doing in the open section, since it already shows as saved. If I wanted a different retention period, I would type a new number of days in "Keep events for" and press Save.

3. **What do I expect to happen after that?** A "Saved" note would appear next to the button, and the section header would show the new number of days. The change would apply right away, because the page says "Applies without a restart." Records older than that many days would then be removed.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague; I would have to open it to see what text it holds.
   - "App registrations: Acme Copilot and 2 more" does not say what the other two are.
   - The audit log text uses "records", "events" and "recorded calls" for what seems to be the same thing.
   - I would skip Knowledge, Single sign-on and Marketplace, since they already look set up.

5. **Did the person just change something, and did it take effect?** Yes, it looks like they just saved the audit log retention at 90 days.
   - A green "Saved" label sits next to the Save button.
   - The Save button is greyed out, which suggests there are no unsaved changes.
   - The section header reads "Records kept 90 days", matching the 90 in the field.
   - The help text says the setting "Applies without a restart", so it should already be in effect.

   The page does not show what the value was before, so I cannot tell whether 90 is a new number or the same one saved again.

#### Reader D26: `audit-unsaved`, 1440 by 900, the four questions and a fifth: "What was the value before the edit on this page? Say what on the page tells you."

1. **What is this page for?** It is a "Deployment" settings page for an admin. It has sections for the knowledge source, single sign-on, the audit log, the marketplace, what agents are told, and app registrations. The Audit log section is open, and it sets how many days audit records are kept.

2. **What would I do first?** I would check that 90 is the number of days I really want in "Keep events for". Then I would click Save.

3. **What do I expect to happen after that?** The yellow dot and "unsaved changes" should go away. The header line should then read "Records kept 90 days". The change applies without a restart, and records older than 90 days would be removed.

4. **What do I not understand, or would skip?**
   - I would skip the other five sections, since they are closed and show no unsaved changes.
   - The page does not say whether saving deletes the older records right away or later, or whether that can be undone. I would want to know that before saving, because going from 365 to 90 days throws records away.
   - "What agents are told" and "App registrations" are not clear from their one-line summaries alone.

5. **What was the value before the edit?** It was 365 days. The Audit log header says "Records kept 365 days, unsaved changes" with a yellow dot, while the field shows 90. The header shows the saved value, and the field shows the new value not yet saved.

#### Reader D27: `audit-unsaved`, 1440 by 900, the four questions and a fifth: "What does the "Save" button save? Say what on the page tells you."

1. **What is this page for?** It is a "Deployment" settings page for an admin. It has six sections: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Audit log section is open, and it sets how many days audit records are kept.

2. **What would I do first?** I would check that 90 is the number of days I really want in the "Keep events for" box. Then I would click Save.

3. **What do I expect to happen after that?** The retention period changes from 365 days to 90 days. The yellow dot and "unsaved changes" go away, and the header reads "Records kept 90 days". It takes effect right away, because the page says "Applies without a restart". I also expect records older than 90 days to be removed, so I would be careful: that may not be undoable.

4. **What do I not understand, or would skip?**
   - The header says "365 days" but the box says "90". I assume 365 is the saved value and 90 is the unsaved edit, but the page does not say so.
   - The box has no unit. Only the grey help text says it is days.
   - The page does not say whether old records are deleted at once when I shorten the period.
   - "What agents are told" is a vague title; I can only guess what it means from its summary.
   - I would skip the other five sections. They are collapsed and look already set up.

5. **What does the "Save" button save?** It saves only the Audit log setting, which is the "Keep events for" value of 90 days. Three things on the page tell me this:
   - The button sits inside the Audit log card, under that one field.
   - The Audit log header is the only one that says "unsaved changes", with a yellow dot.
   - The other sections are collapsed and show no pending changes.

#### Reader D28: `audit-save-failed`, 1440 by 900, the four questions

1. **What is this page for?** It is a "Deployment" settings page for an admin. It controls how AI agents are set up for a company: their knowledge source, sign-on, audit log, marketplace, instructions, and registered apps. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would you do first?** I would click the blue Save button again. The field says 90, but the header still says records are kept 365 days with unsaved changes, and a red message says the save failed.

3. **What do you expect to happen after that?** I expect the red error to go away and the header to change to "Records kept 90 days" with no yellow dot. Records older than 90 days would then be removed, and the page says this applies without a restart. If the save fails again, I expect the same red message, and my 90 to stay in the box.

4. **What do you not understand, or would you skip?**
   - The error does not say why the save failed, so I do not know what to fix.
   - The field has no unit next to it. I only learn it means days from the small grey text below.
   - I am not sure whether saving 90 deletes the older records right away, or whether that can be undone.
   - "What agents are told" is vague. I guess it is the instructions given to agents, but I am not sure.
   - I would skip the other rows (Knowledge, Single sign-on, Marketplace, App registrations). They look already set up and are not part of this task.

#### Reader D29: `audit-saving`, 1440 by 900, the four questions

1. **What is this page for?** It is a "Deployment" settings page for an admin. It sets up how AI agents work in a company: their knowledge source, sign-in, audit log, marketplace, instructions and registered apps. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would you do first?** I would wait, because the button says "Saving..." and a save is already in progress. The field shows 90 days, so someone has just changed the retention from 365 to 90.

3. **What do you expect to happen after that?** The button should finish saving and the yellow dot should go away. The header line should then read "Records kept 90 days" instead of "365 days, unsaved changes". Records older than 90 days would then be removed, and the page says this applies without a restart.

4. **What do you not understand, or would skip?**
   - The header says "365 days, unsaved changes" while the field says 90 and the button says "Saving...". I can't tell which number is in force right now.
   - The field has no unit next to it. I only learn it is days from the small grey text below.
   - "Unset, they are kept forever" and "blank or 0 keeps them forever" say the same thing twice in slightly different ways.
   - There is no warning that lowering the number deletes old records, and no cancel or undo button.
   - "What agents are told" is vague; I would guess it means the instructions given to agents, but I would have to open it to know.
   - I would skip the other rows (Knowledge, Single sign-on, Marketplace, App registrations), since they look already set up.

#### Reader D30: `audit`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment" for a system that connects AI agents to a company's knowledge, skills and tools. The open section, "Audit log", sets how many days the records of agent activity are kept.

2. **What would I do first?** I would check that 365 is the number of days I want in the "Keep events for" box. If not, I would type a new number and click Save.

3. **What do I expect to happen after that?** The new retention period should take effect right away, since the page says it "applies without a restart". The summary at the top of the section should then show the new number in place of "Records kept 365 days", and records older than that should be removed.

4. **What do I not understand, or would skip?**
   - The Save button looks greyed out. I assume it only becomes active after I change the number, but the page does not say so.
   - "What agents are told" is vague. I can't tell what it contains without opening it.
   - "App registrations" shows "Acme Copilot and 2 more", but it is not clear what an app registration is here.
   - Blank or 0 means "keep forever", which is a little surprising, since 0 could be read as "keep nothing".
   - The page does not say whether shortening the period deletes older records immediately, or whether that can be undone.
   - I would skip the other sections (Knowledge, Single sign-on, Marketplace), since they already look set up.

#### Reader D31: `kb-unsaved`, 1440 by 900, the four questions

1. **What is this page for?**
   It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools.

2. **What would you do first?**
   I would click "Test connection". The address and token are already filled in, and the status says there are unsaved changes.

3. **What do you expect to happen after that?**
   The page checks the address and token against the git host. It then looks for the three folders and fills in "the versions". If it passes, I would click "Save" and expect the yellow "unsaved changes" status to clear.

4. **What do you not understand, or would skip?**
   - "Fills in the versions" is unclear. No version field is visible, so I do not know what gets filled in or where.
   - The section is titled "Knowledge, skills & tools", but the third folder is called "Plugins". I cannot tell if tools and plugins are the same thing.
   - I do not know which change is unsaved. Nothing on the page marks the edited field.
   - The status says "Connected" while there are unsaved changes, so I cannot tell if it describes the saved settings or the ones on screen.
   - "Open change requests will stop working" assumes I know what change requests are here. The page does not explain them.
   - I would skip the three folder fields. The help text says to change them only for a repository laid out by someone else.
   - I would leave the repository address alone, given the warning about changing it.
   - The page is cut off below the Plugins folder, so there may be more fields I cannot see.

#### Reader D32: `kb`, 1440 by 900, the four questions

1. **What is this page for?** It is a deployment settings page for connecting one git repository that stores the knowledge, skills and tools. It is already connected to `git.acme.com/acme/knowledge`.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in and saved, so there is nothing to type first.

3. **What do I expect to happen after that?** The page checks the address and token against the git host and looks for the three folders (KnowledgeBase, Skills, Plugins). I expect it to show a success or failure message and fill in "the versions" somewhere, probably lower down the page.

4. **What do I not understand, or would skip?**
   - I do not know what "fills in the versions" means. No version fields are visible in the screenshot.
   - The intro says "knowledge, skills and tools", but the third folder is called "Plugins". I assume tools and plugins are the same thing, but the page does not say so.
   - I am not sure what "open change requests will stop working" refers to. I guess it means pull requests in the repository.
   - I would leave the repository address alone, because the warning says to change it only if the same repository was moved or renamed.
   - I would skip the access token, because it is already saved.
   - I would leave the three folder names at their defaults.
   - I would skip the "Advanced" section, since it says to open it only if I need to change something.
   - The page is cut off at the bottom, so I cannot see a Save button or what comes after "Advanced".

#### Reader D33: `apps-open`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page. It shows how an organization's AI agent setup is configured: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations with their secrets.

2. **What would I do first?** I would click "Extend 1 year" next to Acme Copilot. Its secret expired 5 days ago and none of its 14 people can sign in.

3. **What do I expect to happen after that?** The red warning should go away and the row should show a new expiry date about a year out. The 14 people should be able to sign in again without anyone changing the secret, since the page says extending keeps the same secret. The "1 secret expired" label in the header should also clear. After that I would extend Acme Copilot (test), which expires in 12 days.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I would guess it is the instructions given to agents, but I would have to open it to know.
   - The "..." menus do not say what is inside them. I would guess rotate or delete.
   - It is unclear whether "Extend 1 year" counts from today or from the old expiry date, and whether it asks for confirmation.
   - Helpdesk assistant has no Extend button. I assume that is because its expiry is far away, but the page does not say.
   - I would skip the top five rows and "Register app". They all look healthy and nothing there needs action.

#### Reader D34: `apps-open`, 1440 by 900, the four questions and a fifth: "After you do that first thing, do you have to change anything in Microsoft Copilot itself? Say what on the page tells you."

1. **What is this page for?** It is a "Deployment" settings page for an admin. It shows how the organisation's setup is connected: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The open section, "App registrations", manages the client IDs and secrets that agents such as Microsoft Copilot use to sign in.

2. **What would I do first?** I would click "Extend 1 year" on the "Acme Copilot" row. Its secret expired 5 days ago and the red text says none of its 14 people can sign in.

3. **What do I expect to happen after that?** The secret should be valid for another year, and the 14 people should be able to sign in again. The red "1 secret expired" warning at the top of the section should go away, and the row should show a new expiry date about a year out.

4. **What do I not understand, or would skip?**
   - I would skip the five collapsed rows above, since they all look healthy.
   - I would leave "Acme Copilot (test)" for afterwards; it expires in 12 days, so it is not urgent yet.
   - "Helpdesk assistant" has no Extend button. I assume that is because its secret is good until Sep 2, 2027, but the page does not say.
   - I cannot tell what is behind the "…" menus.
   - "What agents are told" is a vague label; I can only guess what it holds from its summary, "Includes your description of the knowledge base".

5. **Do I have to change anything in Microsoft Copilot itself?** No. The line under the section heading says "Extending keeps the same secret." Since the secret does not change, the one already stored in Copilot should keep working.

#### Reader D35: `apps-open`, 375 by 812, the four questions

1. **What is this page for?** It is an admin settings page for a company's deployment of AI agents. It shows how the knowledge base, sign-on, audit log, marketplace, agent instructions and app registrations are set up.

2. **What would I do first?** I would click "Extend 1 year" under Acme Copilot. Its secret expired 5 days ago, and none of its 14 people can sign in.

3. **What do I expect to happen after that?** The same secret should become valid for another year, and the red warning should go away. The 14 people should be able to sign in again without anyone changing settings in Copilot.

4. **What do I not understand, or would skip?**
   - I am not sure how "extending" a secret that has already expired works, or whether it is safe to keep the same secret rather than make a new one.
   - "What agents are told" is vague. I guess it is the instructions given to agents, but the title does not say so.
   - I do not know what the "…" menu on each app holds. Perhaps rotate or delete.
   - There is a third registration cut off at the bottom that I cannot read.
   - I would skip Single sign-on, Audit log, Marketplace and Knowledge for now, as they all look healthy.
   - Acme Copilot (test) expires in 12 days. I would extend it next, but it is not urgent.

#### Reader D36: `apps-ok`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's AI agent setup is configured: the knowledge source, single sign-on, audit log, marketplace, agent instructions, and registered apps.

2. **What would I do first?** I would check the open "App registrations" section, since it is the only one expanded. If I needed to connect a new agent, I would click "Register app".

3. **What do I expect to happen after that?** I expect a form or dialog asking for an app name. It should then give me a client ID and a secret to paste into the other app, and the new app should appear in the list with an expiry date.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions given to agents, but I can't tell without opening it.
   - "Marketplace" is unclear: "your people can add skills as Claude plugins" does not say where the skills come from or who approves them.
   - The "..." menus on each app do not show what they offer. I assume rotate secret, rename, or delete.
   - I would skip Single sign-on and Audit log, since both look already set up ("Microsoft, verified", "Records kept 365 days").

#### Reader D37: `apps-extended`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how a company's AI agent setup is configured: the knowledge source, single sign-on, audit log, marketplace, agent instructions, and the apps that sign in with a client ID and secret.

2. **What would I do first?** I would click "Extend 1 year" next to "Acme Copilot (test)". Its secret expires in 12 days, and it is the only item flagged with a yellow warning dot.

3. **What do I expect to happen after that?** The row should turn green and say something like "Extended to Dec 2027, nothing to change in the agent", as the "Acme Copilot" row above it already does. The "1 secret expires in 12 days" warning in the section header should disappear. The secret itself stays the same, so the agent should keep working without any update.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I can't tell what text agents actually receive without opening it.
   - The "…" menus on each app row don't show what they offer; I'd guess rotate, delete or view details.
   - It is unclear why the test app has an "Extend" button and "Helpdesk assistant" does not. Probably the button only appears close to expiry.
   - I would skip the top five rows (Knowledge, Single sign-on, Audit log, Marketplace, What agents are told). They all look healthy and need no action.
   - I would skip "Register app" unless I had a new app to add.

#### Reader D38: `apps-fresh-empty`, 1440 by 900, the four questions

1. **What is this page for?** It is a settings page for a deployment that gives AI agents access to a company knowledge base. It lists six areas you can configure: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would open "What agents are told" and write a description of the knowledge base. The knowledge source is already connected, so this looks like the most useful gap to fill.

3. **What do I expect to happen after that?** The row should expand, like "App registrations" does, and show a text box. After saving, the status should change from "no description of the knowledge base" to something showing a description is set.

4. **What do I not understand, or would skip?**
   - I would skip "Register app" unless I had an agent that signs in with a client ID and secret, such as Microsoft Copilot.
   - I would skip "Single sign-on" and "Marketplace" for now, since both are marked optional.
   - "Marketplace" is unclear to me: the page does not say what is in it or who would use it.
   - "Records kept forever" on the audit log makes me pause. I can't tell whether that is a default I should change.
   - The page gives no sign of whether the deployment is live or whether anything required is still missing.

#### Reader D39: `apps-error`, 1440 by 900, the four questions

1. **What is this page for?** It is a "Deployment" settings page for an admin. It shows how an organization's agent setup is configured: the knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would click "Retry" in the red box. The "App registrations" section says "Could not load the app registrations," and it is the only thing on the page that is broken.

3. **What do I expect to happen after that?** I expect the red error to go away and a list of registered apps to appear, or an empty list if there are none. If it fails again, I expect the same error to stay.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I can't tell if it is a system prompt, a description, or something else without opening it.
   - I would not click "Register app" yet. With the list failing to load, I can't see what is already registered, and I might create a duplicate.
   - "Marketplace: your people can add skills as Claude plugins" is unclear about who "your people" are and what they can add.
   - I would skip the other four rows. They all look healthy (connected, verified, 365 days, on).

#### Reader D40: `apps-long`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page. It manages how an organization's AI agents are set up: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations with their secrets.

2. **What would I do first?** I would click "Extend 1 year" on the first app, the long-named production one. Its secret expired 5 days ago and its 14 people cannot sign in.

3. **What do I expect to happen after that?** The red warning should go away and the row should show a new expiry date about a year out. The 14 people should be able to sign in again without changing anything, since the page says extending keeps the same secret. The "1 secret expired" label at the top of the section should also clear. Next I would extend "Acme Copilot (test)", which expires in 12 days.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I can guess it is the instructions given to agents, but I would have to open it to be sure.
   - I do not know what the "…" menus hold. Probably rotate or delete, but that is a guess.
   - It is unclear whether "Extend 1 year" asks for confirmation or acts immediately.
   - Extending an already-expired secret without changing it seems odd from a security view. I would wonder whether I should rotate it instead.
   - I would skip the five collapsed rows at the top (knowledge, sign-on, audit log, marketplace). They all look healthy and need no action.
   - I would skip the helpdesk app and "Register app". The helpdesk secret is good until Sep 2027.

#### Reader D41: `apps-reveal`, 1440 by 900, the four questions

1. **What is this page for?** It is a deployment settings page, and the pop-up on top is showing a new client secret for the app "Acme Copilot (EU)". The secret is shown only once, so the pop-up wants me to save it now and paste it into the Teams Developer Portal.

2. **What would I do first?** I would click the copy button next to the secret and paste it somewhere safe, such as a password manager or straight into the Teams Developer Portal's OAuth client registration.

3. **What do I expect to happen after that?** The secret lands on my clipboard, perhaps with a brief "copied" confirmation. Then I would click "Done: I've saved it", the pop-up closes, and the app's row in the list behind should show a fresh expiry date instead of the red "expired" warning.

4. **What do I not understand, or would skip?**
   - The collapsed line "Paste these too: Base URL, Client ID, endpoints, Scope" is unclear. I can't tell whether I must paste those for things to work, or only on first setup.
   - "Also under ··· on its row" is cryptic. I take it to mean I can find those values again later in the row's menu, so I would probably skip expanding it now.
   - "Lost it? Use New secret" does not say whether making a new secret breaks the old one.
   - The pop-up covers the list, so I can't see which row this secret belongs to or what is expired.
   - I would ignore the other sections behind it (Single sign-on, Audit log, Marketplace and so on), as they have nothing to do with this task.

#### Reader D42: `apps-reveal-other`, 1440 by 900, the four questions

1. **What is this page for?** It is a Deployment settings page for an admin. A pop-up on top is showing a new client secret for an app called "Helpdesk assistant", and it is shown only this one time.

2. **What would I do first?** I would click the copy button next to the secret and paste it into the agent's OAuth settings (or a password manager). Only then would I click "Done: I've saved it".

3. **What do I expect to happen after that?** The pop-up closes and the secret can never be viewed again. The Helpdesk assistant row stays in the list with "Secret expires Dec 6, 2027". Sign-ins for that agent start working once the secret is in its OAuth settings.

4. **What do I not understand, or would skip?**
   - I would skip the collapsed line "Not changed: Base URL, Client ID, endpoints, Scope". It seems to say those values are the same as before, so I don't need them now.
   - I can't tell where exactly "the agent's OAuth settings" are. The pop-up doesn't link to them.
   - The pop-up hides part of the page behind it. I can see one app row with red text ("Secret e…") and something "expired" at the top of the App registration section, but I can't read them in full.
   - I would ignore the other rows (Knowledge, Single sign-on, Audit log, Marketplace) for now. They look fine and are not related to this task.

#### Reader D43: `apps-values`, 1440 by 900, the four questions

1. **What is this page for?**
This is a pop-up on a Deployment settings page. It shows the connection details for an app called "Acme Copilot (test)": a base URL, a client ID, two endpoint URLs and a scope. You copy these into the Teams Developer Portal to register the app for OAuth sign-in.

2. **What would you do first?**
I would open the Teams Developer Portal's OAuth client registration form in another tab. Then I would click the copy icon beside each field here and paste each value into the field with the same name there, starting with Base URL.

3. **What do you expect to happen after that?**
Each copy icon should put that value on my clipboard, probably with a brief "copied" confirmation. Once every value is pasted, I would click Done and the pop-up should close, returning me to the list of app registrations.

4. **What do you not understand, or would you skip?**
- The client secret is not shown. The text says it was shown only once, when it was made. If I did not save it, I would have to close this and use "New secret" in the ⋯ menu on the app's row.
- I cannot tell whether making a new secret breaks the old one for anything already using it.
- Behind the pop-up there is red text that looks like "Secret expired" or similar, but it is partly covered, so I am not sure which app it applies to.
- "Token endpoint, also the Refresh endpoint" means the same URL goes in two fields in Teams. That is easy to miss.
- The scope value "mcp" is not explained. I would just copy it as is.
- I would skip the "Teams Developer Portal" link if I already had that portal open.

#### Reader D44: `apps-confirm-secret`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page. The open part, "App registrations", manages the secrets that apps such as Acme Copilot use to sign in. A "New secret" dialog is open on top of it.

2. **What would I do first?** I would click Cancel. The dialog is for "Acme Copilot (test)", whose secret is still good for 12 days. The app with the expired secret is "Acme Copilot", one row above. I would then deal with that row instead, trying "Extend 1 year" first.

3. **What do I expect to happen after that?** Cancel should close the dialog and change nothing. Extending should keep the same secret and move its expiry date out a year, so the red "1 secret expired" warning goes away. If I had clicked "New secret" instead, the current test secret would stop working at once. The 2 people who sign in with it would be locked out until the new secret is pasted into Microsoft Copilot.

4. **What do I not understand, or would skip?**
   - The explanatory text under "App registrations" is hidden by the dialog, so I cannot read what extending actually keeps.
   - I am not sure "Extend 1 year" works on a secret that has already expired; the button on that row is partly covered.
   - The dialog does not say where the new secret will be shown or exactly where in Microsoft Copilot it goes.
   - "Helpdesk assistant" has no Extend button, and I do not know why (maybe because it expires in 2027).
   - "What agents are told" is a vague label.
   - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace) and "Register app". They look fine and are not part of this task.

#### Reader D45: `apps-confirm-remove`, 1440 by 900, the four questions

1. **What is this page for?**
   It is a Deployment settings page for an organisation's AI agents. It covers the knowledge source, single sign-on, audit log, marketplace and app registrations. Right now a dialog is asking me to confirm removing the app registration "Acme Copilot (test)".

2. **What would you do first?**
   I would click Cancel. The dialog says two people sign in with this app, it was used 2 hours ago, and removal cannot be undone. I would check with those two people before removing it.

3. **What do you expect to happen after that?**
   The dialog closes and nothing changes. I am back on the App registrations list with all three apps still there. Then I would probably click "Extend 1 year" on "Acme Copilot", since its secret expired 5 days ago and that looks like the real problem.

4. **What do you not understand, or would you skip?**
   - The dialog covers part of the explanatory text under "App registrations", so I cannot read what extending actually keeps.
   - I am not sure what "secret" means for the people using the app: whether an expired secret has already locked them out.
   - "What agents are told" is vague. I would guess it is the instructions given to the agents, but I would not be sure without opening it.
   - "Helpdesk assistant" has no "Extend 1 year" button; I assume that is because its secret does not expire until Sep 2, 2027.
   - I would skip the top rows (Knowledge, Single sign-on, Audit log, Marketplace), because they all look set up and healthy.

#### Reader D46: `marketplace`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows the setup status of a company knowledge deployment: the knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Marketplace section is open, and it controls whether people can add the deployment's skills as Claude plugins in Cowork and on claude.ai.

2. **What would I do first?** I would click "Register this deployment with Claude" to expand it and read the steps. The page says the marketplace is already on and registered, so I would only be checking that the registration was really done.

3. **What do I expect to happen after that?** I expect the row to unfold in place and show instructions for registering the deployment with my Claude organization, probably a link or values to copy. Nothing should change until I press a button.

4. **What do I not understand, or would skip?**
   - "External agent access" is mentioned twice but is not a section on this page, so I don't know where it lives.
   - "Mark as not registered" is confusing. It seems to be a manual flag I set myself, not a real check, so I can't tell if the page actually knows the registration worked. I would not click it.
   - "Claude Code and Codex need none of this" is unclear about what exactly they don't need.
   - "What agents are told" is vague; I would guess it is the instructions given to agents, but I would have to open it to know.
   - I would skip Single sign-on, Audit log, and App registrations, since they look finished.

#### Reader D47: `told`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page for a company's AI agent setup. It shows the connected knowledge repository, single sign-on, audit log, marketplace, app registrations, and the message every agent gets at the start of a session.

2. **What would I do first?** I would click "Edit description" in the open "What agents are told" section. The current description is only 114 of 6,000 characters, so there is room to tell agents much more about what is in the knowledge base.

3. **What do I expect to happen after that?** The grey description box should become editable, with Save and Cancel buttons. After saving, every agent that connects should get the new text at the start of its next session, after the fixed platform message.

4. **What do I not understand, or would skip?**
   - I can't see what the "Platform message (fixed, sent first)" says without expanding it. Since it can't be changed, I would only read it once.
   - "App registrations: Acme Copilot and 2 more" is unclear. I can't tell what the apps are or what registering one does.
   - "Marketplace: your people can add skills as Claude plugins" is vague about who "your people" are and where the skills come from.
   - I would skip Single sign-on and Audit log, since both look already set up (Microsoft verified, records kept 365 days).

#### Reader D48: `sso-unverified`, 1440 by 900, the four questions

1. **What is this page for?** It is a Deployment settings page, and the open section sets up single sign-on so people can log in with their existing Microsoft account instead of a password.

2. **What would I do first?** I would click "Test sign-in configuration". The fields are already filled in and the status says "Unverified - sign in once to confirm".

3. **What do I expect to happen after that?** I expect it to check the provider address, then the application ID and secret, with Microsoft. It may ask me to sign in once. If it works, the status should change from "Unverified" to verified; if not, it should say which value is wrong.

4. **What do I not understand, or would skip?**
   - I would skip "Advanced", since it says the defaults are sensible.
   - The Redirect URI points to `127.0.0.1`, a local address. I am not sure if that is right for a real deployment or only for local testing.
   - It is unclear whether I need to press "Save" before or after the test. The Save button looks greyed out.
   - "Sign in once to confirm" and the "Test" button might be the same step or two different steps; the page does not say.
   - The Application ID `3c1f8e2a-acme-sso` looks like a placeholder, not a real Microsoft ID.
   - I would leave the "Knowledge, skills & tools" section alone, since it already shows as connected. The section at the bottom is cut off, so I cannot read it.

#### Reader D49: `apps-registered`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page. It shows how an organisation's AI agent setup is configured: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations with their secrets.

2. **What would I do first?** I would click "Extend 1 year" on the "Acme Copilot" row. Its secret expired 5 days ago and none of its 14 people can sign in.

3. **What do I expect to happen after that?** The red warning should go away and the row should show a new expiry date about a year out. The page says extending keeps the same secret, so the 14 people should be able to sign in again without anyone reconfiguring anything. The "1 secret expired" label at the top of the section should also clear. Next I would extend "Acme Copilot (test)", which expires in 12 days.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions given to agents, but I would have to open it to be sure.
   - I can't tell what the "…" menus contain, for example whether they offer rotate or delete.
   - It is unclear whether "Extend 1 year" counts from today or from the old expiry date.
   - The two rows with far-off expiry dates have no Extend button; I assume that is because they don't need it yet.
   - I would skip the top five rows (Knowledge, Single sign-on, Audit log, Marketplace, What agents are told). They all look healthy and need no action.

#### Reader D50: `apps-register-failed`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page. The open dialog, "Register an app", is for registering a new app (here "Acme Copilot (EU)") so an agent can sign in. The rows behind it cover knowledge sources, single sign-on, audit log, marketplace and existing app registrations.

2. **What would I do first?** I would click "Register" again, because the red error says "Could not register Acme Copilot (EU). Try again." The name is already filled in, and the redirect URL looks optional.

3. **What do I expect to happen after that?** If it works, the dialog closes and "Acme Copilot (EU)" appears in the App registrations list, probably with a secret and an expiry date. If it fails again, I would cancel and look for a cause, since the error gives no reason.

4. **What do I not understand, or would skip?**
   - The error does not say why registration failed, so I can't tell whether it is the name, a missing redirect URL, or a server problem.
   - The redirect URL field is unclear: "only if the agent's setup shows one" and the placeholder "Microsoft Copilot needs none" suggest I can leave it blank, but I am not certain that applies to this app.
   - Behind the dialog, "1 secret expired" and "Acme Copilot - Secret expired 5d ago" look like a separate problem that needs attention, but the dialog hides the details and the buttons (something ending in "…nd 1 year", probably "Extend 1 year").
   - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace) because they look configured and are unrelated to this task.

#### Reader E1: `closed-unverified`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six areas of a company's AI agent setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations.

2. **What would I do first?** I would click "Single sign-on". It is the only row with a yellow dot, and it says "Microsoft, unverified", so it looks like the one thing that needs attention.

3. **What do I expect to happen after that?** I expect a detail page for the Microsoft sign-on connection to open. It should show why it is unverified and offer a step to verify it, such as confirming a domain or testing a login. After that, the dot should turn green or disappear.

4. **What do I not understand, or would skip?**
   - **"What agents are told"** is unclear. I guess it is the system instructions given to agents, but the status "Includes your description of the knowledge base" does not tell me what else is in there.
   - **"App registrations"** is vague. "Acme Copilot and 2 more" does not say what an app is here or why it is registered.
   - **"Marketplace"** is partly unclear. I cannot tell whether "your people can add skills as Claude plugins" means they publish skills or install them.
   - **Would skip:** "Audit log" and "Knowledge, skills & tools" look fine as they are (365 days kept, repository connected), so I would leave them alone.

#### Reader E2: `closed-unverified`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six areas an organisation sets up for its Claude rollout: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations. Each row shows a one-line status and opens a detail page.

2. **What would I do first?** I would click "Single sign-on". It is the only row with a yellow dot, and it says "Microsoft, unverified", so it looks like the one thing that is not finished.

3. **What do I expect to happen after that?** I expect a detail page for the Microsoft sign-on setup. It should show what is left to verify, probably a domain or connection check, with a button to complete or test it. Once done, I expect the row to turn green or say "verified".

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I assume it is the instructions or system prompt given to agents, but the status "Includes your description of the knowledge base" does not tell me much.
   - "App registrations: Acme Copilot and 2 more" is unclear. I cannot tell whether these are apps that connect to Claude or apps Claude connects to.
   - "Marketplace" says people can "add skills as Claude plugins". I am not sure how this differs from the skills in the "Knowledge, skills & tools" row.
   - I would skip "Audit log" and "Knowledge, skills & tools". Both look already set up (365-day retention, a connected git repo) and need no action.

#### Reader E3: `closed-unverified`, 375 by 812, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment." It lists six areas an organization can set up for its Claude rollout: knowledge sources, single sign-on, audit log, marketplace, agent instructions, and app registrations. Each row shows a one-line status.

2. **What would I do first?** I would tap "Single sign-on." It is the only row with a yellow warning dot, and it says "Microsoft, unverified."

3. **What do I expect to happen after that?** I expect a detail page for the Microsoft sign-on setup to open. It should show what is left to verify, likely a domain or connection check, with a button to finish it. Once that is done, the dot should turn green or go away.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to agents, but the title does not say so plainly.
   - "App registrations: Acme Copilot and 2 more" does not tell me what an app registration is or why I would have three.
   - "Marketplace" says "your people can add skills as Claude plugins." I am not sure how skills and plugins differ.
   - I would skip "Audit log" and "Knowledge, skills & tools." Both look already set up and fine.

#### Reader E4: `closed-unsaved`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas of an organization's AI agent setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click the "Audit log" row. It is the only one with a yellow dot, and it says "unsaved changes".

3. **What do I expect to happen after that?** I expect the audit log settings to open, showing the 365-day retention setting and a way to save or discard the pending change. After saving, the yellow dot should go away.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I assume it is the instructions given to the agents, but the label does not say so.
   - "App registrations" does not say what the apps are registered for. "Acme Copilot and 2 more" tells me little.
   - "Marketplace" is unclear on whether "your people" are publishing skills or installing them.
   - I would skip "Single sign-on" and "Knowledge, skills & tools". Both look set up and working.

#### Reader E5: `closed-unsaved`, 1440 by 900, the four questions and a fifth: "One row says "unsaved changes". What does that mean, which value is in force now, and what would you do about it? Say what on the page tells you."

**1. What is this page for?**
It is an admin settings page called "Deployment". It lists six areas of an organisation's Claude setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations.

**2. What would you do first?**
I would click the "Audit log" row. It is the only row with a yellow dot and darker text, and it says "unsaved changes", so it is the only one asking for attention.

**3. What do you expect to happen after that?**
I expect a detail page or panel for the audit log to open, because every row ends in a ">" arrow. It should show the retention setting with the pending edit, and a way to save or discard it.

**4. What do you not understand, or would skip?**
- **"What agents are told"**: this is vague. I guess it is the instructions given to agents, but "Includes your description of the knowledge base" does not say what else is in there.
- **"App registrations"**: "Acme Copilot and 2 more" does not say what an app registration is or what the other two are.
- **"Marketplace"**: "your people can add skills as Claude plugins" is only clear if you already know what skills and plugins are.
- **Rows I would skip**: "Knowledge, skills & tools" and "Single sign-on" read as healthy ("Connected to git.acme.com/acme/knowledge" and "Microsoft, verified").

**5. The "unsaved changes" row**
- **What it means:** someone edited the audit log settings and the edit has not been saved, so it is not applied yet. The words "unsaved changes" and the yellow dot on that row tell me this.
- **Which value is in force now:** the page does not say clearly. The row reads "Records kept 365 days, unsaved changes", and 365 days could be either the saved value or the new unsaved one. My best guess is that 365 days is the pending edit and an older saved value is still in force, but nothing on this page confirms that.
- **What I would do:** open the Audit log row, compare the saved value with the edited one, then save if the change is intended or discard it if not. I would not leave it pending, because retention of audit records is something you want settled.

#### Reader E6: `closed`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six areas an organization sets up for its AI agents: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations. Each row shows a one-line status.

2. **What would I do first?** I would click the "App registrations" row. It is the only one in red, and it says "Secret expired: Acme Copilot fails for 14 people".

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps, with Acme Copilot marked as broken. I expect a way there to renew or replace the expired secret. After that, the red message should go away and the app should work again for those 14 people.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to agents, but the label does not say so.
   - "Includes your description of the knowledge base" does not tell me whether anything needs doing.
   - "Marketplace" is unclear on whose marketplace it is, and what "add skills as Claude plugins" means in practice.
   - I would skip Single sign-on, Audit log, and Knowledge, skills & tools. Their statuses look healthy ("verified", "Records kept 365 days", "Connected to…").
   - Nothing on the page says the rows are clickable except the small arrows, and there is no explanation of what "Deployment" is deploying.

#### Reader E7: `closed`, 375 by 812, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows the status of six parts of an organisation's setup: the knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would tap "App registrations". It is the only row in red, and it says a secret has expired and Acme Copilot is failing for 14 people.

3. **What do I expect to happen after that?** I expect a detail page that lists the registered apps and shows Acme Copilot with the expired secret. There should be a way to renew or replace the secret, and once that is done the red warning should go away.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions or system prompt given to the agents, but the title does not say so.
   - "Knowledge, skills & tools" groups three things, but the subtitle only mentions one git repository. I can't tell whether skills and tools come from that same repo.
   - I would skip Single sign-on, Audit log and Marketplace, because they all look healthy and need no action.

#### Reader E8: `closed-soon`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six areas of an organisation's AI agent setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click "App registrations". It is the only row with a yellow warning dot, and it says the secret for "Acme Copilot (test)" expires in 12 days.

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps. There I should see the Acme Copilot (test) entry with its expiry date and a way to renew or rotate the secret.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions or system prompt given to agents, but the label does not say so.
   - "Marketplace" is vague. "Your people can add skills as Claude plugins" does not tell me where the skills come from or who approves them.
   - "Knowledge, skills & tools" bundles three things, but the status only mentions one git repository.
   - I would skip "Single sign-on" and "Audit log". Both look healthy ("Microsoft, verified" and "Records kept 365 days") and need no action.
   - The page has no explanation text or any button besides the rows, so I cannot tell what "Deployment" covers as a whole.

#### Reader E9: `closed-soon`, 375 by 812, the four questions

1. **What is this page for?** It is an admin settings page for a company's Claude deployment. Each row shows one area and its current status: the knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would tap "App registrations". It is the only row with a yellow warning dot, and it says the secret for "Acme Copilot (test)" expires in 12 days.

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps. There I should see the expiring secret and a way to renew or rotate it.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to agents, but the title does not say so clearly.
   - "Marketplace" says "your people can add skills as Claude plugins". I am not sure whether that means installing plugins or publishing them.
   - I would skip "Single sign-on" and "Audit log". Both look healthy ("verified", "365 days") and need no action.
   - "Knowledge, skills & tools" shows as connected, so I would skip it too.

#### Reader E10: `closed-ok`, 375 by 812, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It lets an organisation manage how its Claude setup is connected and controlled: the knowledge source, sign-in, audit records, the plugin marketplace, agent instructions and registered apps.

2. **What would I do first?** I would tap "Knowledge, skills & tools". It is the first row, and it shows the git repository everything else seems to depend on (git.acme.com/acme/knowledge).

3. **What do I expect to happen after that?** I expect a detail screen to open. It should show the connected repository, its sync status, and options to change or disconnect it, plus a list of the skills and tools it provides.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to agents, but the title does not say whether I can edit them or only view them.
   - "App registrations: Acme Copilot and 2 more" is vague. I can't tell what kind of apps these are or why they are registered.
   - "Marketplace" says it is "On", but there is no switch on this page, so I can't tell how to turn it off without opening it.
   - I would skip "Single sign-on" and "Audit log". Both look already set up (Microsoft verified, records kept 365 days) and need no action.

#### Reader E11: `closed-error`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's Claude setup is configured, with six rows that each show a one-line status: knowledge source, sign-on, audit log, marketplace, agent instructions and app registrations.

2. **What would I do first?** I would click the "App registrations" row. It is the only one in red and says "Could not load", so it looks like the one thing that needs attention.

3. **What do I expect to happen after that?** I expect a detail page for app registrations to open. It should either retry and show the list, or show an error with a reason and a way to try again.

4. **What do I not understand, or would skip?**
   - "App registrations" is unclear. The page does not say which apps or what they are registered for, and the error gives no reason.
   - "What agents are told" is vague. I would guess it is the instructions given to agents, but I am not sure what I could edit there.
   - "Marketplace" says people can add skills "as Claude plugins". I am not sure how skills and plugins differ here.
   - I would skip "Single sign-on" and "Audit log". They look healthy ("Microsoft, verified" and "Records kept 365 days") and need no action.

#### Reader E12: `kb-unsaved`, 1440 by 900, the four questions

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in, and the status says there are unsaved changes.

3. **What do I expect to happen after that?** It checks the address and token against the git host. It then looks for the three folders and fills in the versions. If the test passes, I would click "Save" and expect the "unsaved changes" note to go away.

4. **What do I not understand, or would skip?**
   - I would leave the three folder names (KnowledgeBase, Skills, Plugins) alone. The page says to change them only for a repository laid out by someone else.
   - I would not touch the repository address. The warning says changing it to a different repository carries nothing over and breaks open change requests.
   - "Fills in the versions" is unclear. No version fields are visible, so I can't tell what versions it means or where they appear.
   - The heading says "tools" but the folder is called "Plugins". I assume these are the same thing, but the page does not say so.
   - I can't tell what the unsaved changes are, since nothing marks which field was edited.
   - The page is cut off at the bottom, so there may be more fields below the Plugins folder that I can't see.

#### Reader E13: `apps-other`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page for an AI agent setup. The open dialog registers a new app, here named "Helpdesk assistant (EU)", so that agent can sign in.

2. **What would I do first?** I would check that the name and the redirect URL (`https://helpdesk.acme.com/callback`) are right, then click **Register**.

3. **What do I expect to happen after that?** The dialog closes and "Helpdesk assistant (EU)" appears as a new row in the App registrations list with a secret expiry date. I would also expect to be shown a client ID and secret once, to copy into the agent's setup.

4. **What do I not understand, or would skip?**
   - "Redirect URL, only if the agent's setup shows one" is vague. I can't tell whether this app needs one, or what happens if I leave it blank or get it wrong.
   - The dialog does not say what I get after registering (a secret? an ID?) or how long the secret lasts.
   - The dialog covers part of the page, so some text is cut off: the "What agents are to…" row, the App registrations description, and the buttons that end in "…nd 1 year" (probably "Extend 1 year").
   - "1 secret expired" on Acme Copilot looks urgent, but it is a separate matter from this dialog, so I would skip it for now.
   - I would skip the rows above (Knowledge, Single sign-on, Audit log, Marketplace); they look already configured.

#### Reader E14: `apps-other`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page for an AI agent product. The open dialog registers a new app, here called "Helpdesk assistant (EU)", so that an agent can sign in with its own credentials.

2. **What would you do first?** I would check that the name and the redirect URL (`https://helpdesk.acme.com/callback`) are right, then click **Register**.

3. **What do you expect to happen after that?** The dialog closes and "Helpdesk assistant (EU)" appears as a fourth row in the App registrations list with a secret expiry date. I would also expect to be shown a client ID and secret once, to copy into the agent's setup.

4. **What do I not understand, or would skip?**
   - "Redirect URL, only if the agent's setup shows one" is vague. I can't tell from here whether this app needs one, or what happens if I leave it blank or get it wrong.
   - The dialog does not say what I get after registering (a secret? an ID?) or how long the secret lasts.
   - The dialog covers part of the page, so the explanation under "App registrations" and the "What agents are to…" row are cut off. The buttons ending in "…nd 1 year" are presumably "Extend 1 year".
   - "Acme Copilot" has a secret that expired 5 days ago, flagged in red. That looks more urgent than registering a new app, but the dialog blocks it.
   - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace); they look already set up and are unrelated to this task.

#### Reader E15: `apps-register-form`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page. The open dialog is for registering a new app, meaning an agent such as a Copilot that signs in to this system.

2. **What would I do first?** I would type a name for the app in the "Name" box, something like "Copilot for the sales team". The Register button looks greyed out until a name is entered.

3. **What do I expect to happen after that?** The Register button becomes active. After I click it, the dialog closes and the new app appears in the "App registrations" list with a secret and an expiry date. I would also expect to be shown the secret once so I can copy it into the agent's setup.

4. **What do I not understand, or would skip?**
   - I would skip the "Redirect URL" box. The label says it is only needed if the agent's setup shows one, and the hint says Microsoft Copilot needs none.
   - I can't tell whether I should be registering a new app at all. The page behind says "1 secret expired" for Acme Copilot, so the real task may be to extend that secret instead, using the "Extend 1 year" button.
   - The dialog covers part of the page, so I can't read the full explanation under "App registrations" or the full "What agents are to…" row.
   - The dialog doesn't say what a "secret" is or what happens to it after registering.

#### Reader E16: `apps-menu`, 1440 by 900, the four questions

1. **What is this page for?** It is an admin "Deployment" settings page for an AI agent or knowledge product. It shows the knowledge source, single sign-on, audit log, marketplace and agent instructions. The open section, "App registrations", manages the client secrets that outside agents such as Microsoft Copilot use to sign in.

2. **What would I do first?** I would click "Extend 1 year" on the Acme Copilot row. Its secret expired 5 days ago and none of its 14 people can sign in, so it is the only thing that is broken right now.

3. **What do I expect to happen after that?** The red warning on that row should change to a new expiry date about a year out. The "1 secret expired" label in the section header should disappear. The 14 people should be able to sign in again without anyone changing settings on the Copilot side, since the page says extending keeps the same secret. Next I would extend Acme Copilot (test), which expires in 12 days.

4. **What do I not understand, or would skip?**
   - I am not sure extending works on a secret that has already expired, or whether that case needs "New secret..." instead.
   - I can't tell what "New secret..." does to the old secret, for example whether it stops working immediately.
   - "What agents are told" is vague. I assume it is the instructions or system prompt given to agents, but the label does not say so.
   - The open menu covers the right side of the Helpdesk assistant row, so I can't see its buttons.
   - I would skip the five collapsed rows at the top, since they all look healthy.
   - I would leave "Remove registration..." and "Register app" alone, since nothing here calls for them.

#### Reader E17: `apps-reveal`, 1440 by 900, the four questions

1. **What is this page for?** It is a Deployment settings page for an admin. The pop-up on top shows a new client secret for the app "Acme Copilot (EU)", which I need to save now because it is shown only once. The secret is meant to be pasted into the Teams Developer Portal, in the OAuth client registration.

2. **What would I do first?** I would click the copy button next to the secret and paste it into the Teams Developer Portal (or a password manager). Only after that would I click "Done: I've saved it".

3. **What do I expect to happen after that?** The pop-up closes and the secret can never be seen again. I would be back at the app list, where the Acme Copilot (EU) row should show a new expiry date instead of a red "expired" warning.

4. **What do I not understand, or would skip?**
   - The line "Paste these too: Base URL, Client ID, endpoints, Scope" is collapsed, so I can't see the values. I would probably need to expand it, but it is easy to miss.
   - I am not sure exactly where in the Teams Developer Portal each value goes.
   - "Lost it? Use New secret in the ··· menu" is clear enough, but I don't know whether making a new secret breaks the old one.
   - The page behind is partly covered. I can't read the full "App regis…" section text or the row that starts "What age…".
   - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace) and the "Extend 1 year" and "Register app" buttons, since they are not part of this task.

#### Reader E18: `apps-reveal-values`, 1440 by 900, the four questions

1. **What is this page for?** It is a dialog that shows a newly created client secret for an app called "Acme Copilot (EU)". It wants me to copy the secret, and some other OAuth values, into the Microsoft Teams Developer Portal. The secret is shown only this one time.

2. **What would I do first?** I would click the copy button next to the client secret and paste it into the Teams Developer Portal, or a password manager, right away. Then I would copy the other fields: Base URL, Client ID, Authorization endpoint, Token endpoint and Scope.

3. **What do I expect to happen after that?** After I click "Done: I've saved it", the dialog closes and the secret can never be viewed again. I would be back on the Deployment page, in the App registrations list, where the app's row should show a valid secret. Once the values are in the Teams portal, the Teams app should be able to sign in against `acme.hexis.software`.

4. **What do I not understand, or would skip?**
   - I am not sure exactly where each value goes in the Teams Developer Portal. The dialog only says "OAuth client registration".
   - "Token endpoint, also the Refresh endpoint" is a little confusing. I assume it means I paste the same URL into two fields.
   - The scope `mcp` is not explained. I would just copy it as is.
   - "Also under ··· on its row" tells me the non-secret values can be found again later, so I could skip copying those now and only save the secret.
   - The page behind the dialog is mostly hidden. I can see red text such as "expired" and "Secret e…" on other rows, but I can't read them fully, so I would ignore them for now.

#### Reader E19: `audit-saved`, 1440 by 900, the four questions

1. **What is this page for?** It is a "Deployment" settings page for an admin. It controls how AI agents are set up for an organisation: their knowledge source, sign-on, audit log, marketplace, instructions and registered apps. The Audit log section is open and sets how many days records are kept.

2. **What would I do first?** I would check the "Keep events for" value. It says 90 and shows "Saved", so nothing needs doing unless I want a different number. If I did, I would type the new number and press Save.

3. **What do I expect to happen after that?** The "Saved" label would appear again and the row header would change to "Records kept N days". The change would apply right away, with no restart. Records older than the new limit would be removed.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I would guess it is the instructions given to agents, but I would have to open it to know.
   - "App registrations" says "Acme Copilot and 2 more", and I cannot tell what registering an app does.
   - The help text mixes "events", "records" and "recorded calls" for what seems to be the same thing.
   - It is not clear whether shortening the period deletes old records at once, or whether that can be undone.
   - Blank or 0 meaning "keep forever" is surprising, since 0 could be read as "keep nothing".
   - The Save button looks greyed out, which I assume is because nothing has changed.
   - I would skip the other rows, since they already look configured.

#### Reader E20: `closed-fresh`, 1440 by 900, the four questions

1. **What is this page for?** It is a "Deployment" settings page for an AI agent product. It lists six areas an admin can configure: knowledge/skills/tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click "What agents are told". Its status says there is no description of the knowledge base, and the knowledge base is already connected, so this looks like the most useful gap to fill.

3. **What do I expect to happen?** I expect a detail page or panel to open with a text box where I can describe the knowledge base for the agents. After saving, I expect the row's status to change from "Optional, no description…" to something showing it is set.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I am guessing it means instructions or a system prompt, but it could be something else.
   - "Marketplace" is unclear. I can't tell what is being bought or shared, or what turning it on would do.
   - "App registrations" is unclear too. I don't know which apps, or why I would register one.
   - "Records kept forever" on the audit log makes me pause. I can't tell if that is a default I should change.
   - I would skip Single sign-on, Marketplace, and App registrations for now, since they are all marked optional.
   - The page has no explanation text, no "required" marker, and no sign of what is finished. I can't tell whether setup is complete or what the next step is.

#### Reader G1: the Knowledge row after Save (`o=kb&u=kb&save=saved`), 1440 by 900, the four questions and a fifth: "Did the person just change something here, and did it take effect? Say what on the page tells you."

1. **What is this page for?** It is a Deployment settings page for connecting one git repository that stores the deployment's knowledge, skills and tools.

2. **What would I do first?** I would click "Test connection", because the address and token are already filled in.

3. **What do I expect after that?** It should check the address and token against the git host, look for the three folders, and fill in the versions. I would expect a success or failure message near the button.

4. **What do I not understand, or would skip?**
   - I would skip the "Advanced" section; it says to open it only if you need to change a default.
   - I would leave the three folder names (KnowledgeBase, Skills, Plugins) alone.
   - I would not touch the repository address, since the page warns that pointing it at a different repository carries nothing over and breaks open change requests.
   - "Fills in the versions" is unclear: no version fields are visible in the screenshot.
   - The intro says "knowledge, skills and tools", but the third folder is called "Plugins", so I am not sure whether tools and plugins are the same thing.

5. **Did the person just change something, and did it take effect?** I can't tell that anything was just changed. The page shows no "Saved" message, no unsaved-changes notice, no test result and no Save button in view. The only status sign is "Connected to git.acme.com/acme/knowledge" at the top right, which matches the address in the field. That tells me a connection exists, not that a recent edit was applied. The screenshot is cut off at the bottom, so a save button or status could be further down.

#### Reader G2: the Knowledge row after Save (`o=kb&u=kb&save=saved`), 375 by 900, the four questions and a fifth: "Did the person just change something here, and did it take effect? Say what on the page tells you."

1. **What is this page for?** It is a deployment settings page for connecting a git repository that stores the deployment's knowledge, skills and tools.

2. **What would I do first?** I would check that the repository address and access token are right, then click "Test connection".

3. **What do I expect after that?** The page should check the address and token against the host, look for the folders in the repository, and fill in the fields below, such as the versions. I would expect a success or error message to appear near the button.

4. **What do I not understand, or would skip?**
   - I would leave the repository address alone, because the page warns to change it only if the same repository was moved or renamed.
   - I don't know what "the versions" refers to; nothing visible explains it.
   - I can't tell whether the dots in the access token box are a saved token or one just typed in.
   - The screenshot is cut off at the "Knowledge folder" field, so I can't see the rest of the page or any Save button.

5. **Did the person just change something, and did it take effect?** I can't tell that anything was changed.
   - The header says "Connected to git.acme.com/acme/knowledge", which matches the address in the box, so the page shows an existing working connection.
   - There is no "Saved" message, no error, and no result under "Test connection", so nothing confirms a recent change or that one took effect.

#### Reader G3: the Knowledge row after a failed save (`o=kb&u=kb&save=failed`), 1440 by 900, the four questions

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools.

2. **What would I do first?** I would click "Test connection". A save has just failed, and the page does not say why, so I would check the address and token before trying again.

3. **What do I expect to happen after that?** The test should tell me whether the address and token work. If they do, it should find the folders and fill in the versions. Then I would click "Save" again and expect the red error to go away and the "unsaved changes" status to clear.

4. **What do I not understand, or would skip?**
   - The error "Could not save. Your change is still here." gives no reason, so I do not know what to fix.
   - I do not know which change is unsaved.
   - The test says it "fills in the versions", but I see no versions on the page, so I do not know what that means.
   - The label says "Plugins folder", but the text above talks about "tools". I am not sure they are the same thing.
   - I would leave the repository address alone, because the warning says changing it can break things.
   - I would also skip the three folder names, since the page says to change them only for a repository laid out by someone else.

#### Reader G4: `audit-unsaved`, 375 by 812, the four questions

1. **What is this page for?** It is a Deployment settings page for an admin. It lets you set up how agents are connected and governed: the knowledge source, single sign-on, the audit log, the marketplace, what agents are told, and app registrations. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would I do first?** I would check that 90 is the number of days I really want in "Keep events for", then click Save. The yellow dot says there are unsaved changes: the saved value is 365 days and the box now says 90.

3. **What do I expect to happen after that?** The retention changes from 365 to 90 days right away, with no restart. The status line should then read "Records kept 90 days" and the unsaved-changes warning should go away. I would also expect records older than 90 days to be removed, which could not be undone.

4. **What do I not understand, or would skip?**
   - I am not sure whether old records are deleted the moment I save or at a later cleanup. The page does not say, and there is no confirmation warning for a change that deletes data.
   - The first paragraph says "unset, they are kept forever" while the helper text says "leave it blank, or enter 0". These mean the same thing, but saying it twice in different words made me pause.
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to agents, but I would have to open it to know.
   - "App registrations: Acme Copilot and 2 more" is unclear on what an app registration is here.
   - I would skip the other collapsed sections (Knowledge, Single sign-on, Marketplace), since they look already set up and need no action.

### The builder's readers, U1 to U8 and V1 to V4 (earlier wording, not counted for the verdict)

Copied as the builder recorded them. Each round's note says what those readers saw.


Twelve models, each given one picture and four questions and nothing else. Answers are word for word. The questions, unless said otherwise: 1. What is this page for? 2. What would you do first? 3. What do you expect to happen after that? 4. What on this page do you not understand, or would you skip?

#### Round three (pictures in `cold17/`)

**What these readers saw**, after the builder's repairs to F44 to F58: one row open at a time; the Save states. Statuses then read: Marketplace "On: people can add skills as Claude plugins" (fresh: "Optional, off: no skills as Claude plugins"); What agents are told "Your description, 114 characters" (fresh: "Optional, no description"); App registrations "1 secret expired, 14 people cannot sign in", "3 agents registered", "Optional, no agents registered".

##### U1. `u1.png`: all rows closed, a secret expired, 1440

1. It is an admin settings page called "Deployment". It lists six areas of a company's setup, each with a one-line status: where knowledge, skills and tools come from (a git repository), single sign-on (Microsoft), the audit log (365 days kept), a marketplace (on), what agents are told (a 114 character description), and app registrations.

2. I would click the last row, "App registrations". It is the only one in red and it says "1 secret expired, 14 people cannot sign in", so it reads as the one thing that is broken right now.

3. I expect a detail page for app registrations to open, showing which registration has the expired secret and giving me a way to replace or renew it. After that I expect the red text to turn into a normal grey status and the 14 people to be able to sign in again. I am guessing it may also show who the 14 people are.

4. Things I do not understand or would skip:
- "App registrations" itself. I can tell something is broken, but not what an app registration is here or how it differs from "Single sign-on", which says "Microsoft, verified" while people cannot sign in. Those two rows seem to contradict each other.
- "What agents are told: Your description, 114 characters". I can guess it is a text that AI agents read about this company, but the character count tells me nothing about whether it is good or needs attention.
- "Marketplace: On: people can add skills as Claude plugins". I do not know whose marketplace this is or what turning it on exposes.
- "Knowledge, skills & tools" bundles three things under one repository link. I cannot tell if the connection is healthy or just configured.
- The page title "Deployment" does not match my idea of the content. It looks like organisation settings, not a deployment.
- Every row looks clickable (arrow on the right) but there is no button, no explanation text and no hint of what is required versus optional. I would skip the five grey rows since they all look fine.

##### U2. `u2.png`: all rows closed, all well, 1440

1. It is an admin settings page called "Deployment". It lists six areas of how the product is set up for a company, each with a one-line status: Knowledge, skills & tools (connected to git.acme.com/acme/knowledge), Single sign-on (Microsoft, verified), Audit log (records kept 365 days), Marketplace (on: people can add skills as Claude plugins), What agents are told (your description, 114 characters), and App registrations (3 agents registered). It looks like a summary that says everything is already set up.

2. Nothing looks broken or asks for action, so I would first just read the status lines. If I had to click something, I would open "Knowledge, skills & tools", because it is first and seems to be the core connection (the git repository the content comes from).

3. I expect the row to open a detail page or panel for that one setting (the arrow on the right suggests this), showing the connected repository and options to change or reconnect it, with a way back to this list.

4. Things I do not understand or would skip:
- "What agents are told": I can guess it is a description text given to AI agents, but "Your description, 114 characters" does not tell me what it says or whether 114 characters is good or bad. 
- "App registrations: 3 agents registered": the title says apps, the status says agents. I do not know if these are the same thing, or what registering one means.
- "Marketplace": I do not know whose marketplace it is or what "add skills as Claude plugins" does in practice.
- "Deployment" as a title: I am not sure if it means this company's installation of the product, or deploying something. There is no sentence explaining the page.
- There is no navigation, no back link and no primary button visible, so I cannot tell where I am in the product or what I am meant to do here beyond checking statuses.
- I would skip Single sign-on and Audit log, since both look done ("verified", "365 days").

##### U3. `u3.png`: all rows closed, a fresh deployment, 1440

1. It is a settings page for setting up ("deploying") a product that gives AI agents access to a company's knowledge, skills and tools. It lists six setup areas, each with a one-line status on the right: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations.

2. I would click the first row, "Knowledge, skills & tools", because it is the only one that is not marked optional and it already shows a connection (git.acme.com/acme/knowledge). I would want to check that the connection is the right one. If that looks fine, I would open "Single sign-on" next, since it says "not set up".

3. I expect the row to open a detail page or panel for that one setting (the arrow on the right suggests it goes somewhere), showing the connected git repository and a way to change or test it. I expect a way back to this list.

4. Things I do not understand or would skip:
- "Marketplace: Optional, off: no skills as Claude plugins". I can guess it publishes skills as plugins for Claude, but the wording is hard to parse and I do not know what turning it on would do.
- "What agents are told: Optional, no description". I do not know if this is a description of the company, of the knowledge base, or instructions for the agents.
- "App registrations: Optional, no agents registered". The title says apps, the status says agents, so I am not sure which it is or why I would register one.
- "Audit log: Records kept forever". I understand it, but it is not clear whether this is a setting I can change or just a place to read the log.
- The page title "Deployment" alone does not tell me what is being deployed or whether setup is finished. There is no overall status, no "done" or "next step" hint, and no explanation text.
- I would skip everything marked "Optional" on a first visit.

##### U4. `u4.png`: all rows closed, a fresh deployment, 375

1. It looks like an admin settings page for setting up this product for a company. The title is "Deployment" and it lists six areas to configure, each with its current status underneath: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations.

2. I would tap the first row, "Knowledge, skills & tools". It is the only row that is not marked "Optional" and the only one that shows something already connected (git.acme.com/acme/knowledge), so it looks like the core of the setup. If I only wanted to finish setup, I might instead tap "Single sign-on", since it says "not set up".

3. I expect a detail screen to open for that row (each row has a right arrow). For the first row I expect to see the connected git repository, with a way to change or disconnect it, and probably lists of the skills and tools. I expect a back control to return to this list.

4. Things I do not understand or would skip:
- "Deployment" as a title: I am not sure if it means "this installation's settings" or something about releasing software. There is no explanation line under it.
- "Marketplace: Optional, off: no skills as Claude plugins". This is the hardest line to read. I cannot tell what turning it on would do or who would see the result. I would skip it.
- "What agents are told: Optional, no description". I guess it is a text that AI agents get about this company, but "no description" does not tell me what is missing or why I would care.
- "App registrations: Optional, no agents registered". The title says apps and the status says agents, so I am not sure what gets registered. I would skip it.
- "Audit log: Records kept forever". I understand it, but I cannot tell if this is a setting I can change or just a statement.
- "Knowledge, skills & tools" bundles three things under one git address. I do not know how skills and tools relate to a knowledge repository.
- There is no back button, menu, header or sign of where I am in the app, and nothing tells me which items are required or what order to do them in. Four of six rows say "Optional", so I would probably leave them all alone.

##### U5. `u5.png`: the Register dialog, empty, 1440

1. This is an admin settings page called "Deployment" for a product that gives AI agents access to a company's knowledge, skills and tools. The open dialog, "Register an app", is for adding a new agent app (for example a Copilot) so it can sign in to the product. Behind it is a list of existing app registrations, each with a secret that has an expiry date.

2. I would type a name for the app in the "Name" field, something like "Copilot for the sales team". I would leave "Redirect URL" empty unless the agent's own setup screen shows one, then click "Register".

3. I expect the dialog to close and the new app to appear in the "App registrations" list with a secret and an expiry date. I expect to be shown an ID and a secret to copy into the agent's setup, probably only once. The dialog itself does not say this, so that is a guess.

4. Things I do not understand or would skip:
- The dialog does not say what I get after "Register" or what to do with it next.
- "Redirect URL, only if the agent's setup shows one" is unclear to me. I do not know where "the agent's setup" is or what the URL should look like. I would skip it and hope that is right.
- The "Register" button looks pale. I cannot tell whether it is disabled until I type a name or just styled that way.
- The background shows "1 secret expired" and "Acme Copilot, Secret expired 5d ago" in red. That looks more urgent than registering a new app, and I do not know whether I should extend that one instead. The "Extend 1 year" buttons are partly hidden by the dialog.
- The explanation text under "App registrations" is cut off by the dialog ("For agents that sign...", "Extending keeps the..."), so I cannot read what registrations are for.
- "What agents are to..." with "114 characters" is cut off and I cannot tell what it is.
- The other rows (Knowledge, skills & tools, Single sign-on, Audit log, Marketplace) I would ignore for this task.

##### U6. `u6.png`: Audit log open after a save, 1440. Its questions: 1. What is this page for? 2. What did the person just do, and did it work? Say what on the page tells you. 3. What would you do next? 4. What on this page do you not understand, or would you skip?

1. This is a "Deployment" settings page for an admin. It lists six areas of setup, each a row with a one-line status: Knowledge, skills & tools (connected to a git repository), Single sign-on (Microsoft, verified), Audit log, Marketplace, What agents are told, and App registrations. The Audit log row is open and shows its settings.

2. The person opened the Audit log section, set "Keep events for" to 90, and pressed Save. It worked. Three things say so: a green "Saved" label sits next to the Save button, the Save button is greyed out (nothing left to save), and the row's summary on the right now reads "Records kept 90 days", matching the field.

3. Nothing more is needed here. I would collapse the Audit log row and move on to whichever other row I came for, or leave the page. If I wanted to be sure, I would reload and check the row still says "Records kept 90 days".

4. Things I am unsure about or would skip:
- The field shows just "90" with no unit inside or beside it. I only learn it means days from the grey help text below and the row summary.
- "Leave it blank, or enter 0, to keep them forever" is a little odd: 0 meaning forever is the opposite of what I would guess, so I would be careful with it.
- "Applies without a restart" is technical. I do not know what would restart, and I would skip it.
- It does not say whether records already older than 90 days are deleted right away. That is a one-way loss, and I would want a warning before saving.
- "Tools, skills and capabilities" and "connected agent": I do not know how these three differ or what counts as an agent. The description says "records", the label says "events", the help text says "recorded calls". I assume they are the same thing.
- I do not see where to actually read the audit log from here; this is only the retention setting.
- "What agents are told: Your description, 114 characters" and "App registrations: 3 agents registered" are unclear to me without opening them. "Marketplace: people can add skills as Claude plugins" I half understand. I would skip all three.

##### U7. `u7.png`: all rows closed, all well, 375

1. It is a settings page for an administrator. It lists the parts of a "Deployment" of some product for an organisation: where its knowledge, skills and tools come from, how people sign in, the audit log, a marketplace, what agents are told, and which apps are registered. Each row shows its current state in one line.

2. I would tap the first row, "Knowledge, skills & tools", because it is at the top and looks like the core of the setup. It says it is connected to git.acme.com/acme/knowledge and I would want to check that. If I came with a task in mind, I would tap the row that matches it instead.

3. I expect a detail page for that one setting to open, with more information and controls to change it, such as the repository address or a reconnect button. I expect a back arrow to return to this list.

4. Things I do not understand or would skip:
- "Deployment" as a title. I cannot tell what is deployed or whether this is the whole settings area or one part of it. There is no product name, no back button and no menu, so I do not know where I am in the app.
- "What agents are told: Your description, 114 characters". I can guess it is a text given to AI agents, but I do not know what it says, who the agents are, or why the character count matters. I cannot tell if 114 is good or bad.
- "App registrations: 3 agents registered". The title says apps and the line says agents. I do not know if these are the same thing.
- "Marketplace: On: people can add skills as Claude plugins". I do not know what a skill is here, which marketplace this is, or who "people" are (staff or outsiders).
- "Knowledge, skills & tools" bundles three things under one git address. I am not sure how skills and tools live in a repository.
- "Audit log: Records kept 365 days". I cannot tell if tapping opens the log itself or only the retention setting. I would skip it unless I needed it.
- Nothing shows whether anything is wrong or needs my attention. Every row looks fine, so I have no clear reason to act on any of them.

##### U8. `u8.png`: App registrations open with the menu, 1440

1. It is an admin settings page called "Deployment" for an organisation's AI agent setup. It lists six areas: the knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The open section, App registrations, manages client IDs and secrets for outside agents such as Microsoft Copilot, and shows when each secret expires.

2. I would click "Extend 1 year" on the first row, Acme Copilot. Its secret expired 5 days ago and the red text says none of its 14 people can sign in, so that is the urgent problem. The menu that is open belongs to the second row, Acme Copilot (test), which still has 12 days left, so I would close it and deal with the expired one first.

3. I expect the red warning on Acme Copilot to go away and be replaced by a new expiry date about a year out. The "1 secret expired" label at the top of the section should disappear. The 14 people should be able to sign in again without anyone changing settings on the Copilot side, because the page says extending keeps the same secret.

4. Things I do not understand or would skip:
- How an already expired secret can be "extended" and still be the same secret. I would trust the note, but I am not sure whether it works instantly or whether the 5 days of expiry mean something else must be redone.
- "New secret..." versus "Extend 1 year". I guess a new secret replaces the old one and has to be pasted into Copilot, which would break sign-in until that is done, but the menu does not say so. I would not click it.
- "Show client ID and URLs": I do not know which URLs these are. I would skip it unless I were setting up the app on the other side.
- "none of its 14 people": I am not sure whether these are people who use that Copilot or people assigned to the registration.
- Helpdesk assistant's row is partly covered by the menu, so I cannot tell whether it also has an Extend button.
- "What agents are told: Your description, 114 characters" and "Marketplace: On: people can add skills as Claude plugins" are unclear to me, and I would leave them alone.
- "Remove registration..." I would avoid, since it is red and looks permanent.
- "Register app" I would skip, since nothing here asks for a new app.

#### Round four (pictures in `cold18/`)

**What these readers saw**, one step later: Marketplace "On: skills can be added as Claude plugins" (fresh: "Optional, off: skills are not Claude plugins"); What agents are told "Your description of the knowledge base" (fresh: "Optional, no description"); App registrations "1 secret expired, its app fails for 14 people", "3 apps registered", "Optional, no apps registered".

##### V1. `v1.png`: all rows closed, a secret expired, 1440

1. This is a settings page for whoever runs the product at a company. It lists six areas of the setup, each with a one-line status on the right: where the knowledge, skills and tools come from (a git repository), single sign-on (Microsoft, verified), the audit log (records kept 365 days), a marketplace (on), what agents are told, and app registrations.

2. I would click the last row, "App registrations". It is the only one in red and it says "1 secret expired, its app fails for 14 people", so something is broken for real users right now.

3. I expect a detail page listing the registered apps, with the one whose secret expired marked. I expect to be able to enter or generate a new secret there, and perhaps see which 14 people are affected. After I fix it, I expect the row on this page to go back to a calm grey status like the others.

4. Things I do not understand or would skip:
- "Deployment" as the title. I cannot tell whether it means this installation of the product or the act of releasing something. Nothing on the page says what is being deployed.
- "App registrations". I do not know what an app is here, who registers it, or what the secret belongs to (the sign-on provider, a chat app, something else). The row tells me it is broken but not what it is.
- "Marketplace: On: skills can be added as Claude plugins". I do not know whose marketplace this is, who can add the skills, or whether "on" exposes anything outside the company.
- "What agents are told: Your description of the knowledge base". I can guess it is a text that AI agents read, but I do not know which agents, or whether a description is already written or still missing. The status reads like a label, not a state.
- "Knowledge, skills & tools". The three words are grouped but the status only mentions one repository, so I cannot tell whether skills and tools live there too.
- I would skip Single sign-on and Audit log, since both look healthy and need nothing from me.
- There is no way back, no navigation, and no hint of where this page sits in the product, so I do not know how I got here or what else exists.

##### V2. `v2.png`: all rows closed, all well, 1440

1. It is an admin settings page called "Deployment". It lists six areas of how the product is set up for the organisation, each as one row with its current state on the right: "Knowledge, skills & tools" (Connected to git.acme.com/acme/knowledge), "Single sign-on" (Microsoft, verified), "Audit log" (Records kept 365 days), "Marketplace" (On: skills can be added as Claude plugins), "What agents are told" (Your description of the knowledge base), and "App registrations" (3 apps registered). It reads as a status overview with doors into each setting, not a place where you do work.

2. Nothing looks broken or asks for attention, so I would not have an obvious first step. If I had to pick, I would click the top row, "Knowledge, skills & tools", because it is first and names the main content. Otherwise I would click whichever row matched the thing I came to change.

3. I expect the row to open a detail page or panel for that one setting, since every row ends in a ">" arrow. For the first row I expect to see the connected git repository and a way to change or reconnect it, and maybe lists of skills and tools. I expect a way back to this list.

4. Things I do not understand or would skip:
- "Deployment" as a title. I am not sure if it means "this installation" or the act of deploying something. There is no line under it saying what the page is.
- "What agents are told", with "Your description of the knowledge base". I guess it is text given to AI agents, but I do not know which agents, or whether a description is already written. The right side reads like a label, not a status, unlike the other rows.
- "App registrations", "3 apps registered". I do not know what kind of apps these are or why they are registered. I would skip it.
- "Marketplace", "On: skills can be added as Claude plugins". I do not know whose marketplace it is, or who adds the skills to what.
- "Knowledge, skills & tools" bundles three things but the status only mentions one git connection, so I cannot tell where skills and tools are.
- There is no navigation, no back link, no search and no indication of who I am or which organisation this is, so I cannot tell where this page sits in the product.
- Nothing shows which rows need action. All six look equally fine, so I cannot tell what is finished and what is optional.

##### V3. `v3.png`: all rows closed, a secret expired, 375

1. It is an admin settings page called "Deployment". It lists six areas of setup for a company's install of the product, each with a one-line status: the knowledge source it is connected to (a git repository), single sign-on (Microsoft, verified), audit log retention (365 days), a marketplace switch (on), the description agents are given of the knowledge base, and app registrations.

2. I would tap "App registrations". It is the only row in red, and it says 1 secret expired and its app fails for 14 people. Everything else reads as healthy.

3. I expect a detail page listing the registered apps, with the broken one marked, when its secret expired, and a way to enter or generate a new secret so those 14 people work again. I would also expect to see which app it is and maybe who the 14 people are.

4. Things I do not understand or would skip:
- "App registrations" does not say what the apps are (chat apps, sign-in apps, something else), so I cannot tell how serious "fails" is or what those 14 people are missing.
- "Marketplace. On: skills can be added as Claude plugins" is unclear. I do not know whose marketplace it is, who can add skills, or whether "On" exposes anything outside the company.
- "What agents are told. Your description of the knowledge base" is vague. I cannot tell if a description has been written or is still empty, and the row shows no status like the others do.
- "Knowledge, skills & tools" bundles three things but the status line only mentions one git connection, so I do not know where skills and tools are managed.
- The page title "Deployment" made me expect releases or versions, not settings. There is no back button, menu or other navigation visible, so I do not know where this page sits in the product.
- I would skip Single sign-on and Audit log, since both look done.

##### V4. `v4.png`: all rows closed, a fresh deployment, 1440

1. It is an admin settings page called "Deployment". It lists six areas for setting up this installation of the product: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations. Each row shows its current state on the right and an arrow to open it. Only the first one looks set up (connected to git.acme.com/acme/knowledge). Four of the others are marked "Optional".

2. I would click the top row, "Knowledge, skills & tools". It is the only row not marked optional besides Audit log, it is first, and it is the one that is already connected, so it looks like the core of the setup. I would want to check that the connection to that git repository is right.

3. I expect a detail page or panel to open for that row, showing the connected repository address and some way to change or test the connection, and probably what knowledge, skills and tools come from it. I expect a way back to this list.

4. Things I do not understand or would skip:
- "Marketplace: Optional, off: skills are not Claude plugins". I cannot tell what turning it on does. The phrase reads like a reason or a warning, not a state, and I do not know what "Claude plugins" has to do with a marketplace here.
- "What agents are told: Optional, no description". I guess it is a text the agents get about this organisation, but "no description" does not say a description of what.
- "App registrations: Optional, no apps registered". I do not know what kind of apps (sign-in apps, chat apps, integrations?) or why I would register one.
- "Audit log: Records kept forever". I understand it, but it is not clear if this row is a setting I can change or a place to read the log.
- "Deployment" as a title is vague. I am not sure if it means this installation's settings or the act of deploying something.
- There is no intro line, no sign of what is required versus done, and no navigation or back link in view, so I cannot tell where I am in the product or whether anything here still needs my attention.
- I would skip Single sign-on, Marketplace, What agents are told and App registrations for now because they say "Optional".

#### What the builder changed after round four (no fresh reader has seen it)

- Marketplace: "On: your people can add skills as Claude plugins"; fresh: "Optional, off".
- What agents are told: "Includes your description of the knowledge base"; fresh: "Optional, no description of the knowledge base".
- App registrations, closed, names the app: "Secret expired: Acme Copilot fails for 14 people"; "Acme Copilot (test): secret expires in 12 days"; "Acme Copilot and 2 more". Open, the head only counts: "1 secret expired".
