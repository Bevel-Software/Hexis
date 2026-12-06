# UX audit, third full recheck: Hexis, the shorter Deployment page with "App registrations" (mock)

**tl;dr:** Ready to show, 8 of 8. The page is what the owner chose, and the place that failed last time is repaired: with an edit in an open row, the head is the title and the arrow, and the Save bar names the field. No reader of 85 lists more than one thing of the proposal that they do not understand. One wording should still change, and it is a wording this round introduced: a closed row with an edit now ends "for now", and every reader who was not asked about it stumbles there (F77). It fails no row. Nothing needs the owner.

**Verdict:** Ready to show, 8 of 8. No row fails. The verdict is narrow in one place only, row 5, and section 1 says what it would be under a stricter reading.

**The one thing:** An admin opens Deployment for one thing at a time, sees on one screen what is set and what needs them, and opens that one row. For this request: see that a secret expired, and extend or replace it.

**The aim:** "A proper interface where an admin can set these registrations up, see when a secret expires, extend it or issue a new one", on "the shorter page": every section a closed row with a title and one status, so the page fits one screen; no line at the top; one line under each registration; "Register app" as one button that opens a dialog (all decided by the owner). **Met?** Yes. Measured: every closed state fits one screen at 1440 by 900, 700 by 900 and 375 by 812, and only one row can be open.

**Keep:**
- Six rows, one status each, one screen. Red only where something is broken, a dot where something waits.
- One row open at a time, with the clicked row kept in view.
- An open row's head: the title and the arrow, nothing else.
- The Save bar: off until there is an edit; with one, the field's name beside a blue Save that stays in view; then "Saved", "Saved. Restart this deployment to apply it." or "Could not save. Your change is still here." in the same place.
- "On", "Microsoft, sign in once to verify", "Default, records kept forever", and the closed App registrations row naming the app.
- "Extending keeps the same secret." and "the 14 people who use it cannot sign in".
- The Register dialog, the secret dialogs, "Show client ID and URLs" and both confirms.

**Cut list:** Empty.

**Move list:** Nothing.

**Fix list** (none fails a row):
1. A closed row with an edit: drop "for now" (F77). Five words.
2. The closed row in the secret dialog: one line again, and no "First setup" (F79).
3. The Save bar's shadow only while something is under it (F80).
4. If cheap: the value that still holds beside "Not saved" (F78); "from today" in the hint (F81).

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | All 25 readers of a closed page call it an admin settings page with a status per row. With an expired secret 4 of 4 open App registrations first (K16, K17, K35, K61); with one that expires soon 1 of 1 (K33); with sign-on unverified 2 of 2 open Single sign-on (K23, K64); with an unsaved edit 10 of 10 open the row with the dot (K13 to K15, K62, K72 to K74, K78 to K80). Eight of eight readers of the open list press "Extend 1 year" on the right registration. After the job the reader moves to the next registration (K43) or says nothing needs doing (K37). In the busiest state both readers copy the secret first (K44, K85). All match the task map. [Blurred first screen](annotated/squint-closed-1440.png) |
| 2 | Aim met | Pass | Measured: all eight closed states fit one screen (the last row ends at y 405 of 900 at 1440 and 700, at y 517 of 812 at 375; with a very long app name 424, 440 and 550). Today's page is 3.18 screens. Set up, see expiry, extend and new secret are drawn with confirm, waiting, failure and result. No line at the top. One line under each name at 1440 and 700. "Register app" opens a dialog. [Today and the shorter page](annotated/pair-today-closed-1440.png) |
| 3 | One reader, one job | Pass | The page renders only for an admin (`DeploymentPage.tsx`, the admin branch). Everything starts behind a closed row. Nothing belongs to another reader |
| 4 | One focus | Pass | Measured at 1440, 700 and 375 by 812: clicking the six heads in order leaves one row open after each click (`stackOpen` 1,1,1,1,1,1), back up the page too, and the clicked head is inside the window each time. No state holds a choice, more than one kind of filled action, or more than one thing to copy outside the two decided value states. The blurred pictures agree ([closed](annotated/squint-closed-1440.png), [open](annotated/squint-apps-open-1440.png), [an edit](annotated/squint-kb-unsaved-1440.png)) |
| 5 | Little to read | Pass, narrowly in one place | The reading load is inside the budget and the cut list is empty. Counted per reader, as every earlier recheck counted: none of 85 readers lists more than one of the proposal's items; 29 list one; 56 list none. The state that failed last time passes its check: five of five readers of the open Knowledge row with an edit name the token as not saved, and none lists the head or the arrow ([picture](annotated/f76-kb-unsaved-1440.png)). Open at P2: F77, one status that seven of seven unasked readers list, one item each |
| 6 | Actions tell the truth | Pass, on the drawn states | Save is off without an edit and filled with one (measured). Readers tell its states apart: not saved (K10, K69 press Save), waiting (K8, K9 wait, and neither says the head and the button disagree), saved (K37, K70), saved and waiting for a restart (K7: "saved, but it has not taken effect yet"), failed (K56 presses Save again; K12). Both links open their row (measured). Register is off until a name is typed, both costly menu actions have a named confirm, a refused copy keeps its message and selects the secret (driven). Open, none an action that lies: F77, F78 |
| 7 | The edges hold | Pass | No cut text, no sideways scroll, no console error and no control without a name in 185 captures. Empty, error and long names are drawn and hold. Keyboard: six Tab stops in page order, Enter opens, Space closes, focus stays on the head with a ring. With the Save bar stuck, no focused control is under it in four states at four window sizes. Tab stays inside every dialog. One word alone on a line in the secret dialog at 1440 and 700 (F79, P3) |
| 8 | Craft and consistency | Pass | Built like the sibling page, External agent access: 48rem shell, no outer card, the shared row's classes and arrow. Titles on x 377, statuses end on x 1041, arrows on x 1049 in all six rows; six heads 44px at 1440 and 700, 62px at 375. Save's top is the same in the five Audit log states (y 413 at 1440 and 700, y 503 at 375). P3 only: F80 (a shadow with nothing under it), F79, F59 |

This is a review rubric, not a usability score or a customer verdict.

**What the verdict hangs on, plainly.** Row 5 is judged by cold reads, counted per reader, as every earlier recheck of this design did: a reader who lists more than one of the proposal's items under question 4 fails the row. None of 85 does. The last recheck failed the row on two readers of the open Knowledge row with an edit. That head is gone, and the five readers of that picture who got the four questions list nothing of the proposal there.

What is left in row 5 is F77. "Unsaved changes, records kept 365 days for now" is listed by five of five readers who were not asked about it, and "still connected for now" by two of two. Each lists that one item. The three readers who were asked which value is in force all answer 365 days. All ten open the right row and expect to save there. So the status does its first job, the rule holds, and the row passes. It is still the first thing to change, and the words it replaced did better.

**The stricter readings, which I do not take.**

- **A changed status must be shown to work before a row passes.** The last recheck gave this as its third reason, beside a count that failed. Here the wording was changed after the last recheck and no reader had seen it. Seven of seven unasked readers stumble on it. Read this way row 5 fails on F77 alone, and the verdict is Not done, 7 of 8, with one five-word change to pass. I do not take it: the bar's rule is the count, the bar allows one item per reader and calls each "a label to fix", and no earlier recheck failed a row on a single item per reader.
- **Count "does the test use the token I typed, and must I save first" as the frame's.** All eight readers of the open Knowledge row with an edit ask it, and three of four readers of the sign-on row. Then one reader lists two (K84: the pale Save, and whether to test before saving) and row 5 fails on one reader in 85. I do not take it: the question is about what "Test connection" and "Test sign-in configuration" do, their help lines are the existing sections' words, and two readers ask it in the sign-on row where nothing of the proposal says "not saved". It is reported under F60.
- **Count what the Save bar covers in a still picture.** Eight readers of the open Knowledge row write that the text under the last field is cut off by the bar. Then three readers list two (K5, K6, K86: where to restart, and the covered text). I do not take it: the last recheck's readers wrote the same about the window's edge and it was not counted; the page scrolls.
- **The bar's literal way, items across all readers.** Ten different items are each not understood by someone. The row fails clearly. No earlier recheck read it so.

**The softer reading.** There is none to take. The count passes as it stands.

This is a judgment. The counts are in the table below, per reader.

**How row 6 was judged.** The mock is static. Clicking Save does nothing, and typing does not turn Save on (measured: typed 90, Save still off). Its states are drawn by address, like every other state of this mock. The earlier rechecks judged a static state on what it draws and says, and I do the same. What clicking leads to is "not reached" and is in the limits.

| Budget (worst state named per line) | Here | Today's page (reference) | Pass at | Fails at |
| --- | --- | --- | --- | --- |
| Reading load, words | Closed page: 1 counted, 36 to 42 words on the page. App registrations open: 20 words of help (50 counted with the list's data; 60 in `long`). Register dialog: 21, with the new line under the redirect field (13 before). Secret dialogs: 34 and 36. "Show client ID and URLs": 55, most of it the decided labels. A Save failure adds 8 words to its row, the restart note 7, "Not saved" and the field's name 4 to 5 | 202 on the first screen, 563 on the page | 40 | more than 60 |
| Sentences of help per open group | 2 in App registrations when something can be extended, 1 otherwise. 1 line of two short sentences in the Register dialog. 2 lines in the secret dialogs | 2 to 9 per section | 1 | 3 |
| Choices before the action | 0 in every state | 0 | 1 | 2 |
| Things to copy in view | 0 on the page. 1 in the secret dialogs. 5 and 6 in the decided states (`values`, `reveal-values`), not counted | 0 | 1 | 3 |
| Kinds of filled action | 0 on the closed page and in App registrations. 1 in a form row with an edit (Save), in the Register dialog and in the secret dialogs. Never 2: one row is open at a time | 1 (Save and continue, 2.8 screens down) | 1 | 2 |
| Outlined actions competing | 2 kinds in App registrations (Extend 1 year, Register app; Retry and Register app in `error`). 2 in the sign-on row (its test button and Save, off) | 1 | 2 | 4 |
| Text sizes | 3 on the closed page (15, 13, 11.5). 4 in the open App registrations row (13, 12.5, 11.5, and 14 for the "⋯" glyph only). 4 where the product's failure banner shows (13.5) | 3 | 4 | 6 |
| Screenfuls | 1.0 closed, at every size. 1.0 with App registrations open at 1440 and 700, 1.14 at 375 by 812. The longest existing row alone: 1.45 at 1440, 1.48 at 700, 2.01 at 375 by 812 (its own length) | 3.18 at 1440, 3.88 at 375 | 1 | more than 1.5 |

Between pass and fail the auditor decides. Two sentences of help in the open section hold, as in every earlier recheck. The line under the redirect field holds: both readers of the empty dialog use it to leave the field empty. The existing sections opened alone hold far more than the budget (212 words in Knowledge, skills & tools, 119 in Single sign-on, 54 to 60 in the other three). That is the product's page as it ships: reported under F60 and not counted. Their length also sets the 1.45 and 2.01 screens.

### Cold reads

Eighty-five fresh reads were run for this recheck, on pictures taken for this recheck, of the current build (`f9e6fe66`). Each reader was a fresh model started with the local `claude` command in a new empty working folder that held only `screen.png`, with a new empty home folder, standard input closed, the two extra-directory variables unset and no MCP servers. Each got the bar's four questions; thirteen got a fifth, named in Appendix A. Answers were written outside the readers' folders, and after each run the folder held only `screen.png`. The reader list is `cold-reads/readers.tsv`, the questions are in `cold-reads/prompts/`, my count per reader is `cold-reads/counts.tsv`, and every answer is in Appendix A, word for word. There is no K59.

The builder's 27 reads after the last recheck are printed in Appendix A too. None of them saw this build: the round-six readers saw a status in the open head and "Registered" on the Marketplace row, the round-seven readers saw "365 days still applies". They are not counted.

**How I counted.** Per reader, under question 4 only, and only what the reader did not understand inside the proposal: a row's status, the row frame with its Save, and the App registrations section with its dialogs. An answer to a fifth question is evidence for a finding and is not added to the count. Not counted, as in the earlier rechecks: a closed row or menu the reader would skip; the page behind a dialog; the inside of an existing section; a right guess, also one given with doubt; what only the admin can know; why a failure happened; the owner's decisions. And the two things the brief sets apart: an existing title, and the name "App registrations".

Counted codes: **F** whether the value beside "for now" is the saved one or the edit, or what "for now" means (F77). **Z** where or how to restart the deployment. **B** the pale Save: has nothing changed, or is something missing. **O** whether anything is left to do (F48). **A** what "fails" in the closed App registrations status (F46). **E** whether "Could not load" is serious. **D** whether "Extend 1 year" counts from today or from the old date (F81). **R** the line under the redirect field (F52). **V** whether this is a "first setup", so whether the values are needed (F79). **H** the shadow above the Save bar, "as if something is cut off" (F80).

Listed and not counted: **t** an existing title ("Marketplace", "What agents are told", "Deployment"). **n** the name "App registrations". **w** "Includes your description": what else is included (read right). **k** "forever": should I change it (read right). **u** whether the section's own test uses the typed or the saved values, and whether to test or to save first (the existing sections' test buttons; F60). **b** the pale Save, guessed right. **p** what a still picture cuts off: under the stuck Save bar, below the window, a wait that cannot be seen moving. **m** a closed "⋯" menu. **g** another right guess. **x** existing content, a decided design, or why a failure happened.

| Reader | Picture (width) | Purpose and first action | Counted | Listed, not counted |
| --- | --- | --- | --- | --- |
| K1 | `kb-unsaved` (1440) | Presses Test connection, then Save. Names the token as not saved | 0 | u, p, x |
| K2 | `kb-unsaved` (1440) | Same | 0 | u, p, x |
| K3 | `kb-unsaved` (1440) | Same | 0 | u, p, x |
| K4 | `kb-unsaved` (1440), fifth: which field is not saved, and which values are in use | Same. Fifth: "The Access token has an unsaved change. The bar at the bottom says so". The saved values are in use | 0 | u, x |
| K5 | `kb-saved-restart` (1440) | Presses Test connection, then would restart the deployment | 1: Z | b, p, x |
| K6 | `kb-saved-restart` (1440) | Same | 1: Z | b, p, x |
| K7 | `kb-saved-restart` (1440), fifth: did a change take effect | Presses Test connection. Fifth: "something was just saved, but it has not taken effect yet" | 0 | p, x. Fifth: sees no restart button |
| K8 | `audit-saving` (1440) | Waits: "a save of the value 90 is already in progress" | 0 | t, x |
| K9 | `audit-saving` (1440) | Waits | 0 | t, x |
| K10 | `audit-unsaved` (1440) | Presses Save: "the value 90 has been typed in but not saved yet" | 0 | t, n, x |
| K11 | `audit-unsaved` (1440), fifth: which value is in force | Presses Save. Fifth: "Not 90". "The page does not show the saved value. My best guess is kept forever" | 0 | t, x. The fifth answer is F78's evidence |
| K12 | `kb-save-failed` (1440) | Presses Test connection, then Save again | 0 | p, x (why it failed) |
| K13 | `closed-unsaved` (1440), fifth: which value is in force | Opens Audit log. Fifth: "365 days. For now tells me" | 0 | t, n |
| K14 | `closed-unsaved` (1440) | Opens Audit log | 1: F | t, n |
| K15 | `closed-unsaved` (1440), fifth: which value is in force | Opens Audit log. Fifth: "365 days" | 0 | t, n |
| K16 | `closed` (1440) | Opens App registrations: the only red row | 1: A | t |
| K17 | `closed` (1440) | Same | 0 | t, w |
| K18 | `closed-ok` (1440) | Opens the first row | 1: O | t, n, w |
| K19 | `closed-ok` (1440) | Same | 0 | t, n, w |
| K20 | `closed-ok` (1440), fifth: what each status says | Same. Fifth: reads all six right. Marketplace: "the feature is enabled" | 0 | t, n |
| K21 | `closed-fresh` (1440) | Opens What agents are told: "the most useful gap" | 1: O | t, n, k |
| K22 | `closed-fresh` (1440) | Same | 1: O | t, n, k |
| K23 | `closed-unverified` (1440) | Opens Single sign-on (the dot), expects to sign in with Microsoft | 0 | t, n |
| K24 | `apps-open` (1440) | Presses Extend 1 year on Acme Copilot | 1: D | t, m |
| K25 | `apps-open` (1440) | Same | 0 | t, m, g |
| K26 | `apps-menu` (1440) | Same | 1: D | t, x |
| K27 | `apps-register-form` (1440) | Types a name. Leaves the redirect field empty, for the right reason | 0 | Behind the dialog |
| K28 | `apps-other` (1440) | Checks the fields, presses Register | 1: R | Behind the dialog |
| K29 | `apps-reveal` (1440) | Copies the secret, then Done | 1: V | g. Behind the dialog |
| K30 | `apps-reveal` (1440) | Same | 1: V | g. Behind the dialog |
| K31 | `marketplace` (1440) | Opens the registration steps to check. "The status line already says Registered" | 0 | x |
| K32 | `marketplace` (1440), fifth: is the marketplace on, and how to turn it off | Same. Fifth: "Yes, it is on". "I would press the Mark as not registered button" | 0 | x |
| K33 | `closed-soon` (1440) | Opens App registrations (the dot) | 0 | t, w |
| K34 | `closed-error` (1440) | Opens App registrations: "Could not load" | 1: E | t, n |
| K35 | `closed-long` (1440) | Opens App registrations | 1: A | t. The long name is hard to read |
| K36 | `kb-saved` (1440) | Presses Test connection | 0 | u, p, x |
| K37 | `audit-saved` (1440), fifth: did a change take effect | Nothing needs doing. Fifth: "Yes": the green "Saved", Save greyed | 0 | t, x |
| K38 | `kb-saving` (1440) | Waits, then Test connection | 0 | p (cannot tell from a still whether the save is stuck), x |
| K39 | `audit` (1440) | Checks 365; would type and Save | 0 | b, t, x |
| K40 | `kb` (1440) | Presses Test connection | 0 | x |
| K41 | `sso` (1440) | Presses Test sign-in configuration | 1: B | u, x |
| K42 | `told` (1440) | Opens the platform message, then Edit description | 0 | t, n, x |
| K43 | `apps-extended` (1440) | Presses Extend 1 year on the test registration | 0 | t, m. Decided ("Extend 1 year") |
| K44 | `apps-reveal-values` (1440) | Copies the secret, then the five values on a first setup | 0 | g. Decided labels. Behind the dialog |
| K45 | `apps-ok` (1440) | Register app, or a menu | 0 | t, m |
| K46 | `apps-reveal-other` (1440) | Copies the secret, then Done. Skips the closed row for the right reason | 0 | Where the agent's settings are: the admin's own. Behind the dialog |
| K47 | `apps-extend-failed` (1440) | Presses Extend 1 year again | 0 | g, m, t, x (why it failed) |
| K48 | `apps-values` (1440) | Copies each value in turn | 0 | Decided labels. Behind the dialog |
| K49 | `apps-confirm-secret` (1440) | Cancels: the test secret has 12 days left | 0 | t. Behind the dialog |
| K50 | `apps-confirm-remove` (1440) | Cancels: used two hours ago | 0 | t, g. Behind the dialog |
| K51 | `apps-empty` (1440) | Register app | 0 | t |
| K52 | `apps-error` (1440) | Presses Retry | 0 | t |
| K53 | `apps-long` (1440) | Presses Extend 1 year on the long-named one | 1: D | t, m. Decided (an expired secret extended) |
| K54 | `apps-registered` (1440) | Presses Extend 1 year on Acme Copilot | 1: D | t, m. Decided (an expired secret extended) |
| K55 | `sso-unverified` (1440) | Presses Test sign-in configuration | 0 | b, u, x |
| K56 | `audit-save-failed` (1440) | Presses Save again | 0 | t, x (why it failed) |
| K57 | `apps-other` (1440) | Checks the fields, presses Register | 1: R | Behind the dialog |
| K58 | `apps-register-form` (1440) | Types a name. Skips the redirect field, for the right reason | 0 | g. Behind the dialog |
| K60 | `closed-ok` (375 by 812) | Opens the first row | 0 | t, n |
| K61 | `closed` (375 by 812) | Opens App registrations | 0 | t |
| K62 | `closed-unsaved` (375 by 812), fifth: which value is in force | Opens Audit log. Fifth: "365 days" | 0 | t |
| K63 | `closed-fresh` (375 by 812) | Opens What agents are told | 1: O | t, n |
| K64 | `closed-unverified` (375 by 812) | Opens Single sign-on | 0 | t, n |
| K65 | `kb-unsaved` (375 by 812) | Presses Test connection, then Save | 0 | u, p, x |
| K66 | `kb-unsaved` (375 by 812) | Same | 0 | u, p, x |
| K67 | `kb-saved-restart` (375 by 812) | Presses Test connection, then would restart | 0 | b, p, x |
| K68 | `apps-open` (375 by 812) | Presses Extend 1 year on Acme Copilot | 1: D | t, m, p |
| K69 | `audit-unsaved` (375 by 812) | Presses Save | 0 | t, n, x |
| K70 | `kb-saved` (375 by 812), fifth: did a change take effect | Presses Test connection. Fifth: "a change was just saved" | 0 | p, x |
| K71 | `audit-saved` (375 by 812) | Checks the value; nothing to do | 1: H | t, n, x |
| K72 | `closed-unsaved` (1440) | Opens Audit log | 1: F | t, n |
| K73 | `closed-unsaved` (1440) | Same | 1: F | t, n |
| K74 | `closed-unsaved` (1440) | Same | 1: F | t, n |
| K75 | `audit-unsaved` (1440), fifth: which value is in force | Presses Save. Fifth: "The page does not show it". Guesses forever | 0 | t, n, x. F78's evidence |
| K76 | `audit-unsaved` (1440), fifth: which value is in force | Same. Fifth: the same | 0 | t, n, x. F78's evidence |
| K77 | `audit-unsaved` (1440), fifth: what was the value before the edit | Presses Save. Fifth: "The page does not show the old value" | 0 | x. F78's evidence |
| K78 | `closed-unsaved` (375 by 812) | Opens Audit log | 1: F | t, n |
| K79 | `closed-unsaved`, the edit in the Knowledge row (1440) | Opens Knowledge, skills & tools (the dot) | 1: F | t, n |
| K80 | `closed-unsaved`, the edit in the Knowledge row (1440) | Same | 1: F | t, n |
| K81 | `kb-unsaved` (1440) | Presses Test connection, then Save | 0 | u, p, x |
| K82 | `kb-unsaved` (1440) | Same | 0 | u, p, x |
| K83 | `sso` (1440) | Presses Test sign-in configuration | 0 | b, x |
| K84 | `sso` (1440) | Same | 1: B | u, p, x |
| K85 | `apps-reveal-values` (1440) | Copies the secret, then the values on a first setup | 0 | g. Decided labels. Behind the dialog |
| K86 | `kb-saved-restart` (1440) | Presses Test connection | 1: Z | p, x |

No reader lists more than one item. Twenty-nine list one. Fifty-six list none.

Per item, counted: **F** 5 of the 5 readers of `closed-unsaved` who got the four questions only, and 2 of 2 of the same page with the edit in the Knowledge row; none of the 3 who were asked which value is in force. **D** 5 of the 9 readers of an open list with registrations. **O** 3 of 3 readers of a fresh deployment, and 1 of 4 of the healthy page. **Z** 3 of the 4 readers of `kb-saved-restart` who got the four questions only. **A** 2 of 4 readers of an expired secret on the closed page, one of them with the short name. **B** 2 of 4 readers of the sign-on row. **R** 2 of 2 readers of the filled Register dialog, none of the 2 of the empty one. **V** 2 of 2 readers of the secret dialog after Register, neither of the 2 who saw it with its row of values open. **E**, **H** one each.

Not counted: **t** all 25 readers of a closed page list "Marketplace" or "What agents are told", most both. **n** 20 of those 25 write something about "App registrations" or its status. **u** all 8 readers of `kb-unsaved`, 1 of `kb-saved`, 3 of 4 of the sign-on row. **p** 16 of the 18 readers of the open Knowledge row. **b** 6 readers. **k** 2 of 3 on a fresh deployment.

**Purpose and first action against the task map.** They match in every state that asks for something. In the two states that ask for nothing: on the healthy page all readers open the first row because it is first. On a fresh deployment three of three open "What agents are told" as "the most useful gap"; none calls a row required.

It is a proxy for a first-time reader, not a user test.

### The best version

Repairs, not a redesign. The shape the owner chose is right and is built.

- **As it opens:** six closed rows, a title and one status each, on one screen. As built.
- **One row open at a time**, as built. An open row's head is its title and the arrow, as built.
- **An open form row with an edit:** the Save bar names the field, as built. Where the saved value is one short value, it could say it too: Not saved: "Keep events for", still 365.
- **A closed row with an edit:** "Unsaved changes" and what still holds, with no "for now".
- **App registrations open:** as built.
- **Leaves the page:** nothing.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `f9e6fe66`, working tree clean. The mock page `mock-app-reg.html?<query>` on the dev server that was already running. It was not restarted.
- **What the mock is:** the real Deployment page on canned data (every `/api/` call is stubbed), with the new section mounted through the page's own slot. The mock then rearranges the rendered page in the browser into rows. A product version would build the rows into the page.
- **What works in the mock:** the rows open and close for real, by click and by keyboard, one open at a time. While a row is open its head shows the title and the arrow only; the status shows again when it closes. The fields inside the existing sections are the real form and take typing.
- **What is static:** the per-section "Save" does nothing when clicked; its saving, saved, restart and failed states are drawn by address. Typing does not change a row's status or its Save; the unsaved state is drawn only by `u=`. The App registrations buttons do nothing; its states are reached by `s=`. The buttons inside the existing sections call stubs and were not judged.
- **Scope:** the proposal is the row frame around all six sections (heads, statuses, opening and closing, the per-section Save, the page with no outer card) and the whole App registrations section with its menu and dialogs. The inside of the five existing sections is the product as it ships; findings only about it are in F60, "existing product, report only", and fail no row.
- **States, 55 and extras:** the closed page in eight states, and with an edit in the Knowledge row and in two rows; each existing section open, with an edit, saving, saved, saved with a restart, and failed; a fresh deployment with each row open; both links that name a section; App registrations open in 21 states with every dialog; today's page as the reference. Each at 1440, 700 and 375 by 900; the closed page and twelve open states also at 375 by 812. 185 captures by the plan, none failed.
- **Driven:** every row head by click, in order and back, without closing; the same from the end of a long open row; Tab through the closed page; Enter and Space on a head; a head opened by keyboard while another row is open; Tab into an open row and back; typing into Audit log, closing, opening again, reloading; clicking the drawn Save; both links, also with another row asked for; hover; every dialog's first focus, Tab trail and Escape; Register enabling; a copy refused and a copy allowed; Tab through the Knowledge row in four states with the Save bar stuck, at four window sizes.
- **Who audited:** a fresh reviewer who did not build the screen and saw none of the builder's notes or pictures. Read: the request and the owner's decisions as given, the three audits being rechecked, the status file with the builder's claims (each checked here), the builder's 27 cold-read answers, and the code of the mock's row frame where a measurement pointed at it.
- **Files:** `make-plan.mjs` writes `plan.json` and `plan-phone.json` (the last recheck's plan, unchanged but for its first line). `check-rows.mjs`, `check-apps.mjs`, `check-extra.mjs` and `check-focus.mjs` are the last recheck's scripts with the path changed (`measures/rows.json`, `rows-brief.json`, `apps.json`, `extra.json`, `focus.json`). `check-new.mjs` is new: the Save bar's words, place and shadow per state, the closed page with an edit in the Knowledge row, the open heads (`measures/new.json`). `summarise.mjs` prints the budget numbers (`measures/summary.txt`). `annotate-spec.json` draws the marked pictures. `cold-reads/` holds every answer, the questions, the reader list and the counts.

## 3. Against the reference and the sibling

The reference is the Deployment page as it ships (`s=today`). The sibling is External agent access, the product's page that already uses closed rows with a status. This dev server serves only the mock page, so the sibling is compared from its code, as in the earlier audits.

![Today's page and the shorter page, first screens at 1440](annotated/pair-today-closed-1440.png)

| Shape | Today's page | The shorter page | External agent access (from code) | Same, on purpose, or by accident? |
| --- | --- | --- | --- | --- |
| Jobs on the page | Five, all open at one weight | Six, all closed | One open, closed rows below | Different on purpose: the owner |
| Steps to finish the lead job (extend a secret) | Not possible | Open the row, press Extend 1 year | | New |
| Choices asked of the reader | 0 | 0 | 0 | Same |
| Section headings | 4 at 15px and one small capital label | 6 row titles at 13px | Row titles at 13px | Same as the sibling, on purpose |
| Words on the first screen, and in total | 202 counted; 563 | 36 to 42; the same | | Different on purpose |
| Filled actions | 1, at the end of the form | 0 closed; 1 in a row with an edit | 1 | Different on purpose |
| Column width, where the title starts | 896px shell with one outer card; title at x 296 | 768px, no outer card; title at x 360 | 768px, no outer card | Same as the sibling, on purpose |
| Page height in screenfuls | 3.18 (1440), 3.88 (375) | 1.0 closed; at most 1.48 with the longest row open (2.01 at 375 by 812) | About 1 | On purpose |
| How the page ends | "Save and continue" after the last field | The last row | The last row | On purpose |
| Do open rows close each other | No rows | Yes | Yes: rows share a group | Same as the sibling |
| What a closed row says | No rows | Always a status | A status only when there is one to give | Different on purpose: the owner |
| What an open row's head says | No rows | The title and the arrow | Its summary and the arrow, the same open and closed | Same as the sibling now |
| Where the result of a save shows | Banners above the form | Beside the row's Save, in one bar that stays in view | | Different on purpose |
| One name per state | "Registered" for the Marketplace | "On" closed, "Registered" inside. The two no longer show on one screen | | F73, left open; see section 7 |

**The parts.** The row is the sibling's card row, class for class, and the arrow that turns a quarter when open. Inside the open App registrations row the buttons, the menu, the confirm and the dialogs are the product's own components. Save is the product's Button.

## 4. The three most important conclusions

### 4.1 The open row with an edit is repaired

![The open Knowledge row with an edit, the last build and this one](annotated/pair-before-after-kb-unsaved-1440.png)

Last time all eight readers of this picture listed its head, "Unsaved changes, still connected" beside the arrow, and two listed two things in it. Now the head is the title and the arrow. The Save bar says: Not saved: "Access token". Five of five readers who got the four questions name the token as the thing not saved, expect the note to go away after Save, and list neither the head nor the arrow. Asked, a sixth names the field and says the saved values are in use. While saving, no reader says the head and the button disagree. After a save that needs a restart, readers say they would restart the deployment; none asks whether it happens by itself.

### 4.2 The one wording that got worse is the one nobody read

![A closed row with an edit, the last build and this one](annotated/pair-before-after-closed-unsaved-1440.png)

The last recheck verified "Unsaved changes, records still kept 365 days". The builder then tried two other wordings, and the last one, "records kept 365 days for now", was seen by no reader. "I can't tell whether 365 days is the old value still in force or the new unsaved one" (K14; K72, K73, K74 and K78 in nearly the same words). In the Knowledge row the same pattern reads "still connected for now": "It hints that something will disconnect, but it does not say what, when, or whether saving prevents it" (K80). Asked directly, readers get 365 right. The words work when read slowly and not at a glance, and a status is read at a glance.

### 4.3 What every reader still writes down is not the proposal's

Three things come back in almost every answer and none is in scope. On the closed page: what a marketplace offers and what agents are told (the product's titles standing alone, which comes with the shape the owner chose). In the open Knowledge row with an edit: whether "Test connection" uses the token as typed (the existing section's help line does not say). On a fresh deployment: whether anything is left to do (a line above the rows, which the chosen shape does not have). Each is on record with its evidence in sections 6 and 13. None needs a decision for this verdict.

## 5. Task map

| Surface and state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All rows closed, a secret expired (`closed`) | Admin | See what needs them | The red status on App registrations | Open that row | The row, open | Five calm rows | F46, a hint |
| A secret expires soon (`closed-soon`) | Admin | The same, with time | The dot on App registrations | Open it now or later | | | None |
| All well (`closed-ok`) | Admin with an errand | Change one setting | Nothing leads | Open the row they came for | | | None in the proposal |
| A fresh deployment (`closed-fresh`) | Admin after first setup | See what is set | Nothing leads | Open what they want | | | F48, the owner's shape |
| Sign-on not verified (`closed-unverified`) | Admin | Finish sign-on | The dot on Single sign-on | Open, test | | | None |
| An edit not saved (`closed-unsaved`) | Admin | Finish the edit | The dot on that row | Open, Save | | | F77 |
| The list did not load (`closed-error`) | Admin | Get the list | "Could not load", red | Open, Retry | Not reached | | None |
| A very long app name (`closed-long`) | Admin | See what needs them | The red status, two or three lines | Open that row | | | F46, a hint |
| A form row open, no edit | Admin | Look, or change one setting | Its fields | Type | Not reached: typing does not turn Save on in the mock | Save, off | Limit |
| A form row with an edit | Admin | Save it | The blue Save, in view, and the field's name beside it | Save | "Saved" | The other rows, closed | F78 |
| Saving | Admin | Wait | "Saving…" | None | | | None |
| Saved; saved, needs a restart; save failed | Admin | Done; restart; try again | "Saved"; the sentence; the red line | None; restart; Save again | | | None in the proposal |
| The Marketplace row open | Admin | Check or change the registration | The registered line and its button | Mark as not registered | | | None |
| App registrations open, a secret expired | Admin | Get sign-ins working | The red line on that registration | Extend 1 year | The green line | The hint, the other registrations | F81 |
| Extending; extend failed | Admin | Wait; try again | The registration's line | None; Extend 1 year again | | | None |
| All well; none yet; did not load | Admin | Look; add; retry | The list; Register app; the banner | | | | None |
| The menu | Admin | A rarer action | The menu | Pick | A confirm or a dialog | | None |
| New secret confirm; Remove confirm | Admin | Decide | The sentence | Cancel, or the named action | The secret dialog; not reached | | None |
| Register dialog | Admin | Add an agent | Name | Register | The secret dialog | The redirect field | F52, a hint |
| Secret dialog, after Register and after New secret | Admin | Save the secret | The secret | Copy, then Done | The new registration first in the list | The closed row of values | F79 |
| Show client ID and URLs | Admin | Paste the values | The values | Copy each, Done | | The note on the secret | None |
| A link that names a section | Admin | Arrive at that section | That row, open | | | | None |

## 6. Findings

Each finding says where it belongs: **in the proposal** (the builder fixes it in the mock), **existing product** (report only), or **the owner's decision**. None of the new findings is the owner's, and none fails a row. F44 to F76 keep their numbers; their status is in section 7.

### F77. A closed row with an edit ends "for now", and readers cannot tell which value they are shown (P2, Observed). In the proposal. Caused by the wording changed after F76

![A closed row with an edit](annotated/f77-closed-unsaved-1440.png)

State `closed-unsaved`, at 1440 and at 375 by 812. The Audit log row reads "Unsaved changes, records kept 365 days for now". Five of five readers who got the four questions list it: "I can't tell whether 365 days is the old value still in force or the new unsaved one" (K14), "ambiguous" (K72), "or what for now means" (K78). With the edit in the Knowledge row the status reads "Unsaved changes, still connected for now", and two of two list it: "It does not say what is connected, or when or why the connection would stop" (K79). The three readers asked which value is in force all answer 365 days, from "for now" (K13, K15, K62). All ten open the right row first and expect to save there, so nothing is blocked. The last build said "records still kept 365 days"; the last recheck's four asked readers read it right and its one unasked reader did not list it. The builder's own reader of that wording did ask whether 365 was the old or the new value, so those words are better and not perfect. The Knowledge row also lost the repository's name, which the last recheck asked to keep.

![The same with the edit in the Knowledge row](annotated/f77-closed-unsaved-kb-1440.png)

**Smallest change:** no "for now". Say whose value it is: "Unsaved changes, saved value 365 days", or go back to "Unsaved changes, records still kept 365 days". For the Knowledge row: "Unsaved changes, still connected to git.acme.com/acme/knowledge". The builder picks the words and reads them before keeping them.

**Acceptance:** of three fresh readers of `closed-unsaved` who get the four questions only, at most one lists the status; a fourth, asked which value is in force, answers 365 days. Of two readers of the same page with the edit in the Knowledge row (`s=ok&u=kb`), neither asks what will disconnect.

### F78. The open row with an edit no longer shows the value that still holds (P3, Observed). In the proposal. Caused by F76's fix

![Audit log open with an edit](annotated/f78-audit-unsaved-1440.png)

State `audit-unsaved`, every width. The field shows 90, the bar says: Not saved: "Keep events for". The 365 is on no part of the screen: the open head has no status now. Asked which value is in force, three of three answer that the page does not show it, and guess "kept forever" from the section's own sentence, which is wrong (K11, K75, K76). Asked for the value before the edit: "The page does not show the old value" (K77). The last recheck verified this state under F50, when the head still showed "365". No reader lists it unasked (K10, K69), and the admin who typed 90 over 365 a moment ago knows. It matters for the admin who comes back to a row they left with an edit: the closed row says 365, and opening it hides that.

**Smallest change:** where the saved value is one short value, the note says it: Not saved: "Keep events for", still 365. For a token nothing can be shown, and the note stays as it is. Or leave it: no form in this product shows the old value beside an edit.

**Acceptance:** a fresh reader of `audit-unsaved`, asked which value is in force, answers 365 days. `check-rows.mjs`: Save's top is still the same in the five Audit log states.

### F79. The closed row in the secret dialog is two lines now, with "row" alone, and "First setup" reads as a question (P3, Measured and Observed). In the proposal. Caused by F75's fix

![The secret, after Register](annotated/f79-apps-reveal-1440.png)

State `reveal` and `reveal-values`, at 1440 and 700. The line reads "First setup needs these too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row". It was one line; it is two, and the second line is the word "row" (`check-apps.mjs`: 2 lines, last line "row", at 1440 and 700). F75 asked for one line. Its question moved and did not go: "I would skip unless this is a first-time setup. It is not clear to me whether it is, so I can't tell if I need it" (K29; K30 the same). This dialog opens right after Register, so it is always the first setup. The two readers who saw the row open copy the values "if this is a first setup" and list nothing (K44, K85). One of them calls the end of the line "clipped and a bit cryptic" (K44).

**Smallest change:** shorter, and without the condition: "Needed too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row". One line at 1440 and 700.

**Acceptance:** `check-apps.mjs` reports one line for it at 1440 and 700. Two fresh readers of `apps-reveal` do not ask whether the values are needed.

### F80. The Save bar casts a shadow where nothing is under it (P3, Measured and Observed). In the proposal. Caused by the shadow added after the last recheck

![Audit log after a save](annotated/f80-audit-saved-1440.png)

The shadow was added so that text under the stuck bar would not read as cut. Measured (`check-new.mjs`): the bar has it in every state with an edit, saving, saved or failed, also in Audit log, where the bar sits at the end of a short row and nothing is under it, at 1440, 700 and 375. Without an edit the same bar has none. "There is a faint line or shadow above it, as if something is cut off. I'm unsure if that is intended" (K71). In the Knowledge row, where text is under the bar, it does not do what it was added for: eight readers still write that the text is "cut off by the bottom bar" or "hidden behind the Save bar". It is also a second kind of separation on one region: the bar already has a divider.

**Smallest change:** draw the shadow only while content is under the bar, or drop it and keep the divider.

**Acceptance:** `check-new.mjs` reports no shadow for the five Audit log states at three widths. A reader of `audit-saved` at 375 by 812 does not mention a shadow or a cut.

### F81. "Extend 1 year": from today, or from the old date (P3, Observed). In the proposal's hint; the button's name is the owner's

![App registrations open](annotated/f81-apps-open-1440.png)

States `open`, `menu`, `long`, `registered`, at 1440 and 375. "It is not clear whether Extend 1 year counts from today or from the old expiry date" (K24; K26, K53, K54 and K68 the same). Five of the nine readers of an open list with registrations. All of them press it anyway, and the line after the click answers it ("Extended to Dec 6, 2027"). The button's name is decided. The hint beside it is not.

**Smallest change:** six words in the hint: "Extending adds a year from today and keeps the same secret." Check it stays two lines at 1440 and 700. Or leave it.

**Acceptance:** of three fresh readers of `apps-open`, at most one asks from when the year counts.

### Hints, no finding

One or two readers each, read right by everyone who raised it, or outside the proposal.

- **Where to restart.** "It is not clear where or how to restart the deployment. There is no restart button in view" (K5; K6 and K86 the same). The product has no restart button; the admin restarts their own server. F71's own question, whether it happens by itself, is gone.
- **The pale Save in the sign-on row.** "I can't tell if that means nothing has changed or something is missing" (K41, K84). Two other readers of that row, and four readers of other rows, give the right reason.
- **"Fails for 14 people".** One of three readers of the short name asks whether they are "fully blocked or only losing some features" (K16), and the reader of the long name asks what fails (K35). F46, as before. "Secret expired: sign-in to Acme Copilot fails for 14 people" would answer it and is longer.
- **"Could not load".** "Or whether the error is serious" (K34).
- **The line under the redirect field.** Both readers of the filled dialog call it "confusing" or "a bit unclear" and read it right (K28, K57). Both readers of the empty dialog leave the field empty for the right reason (K27, K58). F52, what is left.
- **A save in progress.** "I did not see what triggered the save, and I cannot tell whether it is stuck" (K38, a still picture of `kb-saving`). Neither reader of `audit-saving` says so.
- **A failed extend.** "Sign-ins still fail suggests the secret has already expired, but the page does not say so" (K47). The failed line replaces the expired line.
- **"Extend 1 year" on an expired secret.** Three readers find it surprising (K49, K53, K54). Decided; see section 13.
- **A closed row's arrow.** Nineteen of 25 readers of a closed page expect "a detail page" or "a panel"; the others say the settings "open". F59, as before.
- At 375 by 812 the open App registrations row is 1.14 screens and the third registration starts below the window. A phone flow was not promised.

### F60. Inside the five existing sections (existing product, report only)

Unchanged, and no row fails on these. New in this round, because the Save bar now names the unsaved field:

- **Does the test use what I typed?** "I am not sure whether Test connection uses the unsaved token I just typed or the last saved one" (K1; all eight readers of `kb-unsaved`, and K36). In the sign-on row, with no edit drawn: "It is unclear whether the test runs against the saved values or what is currently typed in the fields" (K41; K55 and K84 ask whether to test or save first). The help lines under both test buttons are the product's. One word there would answer it ("Checks the address and token as typed").

As before: 212 words of help in Knowledge, skills & tools, 119 in Single sign-on; field hints at low contrast; the long dash in "Unverified, sign in once to confirm" inside the sign-on section; "fills in the versions" (all 18 readers of the Knowledge row); "tools" in the title against "Plugins folder" (13); no unit beside "Keep events for" (9 of the 12 readers of the Audit log row) and whether shortening the period deletes old records at once (6); a redirect address on 127.0.0.1 in the sign-on row; "External agent access" named in the Marketplace row and not on this page; the filled "Mark as registered" on a fresh deployment.

## 7. Status per finding, F44 to F76

The builder's claims were each checked here. "Fixed and verified" means this recheck ran the acceptance check and it passed.

| ID | Priority | Status | The check, and its result |
| --- | --- | --- | --- |
| F44 | P1 | **Fixed and verified**, holds | Click the six heads in order without closing: one row open after each click at 1440, 700 and 375 by 812 (`check-rows.mjs`, `stackOpen` 1,1,1,1,1,1; back up the page the same). The clicked head is in view each time, also from the end of the longest row. A head opened by Enter closes the other row and keeps focus and its ring |
| F45 | P1 by the bar's rule | **Fixed and verified**, on the same judgment as before | "On". Asked what each status says: "the feature is enabled" (K20). No reader says they cannot read the word; every reader of a closed page says the row does not tell what the marketplace offers, which is the title |
| F46 | P1 by the bar's rule, a hint now | **Fixed in part**, as before | Two of three readers of the short name do not ask what fails (K17, K61); one does (K16), and so does the reader of the long name (K35) |
| F47 | P2 | **Fixed and verified**, holds | No reader says the status is cut off, none opens that row first on the healthy page |
| F48 | P3 | **Fixed in part**; what is left is the owner's shape | No reader calls an optional row required. Three of three readers of a fresh deployment cannot tell whether setup is finished (K21, K22, K63) |
| F49 | P2 | **Fixed and verified**, holds | Save off and outlined without an edit, filled with one (measured). Saving, saved, saved with a restart and failed open by address at three widths and are told apart by readers (row 6) |
| F50 | P3 | **Was fixed and verified; no longer holds.** See F78 | Its check was: with the row open, readers say 365 is still kept and 90 is the edit. Readers say 90 is the edit. Asked, four of four cannot say what is still kept. Caused by F76's fix |
| F51 | P2 | **Fixed and verified**, holds | `#marketplace` and `#app-registrations` open their row and no other at three widths, also when another row is asked for by `o=`. The head is in view |
| F52 | P3 | **Fixed in part**; what is left is a hint | "Redirect URL (optional)" and one line under it. Its check: a reader of `register-form` and one of `other` do not list the field. Both readers of `register-form` skip it for the right reason (K27, K58). Both readers of `other` list the line's second sentence and read it right (K28, K57) |
| F53 | P3 | **Fixed and verified**, holds | The reader of `menu` does not list "Show client ID and URLs" (K26) |
| F54 | P3 | **Fixed and verified**, holds | The reader of `extend-failed` presses "Extend 1 year" again (K47) |
| F55 | P3 | **Fixed and verified**, holds | "Could not load" is red on the closed row; the reader opens that row first (K34) |
| F56 | P3 | **Fixed and verified**, holds | At 375 the six heads are 62px and every status starts on x 33 in seven closed states; 96px with a very long app name |
| F57 | P3 | **Fixed and verified**, holds | The failure banner's last line in `register-failed` at 375 is "Try again." after a break that keeps both words (`check-apps.mjs`) |
| F58 | P3 | **Holds, in another form** | The open head has no status now, so nothing counts people twice. The word "people" shows once in the open row |
| F59 | P3 | **Not fixed, left on purpose.** My weighing: leave it | Its check still fails: 19 of 25 readers of a closed page expect a detail page or a panel. The arrow is the shared row's, it turns when the row opens, the row opens where the reader clicked, nothing is lost and no way back is needed. It fails no row. If it is ever changed, change it in the shared row for both pages |
| F60 | Report only | Existing product, unchanged | Listed above, with one new item |
| F61 | P2 | **Fixed for the open row. For the closed row the words changed again and read worse.** See F77 | Asked which value is in force, three of three answer 365 days (K13, K15, K62). Unasked, five of five list "for now" |
| F62 | P2 | **Fixed and verified**, holds | `kb-saved`: "Saved" is inside the window without scrolling at y 862 of 900 (1440 and 700), y 774 of 812 and y 629 of 667 at 375 (`check-focus.mjs`) |
| F63 | P2 | **Fixed and verified**, holds | `kb-saved-restart` opens at three widths with the sentence inside the window |
| F64 | P3 | **Fixed and verified** | Its check: a reader of `kb-unsaved` names the changed field. Five of five do, and the asked one (K4) |
| F65 | P3 | **Fixed and verified**, holds | The top of Save is y 413 in the five Audit log states at 1440 and 700, y 503 at 375; the bar is 61px tall in all of them (`check-new.mjs`, `check-rows.mjs`) |
| F66 | P3 | **Fixed and verified**, holds | `check-apps.mjs`: the line's last line in `extend-failed` at 375 is "still fail" |
| F67 | P3 | **Fixed and verified** in substance, holds | "Default, records kept forever": "understandable", "works without setup". Two of three still wonder whether to change it |
| F68 | P3 | **Fixed and verified**, holds | No stop is under the bar in `kb-unsaved`, `kb-saved`, `kb-saved-restart` and `kb-save-failed` at 1440 by 900, 700 by 900, 375 by 812 and 375 by 667 (`check-focus.mjs`) |
| F69 | P3 | **Fixed and verified**, holds | Two of two readers of `closed-unverified` open the row, expect to sign in with Microsoft, and do not list the status (K23, K64) |
| F70 | P3 | **Fixed and verified**, holds | No reader of the open list asks whose people they are (nine readers) |
| F71 | P2 | **Fixed and verified** | "Saved. Restart this deployment to apply it." Its check: of three readers of `kb-saved-restart`, at most one asks whether the restart happens by itself. None of five does; all say they would restart. Three look for a restart button (hint). The note is one line at every size, 375 by 667 included (`check-focus.mjs`) |
| F72 | P2 | **Fixed and verified** | Its check: two readers of `audit-saving` do not write that the head and the button disagree. Neither does (K8, K9); both wait |
| F73 | P3 | **Not fixed, left on purpose.** My weighing: leave it | "On" closed, "Registered" inside. The first half of its check passes: asked whether the marketplace is on and how to turn it off, the reader says yes and "I would press the Mark as not registered button", and adds "on here means marked as registered" (K32). The two words no longer meet on one screen, since an open head has no status, and the reader of the open row lists nothing of it (K31). The builder's readers of "Registered" on the closed row all asked what is registered and where. Matching the words means changing the section's own, which is the existing product |
| F74 | P3 | **Fixed and verified** | "the 14 people who use it cannot sign in". Its check: of three readers of `apps-open`, none says the line reads as cut off, none asks whose people they are. None of the six readers who see the line does. One line at 1440 and 700, two at 375 with "use it cannot sign in" together |
| F75 | P3 | **Not fixed: the words changed and the check fails.** The fix caused F79 | Its check: two readers of `apps-reveal` do not ask whether the values are needed. Both ask whether this is a "first setup" (K29, K30). The line is two lines now |
| F76 | P1 by the bar's rule | **Fixed and verified** | Its check: of three fresh readers of `kb-unsaved` at 1440, none lists more than one of the proposal's items, none asks what the arrow does, and at least two name the changed field. Five readers: none lists any of the proposal's items, none mentions the arrow, all five name the token (K1, K2, K3, K81, K82). The second half, a reader of `audit-unsaved` asked for the value in force still answers 365 days, fails: F78 |

The earlier findings' checks on the carried-over parts (the list rows, the menu, the secret dialogs, the values dialog, the confirms) were run again by `check-apps.mjs` and hold: one thing to copy and first focus on "Copy client secret" in the secret dialogs; long names end before the button (892 against 904 at 1440) and take two lines at 375 with the whole name in the title; the menu opens 5px under its button with equal right edges, three icons on one line; registrations at 102, 159 and 216 below the row's top at 1440 and 700; no "·" and no long dash in any head, in the section or in a dialog; Tab stays inside every dialog; Escape closes both confirms; a refused copy keeps its message and selects the secret; an allowed copy says "Copied".

## 8. The look: colour, spacing, type, separation

![The closed page at 1440, blurred](annotated/squint-closed-1440.png)

On the closed page the eye lands on the page title and then on the one red status: the task map's first focus. With nothing wrong, nothing leads ([all well](annotated/squint-closed-ok-1440.png)).

![App registrations open at 1440, blurred](annotated/squint-apps-open-1440.png)

With the row open the eye goes to the red line under the first registration and the two outlined buttons. No blue. That is the task.

![The Knowledge row with an edit, blurred](annotated/squint-kb-unsaved-1440.png)

In a form row with an edit the blue Save is the only colour, at the bottom of the window, with the field's name beside it. In Audit log the same ([picture](annotated/squint-audit-unsaved-1440.png)). After a save the row has no colour but the green word ([after a save](annotated/squint-audit-saved-1440.png)).

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `today` | 44.0% | 54.8% | 0.0% | none on the first screen |
| `closed` | 13.1% | 86.2% | 0.0% | red 0.02 (one status) |
| `closed-ok` | 13.3% | 86.1% | 0.0% | none |
| `apps-open` | 27.8% | 71.0% | 0.0% | red 0.03, the amber dot |
| `audit-unsaved` | 24.0% | 75.0% | 0.1% | blue 0.13 (Save), the dot |
| `audit-saved` | 24.2% | 74.9% | 0.0% | the green word only |
| `kb-unsaved` | 34.4% | 64.2% | 0.1% | blue 0.14 (Save), the dot |
| `kb-saved-restart` | 34.5% | 64.3% | 0.0% | none: the restart sentence is in ink |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Red `#b3261e` (6.5 to 1) | A secret expired, an action, a load or a save failed, a destructive menu item and confirm button | One meaning: broken, or a loss |
| Amber dot | A secret expires soon, sign-on is not verified, an edit is not saved (on the closed row and now in the Save bar) | One meaning: waits for the admin. Always beside words in ink |
| Green `#337b58` (5.1 to 1) | "Extended to ...", "Saved" | One meaning: it worked and nothing is left |
| Ink, medium | "Saved. Restart this deployment to apply it." | Right: saved, and something is left, so not green |
| Blue | Save in a row with an edit; Register; Done in the secret dialog | The one main action, and only when there is something to do |
| Grey `#73706a` (4.9 to 1) | Calm statuses, hints, field labels | Passes contrast at 11.5px |
| Faint grey `#a3a099` (2.6 to 1) | The row arrows, the "⋯" glyph; the existing sections' field hints | Icons only inside the proposal. The hints are F60 |

What to change: nothing in colour.

**Spacing by relationship** (read from the boxes at 1440):

| Relationship | Expected | In use here | On today's page |
| --- | --- | --- | --- |
| Inside one item (title and status in a head; a name and its line) | 4 to 8 | Head: 12 above and below the text. Name to its line: the lines touch | Label to field about 4 |
| Between related controls (Extend and the menu button; the note and Save) | 8 to 12 | 12; 12 | |
| Padding of an open row | 12 to 16 | 16; the Save bar 12 above and below, in every state | 24 in each section |
| Between rows | the sibling's 12 | 12 | 40 between sections |
| Hint to list; list to Register app; last field to the Save bar | 8 to 16 | 16; 16; 16 | Not measured |
| Page title to the first row | the product's own | 16 | 16 to the outer card |

One gap between rows, one padding, one box for Save in every state. What to change: nothing.

**Type.** 15 semibold for the page title. 13 semibold for the six row titles, 13 medium for registration names. 12.5 for the hint, buttons and the existing sections' labels. 11.5 for statuses, the line under each name, the Save bar's note and the existing hints. 14 only for the "⋯" glyph, 13.5 only in the product's failure banner. The smallest text a person must read is a status at 11.5 in `#73706a`, which passes. What to change: nothing.

**Separation.** Closed: six outlined rows on the pale canvas, no shadow, no outer card (today 8 boxes and 2 shadows). Open App registrations: the row's outline, the list's own outline inside it, dividers between registrations. A form row adds one divider above its Save bar. With an edit the bar adds a shadow as well: a second kind on one region, and drawn also where nothing is under it. What to change: F80.

**Proportion.** The closed page uses 405 of 900px at 1440 and 517 of 812px at 375. The rest is empty canvas under the last row, which is fine. With App registrations open everything is in view at 1440 and 700.

## 9. Craft

- **Lines:** fine. Page title on x 360 with the rows' outer edge; row titles on x 377; statuses end on x 1041; arrows on x 1049. In the open row: both Extend buttons on x 904, three menu buttons on x 1022, Save's right edge on x 1063.
- **Matching sizes:** fine. Six heads 44px at 1440 and 700 and 62px at 375, in every closed state but the long name. An open head is 44px at every width. Extend 106 by 28; menu buttons 28 by 28; Save 62 by 36 ("Saving…" 86 by 36, right edge kept).
- **Icons in one place:** fine. One arrow per row, one menu button per registration, three menu icons on one line.
- **Menus:** fine. Every item has an icon; the destructive one says what it removes.
- **Popovers attach:** fine at 1440, 700 and 375.
- **Nothing left behind:** both confirms close on Escape. A closed row keeps nothing open; a row closed with an edit says so in its head.
- **Hover and focus:** fine. A tint on hover, one 2px ring on keyboard focus, and nothing focused under the Save bar.
- **Reachable without scrolling:** every row head, always. Save with an edit, always. The answer to a save, always.
- **Things that move:** nothing. Save keeps its place through its five states.
- **Words at the edges:** "row" alone on the second line of the closed row in the secret dialog at 1440 and 700 (F79). The restart note is one line at every size. "still fail", "Try again." and "use it cannot sign in" stay together.
- **Separation:** the Save bar's shadow where nothing is under it (F80).

**Measured, no finding:**

- No cut text, no sideways scroll, no page overflow, no console error and no control without a name in 185 captures.
- The closed page fits one screen in eight states at 1440 by 900, 700 by 900 and 375 by 812, and with an edit drawn in one row or in two.
- Tab reaches the six heads in page order and nothing else on the closed page. Enter opens, Space closes, focus stays on the head. With App registrations open, Tab goes on into the row: Extend, menu, Extend, menu, menu, Register app.
- Typing 90 into Audit log, closing the row and opening it again keeps 90. A reload brings 365 back, as on today's page.
- Two rows drawn with edits each say "Unsaved changes" in their own head.
- With the Knowledge row scrolled to its end, the stuck Save sits at the row's end and covers no field and no head.
- The Save bar's note fits one line beside the button at 375 in every state: Not saved: "Access token"; "Saved. Restart this deployment to apply it."; "Could not save. Your change is still here."
- In the Register dialog both fields keep their labels when filled; focus starts on Name; Register is off until a name is typed.

## 10. What our principles lack

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| A wording that passed its read is not changed again without a new read. The last words tried are read before a recheck is asked for | The team's UI heuristics, how to work | F77 |
| A status that names a value says whose value it is (saved, or not yet). "For now" and "still" say that something will change, not which value this is | The team's UI heuristics, words and states | F77 |
| When a status leaves a place, check what else it carried there | The team's UI heuristics, the blast radius of a fix | F78 |
| A reworded line is measured again for its breaks at every width | The team's UI heuristics, text at the edges; the rule exists, the check was not run | F79 |
| Elevation only where something is under the thing | The team's UI heuristics, restraint | F80 |
| The bar's cold-read rule does not say whether "more than one item" is counted per reader or across readers, nor what a single item that every reader of one state lists means for the row | The audit skill's bar | The row 5 judgment here and in the two rechecks before |

## 11. What to try with real people

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "People say Copilot stopped signing them in this morning. Fix it." (from the app's home) | Do they find Deployment and the red row? Do they expect a new page? |
| "Change the access token for the knowledge repository." | Do they test before they save, and do they trust the test with an unsaved token? |
| "Rename the skills folder." | After Save, where do they go to restart? |
| "Keep the audit log for 90 days, close the row, come back after lunch and finish." | What do they think the Audit log row says now: 365 or 90? After opening it, do they still know? |
| "This is a new deployment. Is anything left to do?" | Which row do they open first, and can they say when they are done? |
| "Register a helpdesk agent that is not Copilot." | Do they fill the redirect field? Do they copy the five values or only the secret? |
| "The Copilot secret expires next week. Deal with it." | Do they ask from when the year counts? |
| An admin of this product, not a newcomer: "What is each row for?" | Do the three titles cold readers stumble on need anything for someone who knows the product? |

The audit cannot answer these. It names them.

## 12. Ranked work

**Pass 1, structure:** nothing. The cut list is empty.

**Pass 2, truth:** F77 (which value a closed row with an edit shows), F78 (the value that still holds, in the open row).

**Pass 3, words:** F79, F81.

**Pass 4, craft:** F80, and the one word alone under F79.

**Outside the mock, report only:** F60, with the test buttons' help lines first.

**If the builder changes anything before the pictures go to the owner.** The verdict does not ask for it. In order of worth:

1. **F77.** In `shortDeploymentPage.tsx`, the two statuses of a closed row with an edit: no "for now". "Unsaved changes, records still kept 365 days" (or "saved value 365 days") and "Unsaved changes, still connected to git.acme.com/acme/knowledge". Then four reads of `closed-unsaved` (three with the four questions, one asked which value is in force) and two of `s=ok&u=kb`.
2. **F79.** "Needed too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row", one line at 1440 and 700. Two reads of `apps-reveal`.
3. **F80.** The shadow only while content is under the bar. `check-new.mjs` says so per state.
4. **F78, F81.** Words, each read once.

By the skill a round of wording like this is a quick check, not a new full recheck. None of it needs the owner.

## 13. Decisions for the owner

No decision is needed for the verdict.

**Decided, and not counted against any row:** the shorter page (every section starts as a closed row with a title and one status); no line at the top; the leaner App registrations (one line under each name, "Register app" as one button that opens a dialog); the place (the Deployment page, after "What agents are told", admins only); the five setup values with one copy button each, in the order and with the labels of Microsoft's form; the name "App registrations"; expiry of one year with "Extend 1 year".

**For the record, with the evidence, once, no action asked:**

- **Titles standing alone.** On the closed page all 25 cold readers write that they cannot tell what "Marketplace" offers or what "What agents are told" holds, and 20 of 25 write something like it about "App registrations". The first two are the product's titles; the third is the decided name. An admin of this product knows these words, and the first line inside each row explains it. Recommendation: leave it.
- **"Is anything left to do?"** Three of three readers of a fresh deployment, and one of four of a healthy page, write that nothing says whether setup is finished (F48). Answering it needs a line above the rows, which the chosen shape does not have. Recommendation: leave it.
- **"Extend 1 year" on a secret that already expired.** Three readers find it surprising, or ask whether a new secret would be safer (K49, K53, K54). Every reader of the open row still presses it.
- **Microsoft's labels.** "Token endpoint, also the Refresh endpoint" and "Scope" are asked about by the readers of both value dialogs (K44, K48, K85). All three paste them as they are.

**Still open and the owner's, not a finding:** which existing clients the list shows. No reader raised it.

## 14. Limits

- This is an expert inspection of a mock. It is not a user test.
- **The mock, as given.** It renders the real Deployment page on canned data (every `/api/` call is stubbed), mounts the new section through the page's own slot, then rearranges the rendered page in the browser into rows. A product version would build the rows into the page. The rows open and close for real, by click and by keyboard, one open at a time. While a row is open its head shows the title and the arrow only; the status shows again when it closes. The fields inside the existing sections are the real form and respond to typing. Everything else is static. The per-section "Save" does nothing when clicked; its saving, saved, restart and failed states are drawn by address. Typing in a field does not change that row's status or its Save; the unsaved state is drawn only by `u=`. The App registrations buttons do nothing; its states are reached by `s=`. The buttons inside the existing sections call stubs and were not judged. There is no app frame around the page, so how an admin reaches Deployment was not judged. The same form is also the first-run setup screen of a new deployment, where it would stay open and in order; that screen is not drawn. Dates are relative to today.
- **A note for whoever opens the running mock instead of the pictures:** type into a field and Save stays off, and the bar names no field. That is the mock, not the design; the pictures show the design.
- **Not reached, and so not passed:** that typing turns Save on and puts the field's name in the bar; what the bar says with two edited fields in one row; that pressing Save leads to the drawn states; the product's two other notices after a save; leaving the page with an unsaved edit; saving one row while another has an edit; the page's own load failure and loading state inside the row frame; that the App registrations clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…" and "Remove registration…"; the page after a removal; where focus goes when the menu or a dialog closes after a real click; Escape and arrow keys in the menu; Escape in the Register dialog, the secret dialogs and "Show client ID and URLs" (the mock gives them no close handler).
- **Judgments.** Row 5's verdict is a judgment on a count, set out in section 1 with the stricter readings. Which reader items count as the proposal's, the owner's, an existing title's, an existing section's or the admin's own is a judgment, printed per reader; the largest are that "does the test use what I typed" belongs to the existing test buttons, and that one item listed by every unasked reader of one state does not fail the row. Row 6 is passed on what the drawn states show and say. Rows 3 and 8 are passed on what the drawn states show and measure, and on the sibling's code as the earlier audits read it. Priorities are judgments. The smallest changes are proposals; none was built or read.
- **Measured or looked at:** one screen for the closed page, one row open at a time, the position of Save and of its note, the bar's shadow, focus under the bar, the lines' breaks, the 185 captures' checks, the keyboard trail, the menu's place. Every state's picture at 1440 was opened, on a contact sheet or at full size. The pictures at 700 and at 375 by 900 were opened on contact sheets, small, and a handful at full size; for those widths the measurements carry more than the looking.
- **Cold reads.** Readers K1 to K86 were run by this reviewer with fresh models, as described in section 1. They are a proxy for first-time readers. They saw the page with no app frame and a still picture: they did not open the row or type the edit themselves. The builder's 27 reads are printed and not counted. In Appendix A the readers' long dashes are printed as hyphens, because this repository does not take them; nothing else was changed.
- **The sibling page** was compared from its code, not from a capture: this dev server serves only the mock page.
- The fact behind "Extending keeps the same secret" was not read again; earlier rechecks read it in the sign-in library's code.
- Contrast figures are the earlier rechecks', from the page's styles; the capture's own contrast list was read and holds nothing new inside the proposal. This is not a full accessibility audit: no screen reader was used, and the mock's row heads are buttons added in the browser, not the product's own row.
- Chromium only. No Firefox, no Safari, no real phone, no zoom, no dark theme.
- The capture script is the skill's, run from the scratch copy with the local changes the earlier reviewers recorded. No further change was needed. Pictures are at device scale 1. "Before" pictures in the pairs are the last recheck's own captures of build `a6764969`.
- To keep the folder small, captures that add nothing were removed after the checks (listed at the end of `capture-summary.txt`); their measures are kept.
- The knowledge base was read only: the audit skill and its reference files. Nothing was written there, nobody was messaged, nothing was published, pushed or committed.
- The reviewer changed no code, did not build the screen, did not edit `STATUS.md` or any earlier audit folder, and wrote only inside this folder.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.

## Appendix A. Every cold-read answer, word for word

Long dashes in the answers are printed as hyphens. Nothing else is changed. The four questions: 1. What is this page for? 2. What would you do first? 3. What do you expect to happen after that? 4. What on this page do you not understand, or would you skip?

### This recheck's readers, K1 to K86 (the current build, `f9e6fe66`)

#### K1. `kb-unsaved` (1440)

1. **What is this page for?**
   It is a deployment settings page. It connects one git repository that stores the knowledge, skills and tools, using a repository address and an access token.

2. **What would you do first?**
   I would click "Test connection". The address and token are already filled in, and the token is marked as not saved yet, so I would check they work before saving.

3. **What do you expect to happen after that?**
   The page should check the address and token against the git host and look for the three folders. It should then show a success or error message and fill in "the versions". If it passes, I would click "Save", and the "Not saved: Access token" notice should go away.

4. **What do you not understand, or would skip?**
   - "Fills in the versions" is unclear. No version fields are visible, so I do not know what gets filled in or where.
   - The intro says "tools", but the third folder is called "Plugins". I assume these are the same thing, but the page does not say so.
   - I am not sure whether "Test connection" uses the unsaved token I just typed or the last saved one.
   - "Open change requests will stop working" assumes I know what change requests are here.
   - I would skip the three folder fields (Knowledge, Skills, Plugins). The defaults look fine, and the page says to change them only for a repository laid out by someone else.
   - I would leave the repository address alone, given the warning about changing it.
   - The text under the Plugins folder is cut off by the bottom bar, so I cannot read all of it.

#### K2. `kb-unsaved` (1440)

1. **What is this page for?** It is a deployment settings page for connecting one git repository that stores the knowledge, skills and tools. You give it the repository address and an access token, and name the three folders it uses.

2. **What would I do first?** The address and token are already filled in, so I would click "Test connection" before saving.

3. **What do I expect to happen after that?** It should check the address and token against the git host and look for the three folders. It says it "fills in the versions", so I expect some fields to fill themselves in. Then I would click Save, and the "Not saved: 'Access token'" note should go away.

4. **What do I not understand, or would skip?**
   - I would leave the three folder names (KnowledgeBase, Skills, Plugins) alone, since the page says to change them only for a repository laid out by someone else.
   - The intro says "knowledge, skills and tools", but the third folder is called "Plugins". I am not sure if tools and plugins are the same thing.
   - "Fills in the versions" is unclear. No version fields are visible, so they may be further down the page.
   - I do not know whether I must save before testing, or whether the test uses the unsaved token.
   - "Open change requests will stop working" is unclear to me. I assume it means pull requests in the old repository.
   - The page is cut off at the bottom, so I cannot see what comes after the Plugins folder.

#### K3. `kb-unsaved` (1440)

1. **What is this page for?** It is a deployment settings page for connecting one git repository that stores the knowledge, skills and tools. You give it the repository address and an access token, and it names the three folders it uses.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in, and the token is not saved yet.

3. **What do I expect to happen after that?** It should check the address and token against the git host and tell me whether they work. It should also look for the three folders and fill in "the versions". If it passes, I would click Save, and the "Not saved: Access token" notice should go away.

4. **What do I not understand, or would skip?**
   - I would skip the three folder fields (KnowledgeBase, Skills, Plugins). The page says to change them only for a repository laid out by someone else.
   - "Fills in the versions" is unclear. No version fields are visible, so I don't know what versions it means or where they appear.
   - The intro says "knowledge, skills and tools", but the third folder is called "Plugins". I can't tell if tools and plugins are the same thing.
   - It is unclear whether I must test before saving, or whether Save works on its own.
   - "Open change requests will stop working" is a warning I only partly understand. I assume it means pull requests in the old repository.
   - The page is cut off at the bottom, so there may be more fields I cannot see.

#### K4. `kb-unsaved` (1440). Fifth question: Which field has a change that is not saved yet, and which values are in use right now? Say what on the page tells you.

1. **What is this page for?** It is a Deployment settings page that connects one git repository where the knowledge, skills and tools (plugins) are stored. You give it the repository address, an access token, and three folder names.

2. **What would I do first?** I would click "Test connection", because the access token has been changed and not yet verified. The intro text also says to connect a repository and test it.

3. **What do I expect after that?** The page should check the address and token against the git host, look for the three folders, and fill in "the versions". If the check passes, I would then click Save, and the yellow "Not saved" note should go away.

4. **What do I not understand, or would skip?**
   - "Fills in the versions" is unclear: no version field is visible, so it is probably below the cut-off part of the page.
   - I can't tell whether "Test connection" tests the new typed token or the saved one.
   - The section is called "tools" but the folder is called "Plugins", so I assume they mean the same thing.
   - I would leave the repository address alone, because the bold warning says to change it only if the same repository was moved or renamed.
   - I would leave the three folder names alone, because the page says to change them only for a repository laid out by someone else.

5. **Which field is unsaved, and which values are in use now?**
   - The Access token has an unsaved change. The bar at the bottom says so: a yellow dot with `Not saved: "Access token"`, next to the Save button.
   - The values in use right now are the saved ones: address `https://git.acme.com/acme/knowledge.git`, and folders `KnowledgeBase`, `Skills` and `Plugins`. I infer this because the bar names only the access token as unsaved.
   - The token in use is still the previously saved one, which the page does not show (it is masked as dots and "never shown again").
   - Nothing on the page labels the "in use" values directly; that is my reading of the "Not saved" bar.

#### K5. `kb-saved-restart` (1440)

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools.

2. **What would I do first?** The address and token are already filled in and saved, so I would click "Test connection" before touching anything else.

3. **What do I expect to happen after that?** It should check the address and token against the git host, look for the three folders, and fill in "the versions". I expect a success or error message to appear near the button. The footer also says "Saved. Restart this deployment to apply it," so I would then restart the deployment.

4. **What do I not understand, or would skip?**
   - "Fills in the versions" is unclear. No version fields are visible, so I don't know what versions it means or where they show up.
   - The intro says "tools" but the third folder is called "Plugins". I assume they are the same thing, but the page does not say so.
   - "Open change requests will stop working" is unexplained. I don't know what change requests are here.
   - It is not clear where or how to restart the deployment. There is no restart button in view.
   - The Save button looks greyed out, and the page is cut off at the bottom, so I can't tell if there are more fields below.
   - I would skip the three folder name fields. The help text says to change them only for a repository laid out by someone else.
   - I would leave the repository address alone, given the warning that changing it does not carry anything over.

#### K6. `kb-saved-restart` (1440)

1. **What is this page for?** It is a deployment settings page that connects one git repository where the deployment's knowledge, skills and tools are stored. You give it the repository address, an access token, and the names of three folders.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in and saved, so that is the obvious check before touching anything else.

3. **What do I expect to happen after that?** It should check the address and token against the git host and tell me whether they work. It should also look for the three folders and fill in "the versions". The bar at the bottom already says "Saved. Restart this deployment to apply it.", so I would then restart the deployment.

4. **What do I not understand, or would skip?**
   - **"Fills in the versions":** I do not see any version fields on screen, so I don't know what this refers to. They may be below the fold.
   - **"Tools" versus "Plugins":** the heading says "knowledge, skills & tools", but the third folder is called "Plugins folder". I assume they are the same thing, but the page does not say so.
   - **Restart:** the page tells me to restart the deployment but shows no restart button or hint about where to do it.
   - **Save button:** it looks greyed out, presumably because nothing has changed since the last save.
   - **Cut-off text:** the help text under "Plugins folder" is hidden behind the bottom bar, and I cannot tell whether there are more settings below.
   - **What I would skip:** the repository address, which the page warns to change only if the same repository was moved or renamed, and the three folder names, which only need changing for a repository laid out by someone else.

#### K7. `kb-saved-restart` (1440). Fifth question: Did the person just change something here, and did it take effect? Say what on the page tells you.

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that holds its knowledge, skills and tools.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in, so that is the safe next step.

3. **What do I expect after that?** It should check the address and token against the git host. It should then look for the three folders and fill in "the versions". I expect a pass or fail message to appear in that grey box.

4. **What do I not understand, or would skip?**
   - I would leave the repository address alone. The page warns that pointing it at a different repository carries nothing over and breaks open change requests.
   - I would leave the three folder names alone. The page says to change them only for a repository laid out by someone else.
   - I would skip the access token, since it says "Saved".
   - "Fills in the versions" is unclear. No version fields are visible on the page, so I do not know what gets filled in or where.
   - The text under the Plugins folder is cut off by the bottom bar, so I can't read all of it.

5. **Did the person just change something, and did it take effect?** Yes, something was just saved, but it has not taken effect yet. The bottom bar says "Saved. Restart this deployment to apply it." The Save button is greyed out, which means there are no unsaved edits left. The page does not show what was changed, and I see no restart button on the visible part of the page.

#### K8. `audit-saving` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It manages how AI agents are set up for an organisation: their knowledge source, sign-on, audit log, marketplace, instructions and registered apps. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would you do first?** I would wait. The button says "Saving...", so a save of the value 90 in "Keep events for" is already in progress. I would not click or type anything until it finishes.

3. **What do you expect to happen after that?** The button should change back to a normal "Save" state, or show a short confirmation. After that, audit records older than 90 days would be removed. The help text says the change applies without a restart.

4. **What do I not understand, or would skip?**
   - The field has no unit beside it. Only the small grey help text says that 90 means days.
   - The description says "unset" keeps records forever, and the help text says blank or 0 does. I assume these mean the same thing.
   - It is not clear whether saving 90 deletes older records straight away, or whether that can be undone.
   - "What agents are told" is vague. I guess it is the instructions or description given to agents.
   - "Marketplace: On" does not say what the marketplace offers.
   - I would skip the other rows (Knowledge, Single sign-on, Marketplace, App registrations), since they look already configured.

#### K9. `audit-saving` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It controls how AI agents are set up for an organization: their knowledge source, sign-on, audit log, marketplace, and registered apps. The open section sets how many days audit log records are kept.

2. **What would I do first?** Nothing yet. The button says "Saving...", so a save of the value 90 is already in progress. I would wait for it to finish.

3. **What do I expect to happen after that?** The button should go back to a normal "Save" state or show a saved confirmation. Audit events older than 90 days would then be removed, with no restart needed. That means old records get deleted, which I would want to be sure about first.

4. **What do I not understand, or would skip?**
   - The "Keep events for" field shows no unit next to the number. Only the small grey help text says it is days.
   - "What agents are told" is vague. I cannot tell what it contains without opening it.
   - "Marketplace: On" does not say what marketplace or what turning it on does.
   - It is unclear whether lowering the number deletes old records right away, and whether that can be undone.
   - I would skip Single sign-on, Knowledge, and App registrations. They look already set up ("Microsoft, verified", "Connected to git.acme.com/acme/knowledge", "Acme Copilot and 2 more").

#### K10. `audit-unsaved` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It lets you set up how AI agents connect to a company's knowledge, sign-on, audit log, marketplace and apps. The open section sets how many days audit log records are kept.

2. **What would I do first?** I would click the blue "Save" button. The page says "Not saved: Keep events for", so the value 90 has been typed in but not saved yet.

3. **What do I expect to happen after that?** The "Not saved" warning should go away. Audit log events would then be removed after 90 days. The help text says it applies without a restart, so it should take effect right away.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I would guess it is the instructions given to agents, but I can't tell without opening it.
   - "App registrations" ("Acme Copilot and 2 more") does not say what registering an app does.
   - "Marketplace: On" does not say what the marketplace offers.
   - The page does not say whether saving 90 days deletes older records right away. I would want to know that before clicking Save.
   - The number box has no unit beside it. You only learn it means days from the small grey text below.
   - I would skip the other rows, because they already look set up ("Connected", "Microsoft, verified").

#### K11. `audit-unsaved` (1440). Fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page for an admin. It sets up how AI agents connect to a company: the knowledge source, single sign-on, the audit log, a marketplace, what agents are told, and registered apps.

2. **What would I do first?** I would click the blue **Save** button in the Audit log section, because the page says the "Keep events for" change is not saved.

3. **What do I expect to happen after that?** The "Not saved" notice should go away. Audit log events would then be removed after 90 days. The help text says it applies without a restart.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I can't tell what it controls without opening it.
   - "Marketplace: On" does not say what the marketplace offers.
   - The field shows "90" with no unit beside it. Only the small grey text says it means days.
   - I would skip the collapsed rows (Knowledge, Single sign-on, App registrations), since they look already set up.

5. **Which audit log value is in force right now?** Not 90. The yellow dot and the text "Not saved: 'Keep events for'" tell me the 90 is only a pending edit. The page does not show the saved value. My best guess is "kept forever", because the description says records are kept forever when the setting is unset, but the page does not confirm that.

#### K12. `kb-save-failed` (1440)

1. **What is this page for?**
   It is a deployment settings page. It connects one git repository that stores the knowledge, skills and tools, using a repository address and an access token.

2. **What would you do first?**
   I would click "Test connection". The address and token are already filled in, and a red message says "Could not save", so I would check the connection before pressing Save again.

3. **What do you expect to happen after that?**
   The page should check the address and token against the git host. If they work, it should find the three folders and fill in the versions, and Save should then go through. If they fail, I expect an error telling me whether the address or the token is wrong.

4. **What do I not understand, or would skip?**
   - The "Could not save" message does not say why, so I cannot tell what to fix.
   - "Fills in the versions" is unclear. I see no version fields on the visible part of the page.
   - The intro talks about "tools", but the third folder is called "Plugins". I assume they are the same thing, but the page does not say so.
   - I would leave the three folder names alone. The page says to change them only for a repository laid out by someone else.
   - I would not touch the repository address. The warning says changing it to a different repository leaves everything behind and breaks open change requests.
   - The page is cut off at the bottom, so there may be more fields below the Plugins folder that I cannot see.

#### K13. `closed-unsaved` (1440). Fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page for an admin. It lists six areas of an AI agent setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would click the "Audit log" row. It is the only row with a yellow dot, and it says there are unsaved changes.

3. **What do I expect to happen after that?** I expect a detail page for the audit log to open. It should show the retention setting with my pending edit and a way to save or discard it. After saving, the yellow dot and the "Unsaved changes" text should go away.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the label does not say so.
   - "Marketplace: On" does not say what marketplace it is or what turning it on does.
   - "Acme Copilot and 2 more" does not explain what an app registration is.
   - I would skip Single sign-on and Knowledge, skills & tools, since both look healthy ("Microsoft, verified" and "Connected to git.acme.com/acme/knowledge").

5. **Audit log: which value is in force right now?** Records are kept for 365 days. The row says "Unsaved changes, records kept 365 days for now". "For now" tells me 365 days is the value currently in force, and "Unsaved changes" with the yellow dot tells me a different value has been edited but not yet applied. The page does not show what that new value is.

#### K14. `closed-unsaved` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas of an organisation's AI agent setup: knowledge and tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status.

2. **What would you do first?** I would click the "Audit log" row. It is the only one with a yellow dot, and it says "Unsaved changes, records kept 365 days for now".

3. **What do you expect to happen after that?** I expect the audit log settings to open, showing the change that has not been saved, probably a new retention period. I would expect a save or discard choice there. After saving, the yellow dot should go away and the row should show the new retention period.

4. **What do I not understand, or would skip?**
   - "For now" on the audit log row is unclear. I can't tell whether 365 days is the old value still in force or the new unsaved one.
   - "What agents are told" is vague. I guess it is the instructions given to agents, but the label does not say so.
   - "Marketplace: On" does not say what marketplace it is or what turning it on does.
   - "App registrations: Acme Copilot and 2 more" does not say what the apps are registered for.
   - I would skip "Single sign-on" and "Knowledge, skills & tools". Both look set up and working ("Microsoft, verified" and "Connected to git.acme.com/acme/knowledge").

#### K15. `closed-unsaved` (1440). Fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings overview for an organisation's AI agent setup. Each row shows one settings area and its current status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and registered apps.

2. **What would I do first?** I would click the "Audit log" row. It is the only row with a yellow dot, and it says "Unsaved changes", so it is the one thing that needs attention.

3. **What do I expect to happen after that?** I expect the audit log settings to open and show the edited retention value that has not been saved yet. There should be a way to save or discard it. After I do either, the yellow dot and the "Unsaved changes" text should go away.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to agents, but the label does not say so.
   - "Marketplace: On" does not say what marketplace it is or what turning it on does.
   - "App registrations: Acme Copilot and 2 more" does not say what the apps are registered for.
   - I would skip "Single sign-on" and "Knowledge, skills & tools", since both look healthy (verified, connected).

5. **Which audit log value is in force right now?** 365 days. The row says "Unsaved changes, records kept 365 days for now". "Unsaved" means the new value has not been applied, and "for now" means 365 days is the retention still in effect until the change is saved. The page does not show what the pending new value is.

#### K16. `closed` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas for setting up an AI agent product in a company: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click the "App registrations" row. It is the only one in red, and it says "Secret expired: Acme Copilot fails for 14 people".

3. **What do I expect to happen after that?** I expect a detail page for app registrations to open. It should show the Acme Copilot app with the expired secret and a way to enter or generate a new one. After saving, the red warning should go away and the app should work again for those 14 people.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to the agents, but the label and its status ("Includes your description of the knowledge base") do not make that clear.
   - "Marketplace: On" does not say what marketplace it is or what turning it on allows.
   - I am not sure whether the 14 people are fully blocked from Acme Copilot or only losing some features.
   - I would skip Knowledge, Single sign-on, and Audit log for now. They all look healthy (connected, verified, 365 days kept).

#### K17. `closed` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas of an organisation's AI agent setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click "App registrations". It is the only row in red, and it says a secret has expired and Acme Copilot is failing for 14 people.

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps, with Acme Copilot marked as broken. There should be a way to enter or generate a new secret, after which the error clears and the row shows a normal status.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the status "Includes your description of the knowledge base" does not tell me if anything needs doing.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - I would skip "Single sign-on", "Audit log" and "Knowledge, skills & tools". Their statuses look healthy, so they need no action now.

#### K18. `closed-ok` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment" for an AI agent product at a company. It lists six areas, each with a one-line status: the knowledge source, single sign-on, the audit log, a marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would click the top row, "Knowledge, skills & tools". It comes first and shows a connection to git.acme.com/acme/knowledge, which looks like the source the agents draw on.

3. **What do I expect to happen after that?** I expect a detail page for that row to open, because each row has an arrow on the right. It should show the connected repository, probably with options to change or disconnect it, and lists of the skills and tools.

4. **What do I not understand, or would skip?**
   - "Marketplace: On" is unclear. I can't tell what the marketplace offers or who can use it.
   - "What agents are told" is vague. I guess it is the instructions given to agents, but the status "Includes your description of the knowledge base" does not tell me what else is in there.
   - "App registrations: Acme Copilot and 2 more" does not say what the apps are registered for.
   - I would skip "Single sign-on" and "Audit log". Both look set up already (Microsoft verified, records kept 365 days).
   - The page has no explanation text or main button, so nothing tells me whether anything needs my attention.

#### K19. `closed-ok` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organization's AI agent setup is configured: the knowledge source, sign-in, audit log, marketplace, agent instructions, and registered apps. Each row shows its current status on the right.

2. **What would I do first?** I would click the top row, "Knowledge, skills & tools". It is first in the list and shows the connected git repository (git.acme.com/acme/knowledge), which seems to be the core of the setup.

3. **What do I expect to happen after that?** I expect a detail page or panel to open, since each row has an arrow on the right. It should show the repository connection and let me view or change which knowledge, skills, and tools the agents get.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to agents, but the status "Includes your description of the knowledge base" does not tell me what else is in there.
   - "Marketplace: On" is vague. I cannot tell what marketplace it is or what turning it on allows.
   - "App registrations: Acme Copilot and 2 more" does not say what an app registration does here.
   - I would skip "Single sign-on" and "Audit log". They already look set up (Microsoft verified, records kept 365 days) and need no action.

#### K20. `closed-ok` (1440). Fifth question: For each of the six rows, say in a few words what the grey or coloured text on its right tells you, and whether it asks you to do something.

1. **What is this page for?** It is a "Deployment" settings page for an organisation's AI agent setup. It shows six areas an admin can configure, each with a short summary of its current state.

2. **What would I do first?** I would click the top row, "Knowledge, skills & tools". It is first in the list and appears to be the base the agents work from.

3. **What do I expect to happen?** I expect a detail page or panel for that area to open, because each row has an arrow on the right. It would probably show the connected git repository and options to change or disconnect it.

4. **What do I not understand, or would skip?**
   - "Marketplace" only says "On", so I cannot tell what the marketplace offers or who can use it.
   - "What agents are told" is vague; I assume it is the instructions given to agents, but the page does not say.
   - "App registrations" does not say what the apps are registered for.
   - I would skip "Single sign-on" and "Audit log", since both look finished.

5. **The text on the right of each row** is grey in all six rows; none is coloured, and none asks me to do anything.
   - **Knowledge, skills & tools** - "Connected to git.acme.com/acme/knowledge": a repository is linked.
   - **Single sign-on** - "Microsoft, verified": sign-in goes through Microsoft and the setup is confirmed.
   - **Audit log** - "Records kept 365 days": logs are kept for one year.
   - **Marketplace** - "On": the feature is enabled.
   - **What agents are told** - "Includes your description of the knowledge base": the agents' instructions contain a description the admin wrote.
   - **App registrations** - "Acme Copilot and 2 more": three apps are registered, one named.

#### K21. `closed-fresh` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an AI agent product. It lists six areas an admin can set up: knowledge/skills/tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click "What agents are told". The knowledge base is already connected to git.acme.com/acme/knowledge, but this row says agents have no description of it. That looks like the most useful gap to close.

3. **What do I expect to happen after that?** I expect the row to open a detail page or panel, since each row has an arrow on the right. There I expect a text box where I can describe the knowledge base for the agents. After saving, the row's status should change from "no description" to something showing it is set.

4. **What do I not understand, or would skip?**
   - "App registrations" is unclear. I can't tell what kind of apps are meant or why I would register one.
   - "Marketplace" is also vague. It does not say what is offered there or who can see it once it is on.
   - "Audit log: Default, records kept forever" is understandable, but I can't tell whether "forever" is something I should change.
   - I would skip Single sign-on, Marketplace, and App registrations for now, since they are all marked optional.
   - The page has no explanation text, no "Save" or "Done" button, and no sign of which steps are required, so I can't tell when the setup is finished.

#### K22. `closed-fresh` (1440)

1. **What is this page for?** It is a settings page titled "Deployment" for setting up an AI agent product for an organization. It lists six areas, each with its current status: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; and App registrations.

2. **What would I do first?** I would click "What agents are told". The knowledge source is already connected to git.acme.com/acme/knowledge, but this row says the agents have no description of that knowledge base, which looks like the most relevant gap.

3. **What do I expect to happen after that?** I expect the row to open a detail page or panel, since it has an arrow on the right. There I expect a text box to write a description of the knowledge base, and a way to save it. After saving, the row's status should change from "no description" to something showing it is set.

4. **What do I not understand, or would skip?**
   - "Marketplace" is unclear. I can't tell whether it is a marketplace for skills, plugins, or apps, or who would see it. It is optional and off, so I would skip it.
   - "App registrations" is also vague. I don't know which kind of apps it means or why I would register one. I would skip it.
   - "Audit log: Default, records kept forever" works without setup, so I would leave it, though "forever" might deserve a look later for retention policy reasons.
   - "Single sign-on" is clear, but it is marked optional, so I would skip it unless the organization requires it.
   - The page gives no hint of order or of what is required, so I am guessing which step matters most.

#### K23. `closed-unverified` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment" for setting up an AI agent product for a company. It lists six areas: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would you do first?** I would click the "Single sign-on" row. It is the only one with a yellow dot, and it says "Microsoft, sign in once to verify", so it looks unfinished.

3. **What do you expect to happen after that?** I expect a detail page to open with a button to sign in with a Microsoft account. After I sign in, the yellow dot should turn green or disappear, and the row should say single sign-on is verified.

4. **What do you not understand, or would skip?**
   - "Marketplace: On" is unclear. I can't tell what marketplace it is or what turning it on does.
   - "What agents are told" is vague. I guess it is the instructions given to the agents, but the label does not say so plainly.
   - "App registrations: Acme Copilot and 2 more" is unclear. I don't know whether these are apps that use the agents or apps the agents can use.
   - I would skip "Audit log" and "Knowledge, skills & tools", since both look already set up (365 days of records, and a connected repository).

#### K24. `apps-open` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organization's agent setup is configured: knowledge source, single sign-on, audit log, marketplace, and the apps that sign in with a client ID and secret.

2. **What would you do first?** I would click "Extend 1 year" next to Acme Copilot. Its secret expired 5 days ago and 14 people cannot sign in, which is the only urgent problem on the page.

3. **What do you expect to happen after that?** The red warning should go away and be replaced by a new expiry date about a year out. The page says extending keeps the same secret, so the 14 people should be able to sign in again without anyone reconfiguring the app. The button would probably disappear from that row, as it has for Helpdesk assistant.

4. **What do you not understand, or would skip?**
   - "What agents are told" is unclear. I assume it is the instructions or context given to agents, but the name does not say so.
   - "Marketplace: On" does not say what marketplace it is or what turning it on does.
   - The "…" menus hide their options. I would guess rotate secret or delete, but I can't tell.
   - It is not clear whether "Extend 1 year" counts from today or from the old expiry date.
   - I would skip the top four rows (knowledge, single sign-on, audit log, marketplace), since they all look healthy.
   - I would handle Acme Copilot (test) second, since it still has 12 days left.

#### K25. `apps-open` (1440)

1. **What is this page for?** It is an admin settings page for a deployment. It shows how the knowledge base, single sign-on, audit log, marketplace and agent instructions are set up, and it lists the apps that sign in with a client ID and secret.

2. **What would you do first?** I would click "Extend 1 year" next to Acme Copilot. Its secret expired 5 days ago and 14 people cannot sign in, which is the only thing on the page that is broken.

3. **What do you expect to happen after that?** The red warning should be replaced by a new expiry date about a year out, and those 14 people should be able to sign in again. The page says extending keeps the same secret, so nobody should need to update anything in Copilot. I would then extend Acme Copilot (test) too, since it expires in 12 days.

4. **What do you not understand, or would you skip?**
   - "What agents are told" is unclear. I assume it is the instructions given to agents, but the name and the summary do not say so plainly.
   - "Marketplace: On" does not say what the marketplace is or what turning it on does.
   - I do not know what is behind the "…" menus. I would guess rotate secret or delete.
   - Helpdesk assistant has no Extend button, presumably because its expiry (Sep 2, 2027) is far off, but the page does not say.
   - I would skip the top four rows (knowledge, single sign-on, audit log, marketplace) and "Register app". They all look healthy and need no action.

#### K26. `apps-menu` (1440)

1. **What is this page for?** It is an admin "Deployment" settings page. It manages how agents are set up for an organisation: the knowledge source, single sign-on, audit log, marketplace, and the apps that sign in with a client ID and secret.

2. **What would I do first?** I would click "Extend 1 year" on the Acme Copilot row. Its secret expired 5 days ago and 14 people cannot sign in, so it is the only thing that is broken right now.

3. **What do I expect to happen after that?** The red warning should go away and be replaced by a new expiry date about a year out. The 14 people should be able to sign in again without anyone changing settings, because the page says extending keeps the same secret. Next I would extend "Acme Copilot (test)", which expires in 12 days.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions or context given to agents, but the label does not say.
   - I can't tell if "Extend 1 year" counts from today or from the old expiry date, or whether it asks for confirmation first.
   - The Helpdesk assistant row is partly hidden by the open menu, so I can't see whether it also has an Extend button.
   - I would skip "New secret..." because it would probably mean updating the secret in the app itself, which extending avoids.
   - I would stay away from "Remove registration...", which looks destructive.
   - I would skip the top five rows for now, since they all look healthy (connected, verified, on).

#### K27. `apps-register-form` (1440)

1. **What is this page for?** It is an admin "Deployment" settings page, and the open dialog is for registering a new app (an AI agent) so it can sign in to the organisation's system. Behind the dialog is a list of existing app registrations and when their secrets expire.

2. **What would I do first?** I would type a name for the app in the "Name" box, something like "Copilot for the sales team". The Register button looks faded, so I think it needs a name before it will work.

3. **What do I expect to happen after that?** The Register button should become active. After I click it, I expect the dialog to close and the new app to appear in the "App registrations" list. I also expect to be shown a secret or credentials to copy into the agent's own setup, probably with an expiry date like the others.

4. **What do I not understand, or would I skip?**
   - I would skip "Redirect URL". It is marked optional, and the hint says to fill it in only if the agent's own setup page shows one.
   - I am not sure what the "secret" is used for or where it gets pasted. The page behind is partly covered, so the explanation is cut off.
   - One existing app, "Acme Copilot", shows "Secret expired 5d a…" in red. That looks like a problem that may need fixing sooner than registering a new app, probably with the "Extend 1 year" button beside it.
   - The row "What agents are to…" is hidden by the dialog, so I can't tell what it is for.

#### K28. `apps-other` (1440)

1. **What is this page for?** It is an admin "Deployment" settings page, with a dialog open to register a new app (an agent that signs in). The dialog is filled in for "Helpdesk assistant (EU)" with a redirect URL of `https://helpdesk.acme.com/callback`.

2. **What would I do first?** I would check that the name and redirect URL are right, then click the blue "Register" button. I would first want to be sure this is not a duplicate, because there is already a "Helpdesk assista…" entry in the list behind the dialog.

3. **What do I expect to happen after that?** The dialog closes and the new app shows up in the "App registrations" list with a secret expiry date. I would expect to be shown a client ID and secret, probably only once, to copy into the agent's own setup page.

4. **What do I not understand, or would skip?**
   - The help text "From the agent's own setup page, if it shows one. Microsoft Copilot shows none." is confusing. I take it to mean the redirect URL comes from the agent's setup page and can be left blank if there is none.
   - The dialog hides part of the page, so I can't read the full "App registrations" description, the "What agents are to…" row, or the buttons that end in "…nd 1 year" (probably "Extend 1 year").
   - "Acme Copilot" shows "Secret expired 5d a…" in red. That looks like a real problem, but it is separate from this dialog, so I would skip it for now and come back to it.
   - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace). They look already set up.

#### K29. `apps-reveal` (1440)

1. **What is this page for?** It is a Deployment settings page for an admin. A dialog on top is showing a new client secret for the app "Acme Copilot (EU)". The secret is meant to be pasted into the Teams Developer Portal as part of an OAuth client registration.

2. **What would I do first?** I would click the copy button next to the secret and paste it somewhere safe, like a password manager or straight into the Teams Developer Portal. Only then would I click "Done: I've saved it".

3. **What do I expect to happen after that?** The dialog closes and the secret is never shown again. I am back on the app list, and the Acme Copilot (EU) row should show a new expiry date instead of a red warning. If I lose the secret, I have to make a new one with "New secret" in the row's ··· menu.

4. **What do I not understand, or would skip?**
   - The collapsed line "First setup needs these too: Base URL, Client ID, endpoints, Scope" I would skip unless this is a first-time setup. It is not clear to me whether it is, so I can't tell if I need it.
   - "Also under ··· on its row" is a bit cryptic. I take it to mean the same details can be found later in the row's menu.
   - The dialog covers the app list, so I can't read the row names or the red "Secret e…" status behind it. I'm guessing that one says expired or expiring.
   - The row starting "What ag…" is cut off, so I don't know what it is.
   - I would ignore the other rows (Knowledge, Single sign-on, Audit log, Marketplace) and the "Extend 1 year" and "Register app" buttons. They are not part of this task.

#### K30. `apps-reveal` (1440)

1. **What is this page for?** It is a Deployment settings page for an admin. A dialog on top is showing a new client secret for the app "Acme Copilot (EU)". The secret is meant to be pasted into the Teams Developer Portal for OAuth client registration.

2. **What would I do first?** I would click the copy button next to the secret and paste it somewhere safe, such as a password manager or straight into the Teams Developer Portal. Only then would I click "Done: I've saved it".

3. **What do I expect to happen after that?** The dialog closes and the secret is never shown again. I am back on the app registrations list, where the Acme Copilot (EU) row should show a new expiry date. If I lose the secret, I would have to make a new one from the "···" menu on that row.

4. **What do I not understand, or would skip?**
   - The collapsed line "First setup needs these too: Base URL, Client ID, endpoints, Scope" I would skip unless this is a first-time setup. It is not clear whether it is.
   - "Also under ··· on its row" is a bit vague. I assume it means those same values can be found later in the row's menu.
   - The dialog covers the list behind it, so I can't read the section's full title or description, or tell which row is the EU app. One row has red "Secret e…" text, which probably means an expired secret, but it is cut off.
   - The "What ag…" row is hidden, so I don't know what it is.
   - The other rows (Knowledge, Single sign-on, Audit log, Marketplace) are not relevant to this task and I would ignore them.

#### K31. `marketplace` (1440)

1. **What is this page for?** It is an admin settings page for a "Deployment". It shows six sections: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Marketplace section is open, and it is about letting people add the deployment's skills as plugins in Cowork and on claude.ai.

2. **What would I do first?** I would click "Register this deployment with Claude" to expand it and read the steps. The status line already says "Registered", so I would only be checking, not changing anything.

3. **What do I expect to happen after that?** The row should unfold and show instructions for registering the deployment with a Claude organization. Nothing should be saved or changed just by opening it.

4. **What do I not understand, or would skip?**
   - "External agent access" is mentioned twice but is not on this page, so I don't know where it lives or what it looks like.
   - The sentence "until then, External agent access tells people an admin still has to set it up" is hard to follow, and it no longer applies since the status is already "Registered".
   - It seems the "Mark as not registered" button only flips a label here and does not actually unregister anything with Claude, but the page does not say so. I would not click it.
   - "Claude Code and Codex need none of this" leaves me unsure what those users do instead.
   - I would skip the other five rows, since each already shows a healthy-looking summary (connected, verified, 365 days, and so on).

#### K32. `marketplace` (1440). Fifth question: Is the marketplace on right now, and what would you press to turn it off? Say what on the page tells you.

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how this deployment is set up: its knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would read the open Marketplace section, since it is the only one expanded. Then I would click "Register this deployment with Claude" to see the steps inside.

3. **What do I expect to happen after that?** That row should unfold and show instructions for registering the deployment with a Claude organization. Nothing should change until I press a button.

4. **What do I not understand, or would skip?**
   - "External agent access" is named but is not on this page, so I do not know where it lives.
   - The page says "Registered", yet still offers the "Register this deployment with Claude" steps, which is a little confusing.
   - "Claude Code and Codex need none of this" is unclear about what those users do instead.
   - I would skip Single sign-on, Audit log, and App registrations, since they look already set up.

5. **Is the marketplace on, and how do I turn it off?** Yes, it is on. The line "Registered. Everyone sees the Cowork and claude.ai steps on External agent access." tells me so. To turn it off I would press the "Mark as not registered" button next to that line.
   - There is no on/off switch, so "on" here means "marked as registered".
   - The button probably only changes what this page tells people. It likely does not undo the registration with the Claude organization itself.

#### K33. `closed-soon` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment" for an AI agent product at a company. It lists six areas an admin can set up: the knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click "App registrations". It is the only row with a yellow warning dot, and it says the secret for "Acme Copilot (test)" expires in 12 days.

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps. It should show the Acme Copilot (test) entry with its expiry date and a way to renew or rotate the secret.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the system instructions given to the agents, but the label does not say so, and "Includes your description of the knowledge base" does not tell me what else is in there.
   - "Marketplace: On" does not say what marketplace it is or what turning it on allows.
   - "Deployment" is a vague title. The page reads more like organization settings than deploying anything.
   - I would skip Single sign-on, Audit log, and Knowledge, skills & tools. Their statuses look healthy (verified, 365 days, connected), so nothing there needs attention.

#### K34. `closed-error` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It lists six areas of an AI agent setup, each with a short status: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would click "App registrations". It is the only row in red, and it says "Could not load".

3. **What do I expect to happen after that?** I expect a detail page to open for that row. It should show an error message with more detail, and hopefully a way to retry or fix it. The arrow on each row suggests every row opens its own page.

4. **What do I not understand, or would skip?**
   - "App registrations" is unclear. I can't tell which apps are registered or with what, or whether the error is serious.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - "What agents are told" is vague. I would guess it is the instructions given to the agents, but the page does not say so.
   - I would skip Single sign-on, Audit log, and Knowledge, skills & tools. Their statuses look healthy (verified, 365 days, connected).

#### K35. `closed-long` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows the status of six parts of an AI agent setup for a company: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click the "App registrations" row. It is the only one in red, and it says a secret has expired and sign-in fails for 14 people.

3. **What do I expect to happen after that?** I expect a detail page listing the app registrations, with the expired one flagged. There should be a way to enter or rotate a new secret, after which the error clears and those 14 people can connect again.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I assume it is the system prompt or instructions given to the agents, but the label does not say so.
   - "Marketplace: On" does not say what marketplace it is or what turning it on allows.
   - The long registration name (`acme-copilot-production-tenant-europe-west-3-registered-by-platform-team-2026`) is hard to read, and it is unclear what exactly "fails" for the 14 people.
   - I would skip Single sign-on, Audit log, and Knowledge, skills & tools, since they all look healthy.

#### K36. `kb-saved` (1440)

1. **What is this page for?** It is a deployment settings page for connecting one git repository that stores the deployment's knowledge, skills and tools. You give it the repository address and an access token, and it names the three folders it uses.

2. **What would I do first?** The address and token are already filled in and the page says "Saved", so I would click "Test connection". On a fresh setup, I would first paste the repository address and a read-and-write access token.

3. **What do I expect to happen after that?** The page should check the address and token against the git host and tell me whether they work. It should then look for the Knowledge, Skills and Plugins folders and fill in "the versions". If the repository is empty, I expect it to be set up for me.

4. **What do I not understand, or would skip?**
   - "Fills in the versions" is unclear. No version fields are visible, so I don't know what versions it means or where they appear.
   - The intro says "knowledge, skills and tools", but the third folder is called "Plugins". I assume plugins are the tools, but the page does not say so.
   - "Open change requests will stop working" is vague. I guess it means pull requests in the old repository.
   - I would skip the three folder fields and leave the defaults, since the page says to change them only for a repository laid out by someone else.
   - I would not touch the repository address, given the warning about only changing it if the repository was moved or renamed.
   - The text under the Plugins folder is cut off by the bottom bar, so I can't read all of it.
   - It is not clear whether I need to test before saving, or whether "Saved" already means everything is working.

#### K37. `audit-saved` (1440). Fifth question: Did the person just change something here, and did it take effect? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page for an admin. It sets up how connected AI agents work: their knowledge source, sign-on, audit log, marketplace, instructions and registered apps.

2. **What would I do first?** Nothing needs doing right now, because the open Audit log section is already saved. If I wanted a different retention period, I would type a new number in "Keep events for".

3. **What do I expect after that?** The Save button would become active. After I click it, "Saved" would appear again and the new period would apply straight away, since the page says "Applies without a restart".

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I would have to open it to see what it controls.
   - "Marketplace: On" does not say which marketplace or what it offers.
   - The "Keep events for" box shows no unit. Only the small grey text below says the number is days.
   - I would skip "Single sign-on" and "Knowledge, skills & tools", since they already show as verified and connected.

5. **Did the person just change something, and did it take effect?** Yes, it looks like they set the audit log to keep events for 90 days, and it was saved. A green "Saved" label sits beside the Save button, and the Save button is greyed out, which means there are no unsaved changes. The help text "Applies without a restart" says it is already in effect. The page does not show what the value was before, so I cannot tell what it was changed from.

#### K38. `kb-saving` (1440)

1. **What is this page for?** It is a deployment settings page for connecting one git repository that stores the deployment's knowledge, skills and tools. You give it the repository address and an access token, and it names the three folders it will use.

2. **What would I do first?** The address and token are already filled in, so I would click "Test connection". I would wait first, though, because the button at the bottom says "Saving…" and a save seems to be in progress.

3. **What do I expect to happen after that?** The page should check the address and token against the git host and tell me whether they work. It should then look for the Knowledge, Skills and Plugins folders and fill in "the versions". If the repository is empty, I expect it to be set up for me.

4. **What do I not understand, or would skip?**
   - **"Fills in the versions":** I do not know what versions these are, and no version field is visible on the screen.
   - **Tools vs. plugins:** the heading says "knowledge, skills & tools", but the third folder is called "Plugins". I assume they are the same thing, but the page does not say so.
   - **"Open change requests will stop working":** I do not know what change requests are in this product.
   - **"Saving…":** I did not see what triggered the save, and I cannot tell whether it is stuck.
   - **The three folder names:** I would leave them at their defaults, since the page says to change them only for a repository laid out by someone else.
   - **The repository address:** I would leave it alone, given the warning that pointing it at a different repository carries nothing over.
   - **Cut-off text:** the help text under "Plugins folder" is cut off by the bottom bar, so there may be more below that I cannot see.

#### K39. `audit` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It controls how AI agents are set up: their knowledge source, sign-on, audit log, marketplace, instructions, and registered apps. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would I do first?** I would check the "Keep events for" box, which says 365. If I wanted a different number of days, I would type it there and click Save.

3. **What do I expect to happen after that?** The new retention period is saved and takes effect right away, with no restart. Records older than that number of days get removed from the Audit log. If I leave it blank or enter 0, records are kept forever.

4. **What do I not understand, or would skip?**
   - The Save button looks greyed out. I assume it only becomes active after I change the number, but that is not stated.
   - The box has no unit next to it. I only learn it means days from the small grey text below.
   - It is not clear whether lowering the number deletes old records immediately, or whether that can be undone.
   - "What agents are told" is vague. I would guess it is the instructions given to agents, but I would have to open it to know.
   - "Marketplace: On" does not say what the marketplace offers.
   - I would skip the other rows (Knowledge, Single sign-on, App registrations), since they already look set up.

#### K40. `kb` (1440)

1. **What is this page for?** It is a deployment settings page. It connects one git repository that stores the deployment's knowledge, skills and tools.

2. **What would I do first?** The repository address and access token are already filled in, so I would click "Test connection". On a fresh setup, I would first paste the repository address and an access token with read and write access.

3. **What do I expect to happen after that?** The page checks the address and token against the git host. It then looks for the three folders (KnowledgeBase, Skills, Plugins) and "fills in the versions". If the repository is empty, I expect it to be set up for me.

4. **What do I not understand, or would skip?**
   - "Fills in the versions" is unclear. No version fields are visible, so I don't know what versions it means or where they appear.
   - The intro says "knowledge, skills and tools", but the third folder is called "Plugins". I assume tools and plugins are the same thing, but the page doesn't say so.
   - "Open change requests will stop working" assumes I know what change requests are here. I'd guess pull requests, but it's not explained.
   - I would skip the three folder name fields and the "Advanced" section. The page itself says to leave them alone unless there is a specific need.
   - I would not touch the repository address, given the warning that pointing it at a different repository carries nothing over.

#### K41. `sso` (1440)

1. **What is this page for?** It is a deployment settings page. The open section sets up single sign-on, so people can sign in with their existing company account (here Microsoft Entra) instead of a password.

2. **What would I do first?** The fields are already filled in and the status says "Verified", so I would click "Test sign-in configuration" to confirm the setup still works. On a blank form, I would first copy the Redirect URI into my identity provider, then paste in the provider address, application ID and secret.

3. **What do I expect to happen after that?** The test should check the provider address, then the ID and secret, and the status should stay "Verified" or show an error telling me which one failed. Then I would click "Save" and expect the settings to be stored and sign-in through the provider to work for acme.com addresses.

4. **What do I not understand, or would skip?**
   - I would skip "Advanced", since it says the defaults are sensible.
   - I would leave "Application secret" alone, since it is already saved.
   - The Redirect URI points to `127.0.0.1`, a local address. I am not sure this would work for a real deployment, or whether it is just a local test setup.
   - The "Save" button looks greyed out. I can't tell if that means nothing has changed or something is missing.
   - It is unclear whether the test runs against the saved values or what is currently typed in the fields.
   - I would not touch the "Knowledge, skills & tools" row, since it is already connected.

#### K42. `told` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It controls how AI agents connect to a company's knowledge repository: the knowledge source, single sign-on, audit log, marketplace, app registrations, and the message agents are given at the start of each session.

2. **What would I do first?** I would click "Platform message (fixed, sent first)" to expand it and read what agents are told before my own description. Then I would click "Edit description", since the current text is only 114 of 6,000 characters.

3. **What do I expect to happen after that?** The platform message should unfold in place as read-only text. "Edit description" should turn the grey box into an editable text field, probably with Save and Cancel buttons and a live character count. After saving, every agent should receive the new description at the start of its next session.

4. **What do I not understand, or would skip?**
   - "Marketplace: On" is unclear. I can't tell what marketplace it is or what turning it on does.
   - "App registrations: Acme Copilot and 2 more" is vague. I assume these are apps allowed to connect, but the page doesn't say.
   - "whatever it may read in the repository" is awkward wording. I think it means the description is sent regardless of the repository's contents, but I'm not sure.
   - I would skip Single sign-on and Audit log, since they already look set up ("Microsoft, verified", "Records kept 365 days").

#### K43. `apps-extended` (1440)

1. **What is this page for?** It is an admin "Deployment" settings page. It shows how an organisation's AI agent setup is configured: knowledge source, single sign-on, audit log, marketplace, agent instructions, and the apps registered to sign in with a client ID and secret.

2. **What would I do first?** I would click "Extend 1 year" next to "Acme Copilot (test)". Its secret expires in 12 days, and the yellow dot marks it as the only item needing attention.

3. **What do I expect to happen after that?** The expiry should move out by a year and the row should turn green, like the "Acme Copilot" row above it ("Extended to Dec 6, 2027, nothing to change in the agent"). The secret stays the same, so the agent should keep working without any reconfiguration.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to agents, but I would have to open it to be sure.
   - "Marketplace: On" does not say what marketplace it is or what turning it on does.
   - The "…" menus hide their actions. I assume they hold things like rotate secret or delete, but I can't tell.
   - It is unclear whether "Extend 1 year" asks for confirmation first, or why extending keeps the same secret instead of issuing a new one.
   - I would skip the top four rows (knowledge, SSO, audit log, marketplace). They all look healthy, and "Helpdesk assistant" does not expire until Sep 2027.

#### K44. `apps-reveal-values` (1440)

1. **What is this page for?** It is a dialog on a Deployment settings page that shows a newly created client secret for an app called "Acme Copilot (EU)". The secret is shown only this once, so you are meant to copy it now and paste it into the Teams Developer Portal's OAuth client registration.

2. **What would I do first?** I would click the copy button next to the client secret and save it somewhere safe, such as a password manager or straight into the Teams Developer Portal. If this were a first-time setup, I would also copy the Base URL, Client ID, the two endpoints and the Scope.

3. **What do I expect to happen after that?** The secret lands on my clipboard, probably with a brief "copied" confirmation. Then I click "Done: I've saved it", the dialog closes, and the secret can never be viewed again. The app's row in the list behind should then show it has an active secret.

4. **What do I not understand, or would skip?**
   - The phrase "Also under ··· on its row" is clipped and a bit cryptic. I take it to mean the other values can be found again later in the row's menu, so I would skip copying them if I already had them.
   - "Token endpoint, also the Refresh endpoint" took a second read. I think it means the same URL goes in both fields in Teams.
   - The scope value "mcp" is not explained. I would just copy it as is.
   - The page behind the dialog is dimmed and partly hidden, so I cannot read the rows there (some show red or yellow "Secret…" statuses). I would ignore them for now.
   - There is no Cancel or close button. The only way out is to confirm I have saved the secret, which seems deliberate.

#### K45. `apps-ok` (1440)

1. **What is this page for?**
   It is an admin settings page called "Deployment". It shows how an organisation's AI agents are set up: their knowledge source, sign-in, audit log, marketplace, and the apps registered to connect.

2. **What would I do first?**
   Everything already looks configured, so I would start with the open section, "App registrations". I would click "Register app" to add a new agent, or the "…" menu next to an existing app to manage it.

3. **What do I expect to happen after that?**
   "Register app" should open a form asking for a name. It should then give me a client ID and a secret to paste into the other app, and the new app should appear in the list with an expiry date. The "…" menu should offer things like renewing the secret or deleting the app.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to agents, but the name does not say so.
   - "Marketplace: On" does not say what marketplace it is or what turning it on does.
   - The "…" menus give no hint of what is inside them.
   - I would skip Single sign-on and Audit log, since they look finished ("Microsoft, verified", "Records kept 365 days").

#### K46. `apps-reveal-other` (1440)

1. **What is this page for?** It is a Deployment settings page for an admin. A dialog on top is showing a new client secret for an app called "Helpdesk assistant". The secret is shown only this one time.

2. **What would I do first?** I would click the copy button next to the secret and paste it into the agent's OAuth settings (or a password manager). Only then would I click "Done: I've saved it".

3. **What do I expect to happen after that?** The dialog closes and the secret can't be viewed again. The Helpdesk assistant row stays in the list with "Secret expires Dec 6, 2027". Sign-ins for that agent work once the secret is in its OAuth settings; until then they fail.

4. **What do I not understand, or would skip?**
   - I would skip the collapsed line "Not changed: Base URL, Client ID, endpoints, Scope". It says those values are the same and can be found later in the row's ··· menu.
   - I can't tell exactly where "the agent's OAuth settings" are. The dialog doesn't link to them.
   - The rows behind the dialog are partly hidden. Two "Acme…" apps show secret warnings (one red, one yellow), but I can't read them in full.
   - The other sections (Knowledge, Single sign-on, Audit log, Marketplace) are not relevant to this task, so I would leave them alone.

#### K47. `apps-extend-failed` (1440)

1. **What is this page for?**
   It is a Deployment settings page for an admin. It shows how the product is set up: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The open section manages apps that sign in with a client ID and secret.

2. **What would you do first?**
   I would click "Extend 1 year" on the Acme Copilot row. That row has a red error saying the secret could not be extended and sign-ins still fail, so it is the most urgent thing.

3. **What do you expect to happen after that?**
   I expect the secret to be extended for a year with the same secret value. The red error should be replaced by a new expiry date, and sign-ins should work again. If it fails again, I would open the "…" menu on that row to look for another option, such as creating a new secret.

4. **What do you not understand, or would you skip?**
   - I do not know why the extension failed. The error gives no reason and no next step.
   - "Sign-ins still fail" suggests the secret has already expired, but the page does not say so.
   - I cannot tell what is in the "…" menus.
   - Helpdesk assistant has no Extend button. I assume that is because its secret does not expire until Sep 2, 2027, but the page does not say.
   - "What agents are told" is vague. I would guess it is the instructions given to agents.
   - I would skip the five collapsed rows at the top. They all look healthy.
   - I would handle Acme Copilot (test) second. Its secret expires in 12 days, so it is a warning, not yet a failure.

#### K48. `apps-values` (1440)

1. **What is this page for?**
   It is a dialog showing the OAuth connection details for an app called "Acme Copilot (test)". It gives you the values to copy into the Teams Developer Portal: base URL, client ID, authorization endpoint, token endpoint and scope. It sits on top of a "Deployment" settings page.

2. **What would you do first?**
   I would open the Teams Developer Portal's OAuth client registration in another tab. Then I would use the copy button beside each field to paste the values across one at a time, starting with Base URL.

3. **What do you expect to happen after that?**
   Each copy button should put that value on my clipboard, probably with a brief "copied" confirmation. Once all the fields are pasted into Teams, I would click Done, and the dialog should close and return me to the Deployment page with the app list.

4. **What do you not understand, or would skip?**
   - The client secret is not shown. The text says it was shown only once, when it was made. If I did not save it, I would have to close this dialog and use "New secret" in the ⋯ menu on the app's row.
   - I do not know whether making a new secret would break anything already using the old one.
   - The scope value "mcp" is not explained. I would copy it as it is without knowing what it grants.
   - "Token endpoint, also the Refresh endpoint" suggests Teams asks for two separate fields. I would paste the same URL into both.
   - The page behind the dialog is mostly hidden, with cut-off red and yellow "Secret…" statuses on the app rows. I cannot read them, so I would ignore them for now.

#### K49. `apps-confirm-secret` (1440)

1. **What is this page for?**
   It is a "Deployment" settings page for an admin. It manages how AI agents are set up: knowledge source, single sign-on, audit log, marketplace, and app registrations with their secrets. Right now a dialog is open asking to confirm a new secret for "Acme Copilot (test)".

2. **What would I do first?**
   I would click "Cancel". The test app's secret still works for 12 more days, and a new secret breaks sign-in right away. The more urgent problem is behind the dialog: the "Acme Copilot" secret expired 5 days ago, so I would deal with that one first.

3. **What do I expect to happen after that?**
   The dialog closes and nothing changes. Then I would use "Extend 1 year" on the Acme Copilot row, and I expect its red "Secret expired" warning to turn into a new expiry date. If I had clicked "New secret" instead, I expect the old secret to stop at once, a new one to be shown, and the 2 people to be locked out until I paste it into Microsoft Copilot.

4. **What do I not understand, or would skip?**
   - The dialog covers part of the explanation text under "App registrations", so I can't read what "Extending keeps the…" says.
   - I am not sure how "Extend 1 year" differs from "New secret", or whether extending works on a secret that has already expired.
   - "What agents are told" is a vague label; I can't tell what it controls without opening it.
   - "Helpdesk assistant" has no "Extend" button, and I don't know why (maybe because its expiry is far away).
   - I would skip the top rows (Knowledge, Single sign-on, Audit log, Marketplace). They look healthy and need no action.

#### K50. `apps-confirm-remove` (1440)

1. **What is this page for?**
   It is an admin "Deployment" settings page for an AI agent product. It manages the knowledge source, single sign-on, audit log, marketplace, and registered apps. Right now a dialog is asking me to confirm removing the app registration "Acme Copilot (test)".

2. **What would you do first?**
   I would click Cancel. The dialog says the removal cannot be undone, 2 people would lose access, and the app was used 2 hours ago, so it is still in use. After that I would look at "Acme Copilot", whose secret expired 5 days ago, and extend it.

3. **What do you expect to happen after that?**
   The dialog closes and nothing changes; all three apps stay in the list. If I then click "Extend 1 year" on Acme Copilot, I expect the red "Secret expired" warning to be replaced by a new expiry date about a year out.

4. **What on this page do you not understand, or would you skip?**
   - The dialog covers the explanatory text under "App registrations", so I cannot read what registrations are for or what extending does.
   - I do not know if "Acme Copilot" (expired) is currently broken for its users, or how it relates to the "(test)" one.
   - "What agents are told" is vague; I would guess it is the instructions given to agents, but I am not sure.
   - Helpdesk assistant has no "Extend" button, presumably because its secret is good until Sep 2027, but that is a guess.
   - I would skip the top rows (Knowledge, Single sign-on, Audit log, Marketplace); they all look healthy.

#### K51. `apps-empty` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an AI agent setup is configured for a company: its knowledge source, sign-in, audit log, marketplace, agent instructions and app registrations.

2. **What would I do first?** Most rows already look set up, so I would click "Register app". It is the only button on the page, and its section is the only one open.

3. **What do I expect to happen after that?** I expect a form or dialog asking for an app name. Then it should give me a client ID and secret to paste into the other agent, such as Microsoft Copilot.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions given to agents, but I can't tell what "your description of the knowledge base" contains without opening it.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - "Knowledge, skills & tools" shows only a git address, so I can't tell where skills and tools are managed.
   - I would skip Single sign-on and Audit log. They look finished ("Microsoft, verified" and "Records kept 365 days").

#### K52. `apps-error` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an AI agent setup is configured for an organisation: its knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would click "Retry" in the red box. That is the only thing on the page that is broken: it says "Could not load the app registrations."

3. **What do I expect to happen after that?** The red error should go away and a list of registered apps should appear in its place. The list may be empty, with just the "Register app" button. If the error comes back, the problem is on the server side and retrying will not fix it.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to agents, but the name and the summary "Includes your description of the knowledge base" do not say so plainly.
   - "Marketplace: On" does not say what marketplace it is or what turning it on does.
   - I would not click "Register app" while the list has failed to load, because I cannot see what is already registered.
   - I would skip the top four rows. They all look healthy (connected, verified, 365 days, on) and need no action.

#### K53. `apps-long` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment" for an AI agent product. It shows the knowledge source, single sign-on, audit log, marketplace, and what agents are told. The open section, "App registrations", lists the apps that sign in with a client ID and secret, and when each secret expires.

2. **What would I do first?** I would click "Extend 1 year" on the first app, `acme-copilot-production-tenant-europe-west-3-registered-by-platform-team-2026`. Its secret expired 5 days ago and 14 people cannot sign in.

3. **What do I expect to happen after that?** The red warning should go away and show a new expiry date about a year out. The 14 people should be able to sign in again without anyone changing the secret, because the page says extending keeps the same secret. Next I would extend "Acme Copilot (test)", which expires in 12 days.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I can guess it is the instructions given to agents, but the name does not say so.
   - "Marketplace: On" does not say what marketplace or what turning it on does.
   - The "…" menus do not show what is inside. I assume they hold actions like rotate secret or delete.
   - It is not clear whether an extension runs from today or from the old expiry date.
   - Reviving an already expired secret with one click is surprising. I would expect to need a new one.
   - I would skip the Helpdesk assistant row, which is fine until Sep 2, 2027 and has no extend button.
   - I would also skip the top four rows, which all look healthy.

#### K54. `apps-registered` (1440)

1. **What is this page for?** It is an admin settings page for a company's AI agent deployment. It shows the status of the knowledge source, single sign-on, audit log, marketplace and agent instructions. The open section lists registered apps and when their sign-in secrets expire.

2. **What would I do first?** I would click "Extend 1 year" on the "Acme Copilot" row. Its secret expired 5 days ago and 14 people cannot sign in, so it is the only thing actually broken.

3. **What do I expect to happen after that?** The red warning should go away and the row should show a new expiry date about a year out. The 14 people should be able to sign in again without changing anything, because the page says extending keeps the same secret. Then I would extend "Acme Copilot (test)", which expires in 12 days.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions given to the agents, but I can't tell without opening it.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - The "…" menus do not show what is in them. I assume rotate, rename or delete.
   - It is unclear whether "Extend 1 year" counts from today or from the old expiry date.
   - Reviving a secret that has already expired, with the same value, is surprising. I would want to know whether that is safe or whether I should rotate it instead.
   - I would skip the top four rows and "Register app", since they all look healthy and need no action.

#### K55. `sso-unverified` (1440)

1. **What is this page for?** It is a deployment settings page. The open section sets up single sign-on, so people can log in with their existing company account (here a Microsoft one) instead of a password.

2. **What would I do first?** The fields are already filled in, so I would click "Test sign-in configuration". The status says "Unverified - sign in once to confirm".

3. **What do I expect to happen after that?** The page checks the provider address, then the application ID and secret, with the provider. I expect it may ask me to sign in once. If it works, the status should change from "Unverified" to something like verified. If it fails, I expect an error saying which part is wrong.

4. **What do I not understand, or would skip?**
   - I would skip "Advanced". The page says the defaults are sensible.
   - I would leave "Application secret" alone. It is already saved, and typing there would replace it.
   - I am not sure whether "Save" is needed before or after the test. It looks greyed out, so probably nothing is unsaved.
   - The Redirect URI points to `127.0.0.1`, a local address. I can't tell if I need to copy it into the provider, or if it should be a real address for other people to sign in.
   - "Sign in once to confirm" and the "Test" button might be the same step or two separate ones. That is not clear.
   - The "Knowledge, skills & tools" row at the top is already connected, so I would not touch it.

#### K56. `audit-save-failed` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It sets up how AI agents connect to a company's knowledge, sign-on, audit log, marketplace and apps. The open section sets how many days audit log records are kept.

2. **What would I do first?** I would click the blue "Save" button again. The red message says "Could not save. Your change is still here," so the value 90 has not been saved yet.

3. **What do I expect to happen after that?** I expect the error to go away and the 90-day setting to be saved. The page says it applies without a restart. If it fails again, I would expect the same red message, and I would then check my connection or permissions.

4. **What do I not understand, or would skip?**
   - The error does not say why the save failed, so I do not know how to fix it.
   - The "Keep events for" box does not show a unit. Only the small grey text below says it is days.
   - "What agents are told" is vague. I can't tell what it contains without opening it.
   - I would skip the other rows (Knowledge, Single sign-on, Marketplace, App registrations). They look set up already.

#### K57. `apps-other` (1440)

1. **What is this page for?** It is an admin "Deployment" settings page. The open dialog is for registering a new app (an agent that signs in), here named "Helpdesk assistant (EU)".

2. **What would I do first?** I would check the name and the redirect URL (`https://helpdesk.acme.com/callback`) against the agent's own setup page. Then I would click **Register**.

3. **What do I expect to happen after that?** The dialog closes and the new app appears in the "App registrations" list with a secret expiry date. I would also expect to be shown a client ID and secret once, to copy into the agent's setup.

4. **What do I not understand, or would skip?**
   - The dialog hides part of the page, so I can't read the full explanation under "App registrations" or the "What agents are to…" row.
   - There already seems to be a "Helpdesk assista…" entry in the list, so I am not sure whether this new one is a duplicate or a separate EU version.
   - The hint about the redirect URL ("Microsoft Copilot shows none") is a bit unclear; I take it to mean I leave the field empty if the agent gives no URL.
   - "Acme Copilot" shows an expired secret in red. That looks like it needs attention, but it is not part of this task, so I would leave it for now.
   - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace); they look already set up.

#### K58. `apps-register-form` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. The open dialog, "Register an app", is for registering a new agent app (such as a Copilot) so it can sign in.

2. **What would you do first?** I would type a name for the app in the "Name" field, which is already focused. The placeholder suggests something like "Copilot for the sales team".

3. **What do you expect to happen after that?** The "Register" button looks faded now, so I expect it to become active once a name is entered. Clicking it should close the dialog and add the new app to the "App registrations" list. It will probably show a secret with an expiry date, like the other rows.

4. **What do you not understand, or would you skip?**
   - I would skip "Redirect URL". It is marked optional, and the hint says to fill it in only if the agent's own setup page shows one (Microsoft Copilot shows none).
   - The dialog does not say what registering actually produces, such as a secret or client ID, or whether I will see it only once.
   - The page behind is partly covered. I cannot read the full "What agents are to…" row or the explanation text under "App registrations".
   - One existing app, "Acme Copilot", shows "Secret expired 5d a…" in red. That looks more urgent than registering a new app, and the "…nd 1 year" button next to it is probably "Extend 1 year", but it is cut off.

#### K60. `closed-ok` (375 by 812)

1. **What is this page for?** It is a settings page called "Deployment" for an admin. It shows how an AI agent product is set up for a company (Acme): its knowledge source, sign-in, audit log, marketplace, agent instructions, and registered apps.

2. **What would I do first?** I would tap "Knowledge, skills & tools". It is the first row, and it says it is connected to git.acme.com/acme/knowledge, so I would check that this is the right source.

3. **What do I expect to happen after that?** I expect a detail page to open. It should show the connected repository, what knowledge, skills and tools come from it, and options to change or disconnect it.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the name does not say so plainly.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - "App registrations: Acme Copilot and 2 more" is vague. I cannot tell what an app registration does here.
   - I would skip "Single sign-on" and "Audit log". They look already set up (Microsoft verified, records kept 365 days) and need no action.

#### K61. `closed` (375 by 812)

1. **What is this page for?** It is a settings page for an organisation's deployment of an AI agent product. It lists six areas an admin can manage: knowledge and tools, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would you do first?** I would tap "App registrations". It is the only row in red, and it says a secret has expired and Acme Copilot is failing for 14 people.

3. **What do you expect to happen after that?** I expect a detail page that shows the Acme Copilot registration and its expired secret. It should let me create or paste a new secret, and then the 14 people should be able to use it again.

4. **What do you not understand, or would you skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the name does not say so plainly.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - I would skip "Single sign-on" and "Audit log", because they look healthy (verified, records kept 365 days).
   - I would also skip "Knowledge, skills & tools", because it shows as connected.

#### K62. `closed-unsaved` (375 by 812). Fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page. It lists six areas an admin can set up or check: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; and App registrations. Each row shows a one-line status.

2. **What would I do first?** I would tap the Audit log row. It is the only one with a yellow dot, and it says "Unsaved changes".

3. **What do I expect to happen after that?** I expect the audit log settings to open, since every row has a ">" arrow. There I expect to see the changed retention value waiting, with a way to save or discard it. After saving, the yellow dot and the "Unsaved changes" text should go away.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the page does not say.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - "Acme Copilot and 2 more" does not name the other two apps.
   - I would skip Single sign-on, because it says "Microsoft, verified" and looks finished.

5. **Audit log: which value is in force right now?** Records are kept for 365 days. The row says "records kept 365 days for now". The words "Unsaved changes" and the yellow dot tell me a different value has been entered but not saved, so 365 days still applies until someone saves. The page does not show what the new value is.

#### K63. `closed-fresh` (375 by 812)

1. **What is this page for?** It is a settings page for a deployment of an AI agent product. It lists six areas an admin can configure: knowledge/skills/tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status.

2. **What would I do first?** I would tap "What agents are told". The knowledge base is already connected, but agents have no description of it, so that looks like the most useful gap to fill.

3. **What do I expect to happen after that?** I expect a detail screen to open with a text box where I can write a description of the knowledge base for the agents. I expect a save button, and the row's status to change from "Optional, no description" to something showing it is set.

4. **What do I not understand, or would skip?**
   - "App registrations" is unclear. I can't tell which apps, or why I would register one.
   - "Marketplace" is vague. I don't know what is being offered or to whom when it is turned on.
   - "Audit log: Default, records kept forever" is understandable, but I don't know what gets recorded.
   - I would skip Single sign-on, Marketplace, and App registrations for now, since all are marked optional.
   - The page also has no back button, save button, or hint about which items matter most, so the order of work is a guess.

#### K64. `closed-unverified` (375 by 812)

1. **What is this page for?** It is a settings page called "Deployment" for an admin. It lists six areas you can set up for an organisation's AI agents: knowledge and tools, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would tap "Single sign-on". It is the only row with a yellow dot, and it says "Microsoft, sign in once to verify", so it looks unfinished.

3. **What do I expect to happen after that?** I expect a detail page for single sign-on to open, with a button to sign in with a Microsoft account. After I sign in, the yellow dot should turn green or disappear, and the row should say it is verified.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the name does not say so plainly.
   - "App registrations: Acme Copilot and 2 more" does not tell me what the apps are or why they are registered.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - I would skip "Audit log" and "Knowledge, skills & tools". Both look already set up (365 days kept, connected to a git address), so nothing seems to need my attention.

#### K65. `kb-unsaved` (375 by 812)

1. **What is this page for?** It is a deployment settings page for connecting a git repository that stores the deployment's knowledge, skills and tools. You give it the repository address and an access token.

2. **What would I do first?** The address and token are already filled in, so I would click "Test connection" before saving.

3. **What do I expect to happen after that?** The page should check the address and token against the git host, look for the folders, and fill in the versions and remaining fields. If it passes, I would then click "Save", since the bar at the bottom says the access token is not saved yet.

4. **What do I not understand, or would skip?**
   - I would leave the repository address alone, because the bold warning says to change it only if the same repository was moved or renamed.
   - "Fills in the versions" is unclear: I can't tell what versions it means or where they appear.
   - "Open change requests will stop working" is also unclear, as the page does not explain what change requests are here.
   - The "Knowledge folder" field is cut off at the bottom, so I can't see its value or what else is below it. I would skip it and expect the test to fill it in.
   - I'm not sure whether "Test connection" uses the unsaved token as typed or needs a save first.

#### K66. `kb-unsaved` (375 by 812)

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that holds its knowledge, skills and tools.

2. **What would I do first?** I would click "Test connection". The repository address and the access token are already filled in, and the token has not been saved yet.

3. **What do I expect to happen after that?** The page checks the address and token against the git host. It then looks for the folders listed below and fills in the versions. If that works, I would click "Save" so the "Not saved: Access token" notice goes away.

4. **What do I not understand, or would skip?**
   - I would leave the repository address alone. The bold warning says to change it only if the same repository was moved or renamed.
   - "Fills in the versions" is unclear. I cannot tell which versions it means or where they appear.
   - The "Knowledge folder" field is cut off at the bottom, so I cannot see its full value or what other fields follow.
   - I am not sure whether "Test connection" uses the unsaved token as typed, or whether I must save first.

#### K67. `kb-saved-restart` (375 by 812)

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that holds its knowledge, skills and tools.

2. **What would I do first?** I would click "Test connection". The repository address is already filled in and a token is already saved, so there is nothing to type yet.

3. **What do I expect to happen after that?** The page should check the address and token against the git host. It should then find the folders below (such as the Knowledge folder) and fill in the versions. If the test passes, I would restart the deployment, because the bar at the bottom says "Saved. Restart this deployment to apply it."

4. **What do I not understand, or would skip?**
   - I would leave the repository address alone. The warning says to change it only if the same repository was moved or renamed.
   - I would skip the access token field. It says "Saved. Type to replace", so one is already stored.
   - "Fills in the versions" is unclear. I cannot tell what versions it means or where they appear.
   - "Open change requests will stop working" is unclear. I do not know what change requests are in this product.
   - The Save button looks greyed out. I assume that is because nothing has changed since the last save, but the page does not say.
   - The Knowledge folder field is cut off at the bottom, so I cannot see its full value or the fields after it.

#### K68. `apps-open` (375 by 812)

1. **What is this page for?** It is an admin settings page for a deployment. It shows how the organisation's agents are set up: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations with their secrets.

2. **What would I do first?** I would press "Extend 1 year" under Acme Copilot. Its secret expired 5 days ago and 14 people cannot sign in, which is the only urgent thing on the page.

3. **What do I expect to happen after that?** The red warning should go away and show a new expiry date about a year out. The 14 people should be able to sign in again without changing anything, because the page says extending keeps the same secret. After that I would extend Acme Copilot (test) too, since it expires in 12 days.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I guess it is the instructions given to agents, but I would have to open it to know.
   - "Marketplace: On" does not say what marketplace or what turning it on does.
   - I am not sure whether "Extend 1 year" counts from today or from the old expiry date, or whether it asks for confirmation first.
   - The "..." menus do not show what is inside them. I would guess rotate or delete.
   - The Helpdesk assistant row is cut off at the bottom, so I cannot read its status.
   - I would skip Single sign-on and Audit log. They look healthy ("verified", "365 days") and need no action.

#### K69. `audit-unsaved` (375 by 812)

1. **What is this page for?** It is a Deployment settings page for an admin. It lets you set up how agents are connected: knowledge source, single sign-on, audit log, marketplace, and app registrations. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would I do first?** I would click the blue **Save** button. The page says "Not saved: 'Keep events for'", so the value 90 has been typed in but is not stored yet.

3. **What do I expect to happen after that?** The "Not saved" warning should go away. Audit log events would then be kept for 90 days and removed after that. The page says the change applies without a restart, so it should take effect right away.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I would guess it is the instructions or description given to agents, but I would have to open it to know.
   - "App registrations: Acme Copilot and 2 more" does not say what the other two are or what registering an app does.
   - "Marketplace: On" does not say what the marketplace offers.
   - It is not clear whether saving 90 days will delete existing records older than 90 days right away. I would want to know that before clicking Save.
   - I would skip the Knowledge and Single sign-on rows, as they already look set up ("Connected", "verified").

#### K70. `kb-saved` (375 by 812). Fifth question: Did the person just change something here, and did it take effect? Say what on the page tells you.

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that holds its knowledge, skills and tools.

2. **What would I do first?** I would check that the repository address and access token are right, then click "Test connection".

3. **What do I expect after that?** The page checks the address and token against the git host. It then looks for the folders listed below and fills in the versions. If something is wrong, I expect an error message.

4. **What do I not understand or would skip?**
   - I would leave the repository address alone. The bold warning says to change it only if the same repository was moved or renamed.
   - "Fills in the versions" is unclear. The page does not say versions of what.
   - "Open change requests will stop working" is also unexplained here.
   - The "Knowledge folder" field is cut off at the bottom, so I cannot read its value or anything below it.

5. **Did the person just change something, and did it take effect?** Yes, it looks like a change was just saved. A green "Saved" label sits next to the Save button, and the Save button is greyed out, which suggests there are no unsaved changes left. The page does not show what was changed. It also only shows the settings were stored, not that the connection works; there is no test result visible.

#### K71. `audit-saved` (375 by 812)

1. **What is this page for?** It is a "Deployment" settings page for an organization's AI agent setup. It lets an admin manage the knowledge source, single sign-on, audit log retention, a marketplace, what agents are told, and app registrations. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would I do first?** I would check the "Keep events for" value, which is 90 days. If I wanted a different retention period, I would type a new number and press Save.

3. **What do I expect to happen after that?** The Save button would become active once I change the number. After saving, a green "Saved" label would appear, as it does now. The new retention period would apply right away, with no restart. Records older than that number of days would be removed.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague. I can't tell what it contains without opening it.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - "App registrations: Acme Copilot and 2 more" does not explain what a registration is for.
   - The field has no unit next to the number. I only know it means days from the grey help text.
   - The Save button looks greyed out, and there is a faint line or shadow above it, as if something is cut off. I'm unsure if that is intended.
   - I would skip Single sign-on and the Knowledge section, since they look already set up ("verified", "Connected").

#### K72. `closed-unsaved` (1440)

1. This is a settings page for a company's AI agent deployment. It lists six areas an admin can set up: knowledge and tools, sign-in, audit log, marketplace, agent instructions, and app registrations.

2. I would click the "Audit log" row. It is the only one with a yellow dot, and it says "Unsaved changes."

3. I expect it to open the audit log settings, with a pending change to how long records are kept and a way to save or discard it. Once saved, the yellow dot should go away.

4. Several things are unclear to me:
   - "Records kept 365 days for now" is ambiguous. I can't tell if 365 days is the current saved value or the unsaved one.
   - "Marketplace: On" does not say what the marketplace is or what turning it on does.
   - "What agents are told" is vague. I assume it means the instructions given to agents, but I'm not sure.
   - "App registrations: Acme Copilot and 2 more" does not say what the apps are registered for.

   I would skip "Single sign-on" and "Knowledge, skills & tools". Both look finished: one says verified, the other says connected.

#### K73. `closed-unsaved` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas an organization sets up for its AI agents: knowledge and tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status on the right.

2. **What would you do first?** I would click the "Audit log" row. It is the only one with a yellow dot, and it says "Unsaved changes, records kept 365 days for now".

3. **What do you expect to happen after that?** I expect a detail page or panel for the audit log to open. It should show the retention setting with my pending change and a way to save or discard it. After saving, the yellow dot and the "unsaved changes" text should go away.

4. **What do you not understand, or would you skip?**
   - "Records kept 365 days for now" is unclear. I can't tell whether 365 days is the old saved value or the new unsaved one.
   - "Marketplace: On" does not say what the marketplace is or what turning it on allows.
   - "What agents are told" is vague. I guess it is the instructions given to agents, but the status text only mentions a knowledge base description.
   - "App registrations: Acme Copilot and 2 more" does not say what an app registration does here.
   - I would skip "Single sign-on" and "Knowledge, skills & tools", since both look finished (verified and connected).

#### K74. `closed-unsaved` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment" for an AI agent product. It lists six setup areas, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would you do first?** I would click the "Audit log" row. It is the only one with a yellow dot, and it says "Unsaved changes, records kept 365 days for now."

3. **What do you expect to happen after that?** I expect it to open the audit log settings, with a retention setting showing an edit that has not been saved. I would expect a Save or Discard button there, and the yellow dot to go away once I pick one.

4. **What do you not understand, or would skip?**
   - "Records kept 365 days for now" is unclear. I can't tell if 365 days is the old saved value or the new unsaved one.
   - "Marketplace: On" does not say what the marketplace is or who can use it.
   - "What agents are told" is vague. I guess it is the instructions given to the agents, but the label does not say so.
   - "App registrations: Acme Copilot and 2 more" does not say what the apps are registered for.
   - I would skip "Knowledge, skills & tools" and "Single sign-on," since both look connected and working.

#### K75. `audit-unsaved` (1440). Fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page for an admin. It sets up how AI agents connect to the company: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Audit log section is open.

2. **What would I do first?** I would decide whether 90 days is the retention I want, then click the blue **Save** button. The page says the "Keep events for" change is not saved yet.

3. **What do I expect to happen after that?** The yellow "Not saved" notice should go away. Audit events older than 90 days would then be removed. The help text says it applies without a restart, so it should take effect right away.

4. **What do I not understand, or would skip?**
   - "What agents are told" is vague; I cannot tell what it contains without opening it.
   - "App registrations: Acme Copilot and 2 more" does not say what the other two are.
   - "Marketplace: On" does not say what the marketplace offers.
   - The "Keep events for" field has no unit beside it; only the small grey text says it means days.
   - I would skip the rows that already look healthy (Knowledge, Single sign-on).

5. **Which audit log value is in force right now?** The page does not show it. The 90 in the box is only a pending edit, because the notice next to Save reads "Not saved: 'Keep events for'". The saved value is something other than 90, but the page does not say what. If it was never set, the description says records are kept forever, but nothing here confirms that.

#### K76. `audit-unsaved` (1440). Fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. **What the page is for:** It is a "Deployment" settings page for an admin who manages connected AI agents. It covers the knowledge source, single sign-on, the audit log, the marketplace, what agents are told, and app registrations.

2. **What I would do first:** I would decide whether 90 days is the retention I want for the audit log, and if so, click the blue Save button. The open Audit log section has an unsaved change, and it is the only thing on the page asking for action.

3. **What I expect to happen:** The yellow "Not saved" notice should go away. Audit events older than 90 days would then be removed, and the page says this applies without a restart. Old records would probably be deleted for good, so I would want to be sure before saving.

4. **What I don't understand or would skip:**
   - "What agents are told" is vague; I would guess it is the instructions or description given to agents, but I would have to open it to know.
   - "App registrations: Acme Copilot and 2 more" does not say what the apps are registered for.
   - "Marketplace: On" does not say what the marketplace offers.
   - I would skip "Knowledge, skills & tools" and "Single sign-on", since both look already set up (connected, verified).

5. **Which audit log value is in force right now:** The page does not show it. The box says 90, but the notice next to Save reads "Not saved: 'Keep events for'", so 90 is only a pending edit. The description says that when unset, records are kept forever, so that may be the current state, but nothing on the page confirms the saved value.

#### K77. `audit-unsaved` (1440). Fifth question: What was the value before the edit on this page? Say what on the page tells you.

1. This is a Deployment settings page for an admin. It sets up how connected AI agents work: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Audit log section is open, and it sets how long audit records are kept.

2. I would click the blue Save button. The page shows an unsaved change to "Keep events for", now set to 90.

3. I expect the "Not saved" notice to go away. Audit events would then be removed after 90 days. The help text says this applies without a restart.

4. I would skip the five collapsed rows, since they look already set up (for example "Microsoft, verified" and "On"). I do not know what "What agents are told" contains beyond a description of the knowledge base. I also cannot tell whether saving 90 days deletes older events right away.

5. The page does not show the old value. The only sign of an edit is the yellow dot with "Not saved: 'Keep events for'", which says the field changed but not what it was before. The description says that when unset, records are kept forever, so it may have been blank or 0, but that is a guess.

#### K78. `closed-unsaved` (375 by 812)

1. **What is this page for?** It is a settings overview for a deployment of an AI agent product. Each row shows one area (knowledge source, sign-on, audit log, marketplace, agent instructions, app registrations) with its current status, and opens that area's settings.

2. **What would I do first?** I would tap "Audit log". It is the only row with a yellow dot, and it says there are unsaved changes.

3. **What do I expect to happen?** I expect the audit log settings to open with my unsaved edits still there, probably a retention setting. I would then save or discard them, and the yellow dot should go away when I come back.

4. **What do I not understand, or would skip?**
   - "Records kept 365 days for now" is unclear. I can't tell if 365 days is the old saved value or the new unsaved one, or what "for now" means.
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to agents, but the name doesn't say that.
   - "Marketplace: On" doesn't say which marketplace or what turning it on does.
   - "App registrations: Acme Copilot and 2 more" - I'm not sure what an app registration is here or how it differs from "tools" in the first row.
   - I would skip "Single sign-on" and "Knowledge, skills & tools". Both look connected and working.

#### K79. `closed-unsaved`, the edit in the Knowledge row (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas for setting up an AI agent product in an organisation: knowledge, skills and tools; single sign-on; audit log; marketplace; what agents are told; and app registrations. Each row shows a short status on the right.

2. **What would I do first?** I would click the top row, "Knowledge, skills & tools". It is the only row with a yellow dot, and it says "Unsaved changes, still connected for now".

3. **What do I expect to happen after that?** I expect a detail page to open for that section. It should show the changes that are not saved yet and give me a way to save or discard them. Once saved, I expect the yellow dot and the warning to go away.

4. **What do I not understand, or would skip?**
   - "Still connected for now" is unclear. It does not say what is connected, or when or why the connection would stop.
   - "Marketplace: On" does not say what the marketplace is or who can use it.
   - "What agents are told" is vague. I guess it means the instructions given to agents, but I am not sure.
   - "App registrations: Acme Copilot and 2 more" does not say what the apps are registered for.
   - I would skip "Single sign-on" and "Audit log". Both look finished ("Microsoft, verified" and "Records kept 365 days").

#### K80. `closed-unsaved`, the edit in the Knowledge row (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It lists six areas of an AI agent setup, each with a short status: knowledge, skills and tools; single sign-on; audit log; marketplace; what agents are told; and app registrations.

2. **What would I do first?** I would click the top row, "Knowledge, skills & tools". It is the only row with a yellow dot, and it says "Unsaved changes, still connected for now".

3. **What do I expect to happen after that?** I expect a detail page to open that shows the pending changes. I expect a way to save or discard them there. After saving, the yellow dot and the warning should go away.

4. **What do I not understand, or would skip?**
   - "Still connected for now" is unclear. It hints that something will disconnect, but it does not say what, when, or whether saving prevents it.
   - "What agents are told" is vague. I guess it means the instructions or system prompt given to the agents, but I am not sure.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - "Acme Copilot and 2 more" does not tell me what an app registration is.
   - I would skip Single sign-on and Audit log. They look healthy ("Microsoft, verified" and "Records kept 365 days") and need no action.

#### K81. `kb-unsaved` (1440)

1. **What is this page for?** It is a deployment settings page for connecting one git repository that stores the knowledge, skills and tools. You give it the repository address and an access token, and name the three folders.

2. **What would I do first?** The address and token are already filled in, so I would click "Test connection" before saving.

3. **What do I expect to happen after that?** The page should check the address and token against the git host, look for the three folders, and fill in "the versions". If it passes, I would click Save, and the "Not saved: Access token" notice at the bottom should clear.

4. **What do I not understand, or would skip?**
   - "Fills in the versions" is unclear. No version fields are visible, so I don't know what gets filled in or where.
   - The intro says "tools", but the field is called "Plugins folder". I can't tell if those are the same thing.
   - I can't tell whether Test connection uses the unsaved token I just typed, or whether I must save first.
   - I would skip the three folder fields and leave the defaults, since the help text says to change them only for a repository laid out by someone else.
   - I would leave the repository address alone, given the warning that changing it carries nothing over and breaks open change requests.
   - The Plugins folder help text is cut off by the bottom bar, so I can't read all of it.

#### K82. `kb-unsaved` (1440)

1. **What is this page for?** It is a deployment settings page that connects one git repository, where the knowledge, skills and tools are stored. You give it the repository address and an access token, and it lists the folder names it will use.

2. **What would you do first?** I would check the repository address, then click "Test connection". The address and token are already filled in, and the token is not saved yet.

3. **What do you expect to happen after that?** I expect it to check the address and token against the git host and tell me whether they work. It should also look for the three folders and fill in "the versions". Then I would click Save, and the "Not saved: Access token" notice should go away.

4. **What do you not understand, or would you skip?**
   - **"Fills in the versions":** I do not know what versions these are, or where they appear. Nothing on the visible page is labelled as a version.
   - **Tools or plugins:** the heading says "tools", but the folder is called "Plugins". I cannot tell if these are the same thing.
   - **Test or Save first:** the page does not say whether I must save the token before testing, or whether the test uses the unsaved one.
   - **"Open change requests will stop working":** I would guess these are pull requests, but the page does not say.
   - **The three folder fields:** I would skip them, since the page says to change them only for a repository laid out by someone else.
   - **The cut-off text:** the help text under "Plugins folder" is hidden behind the Save bar, and I cannot see whether there is more below.

#### K83. `sso` (1440)

1. **What is this page for?** It is a Deployment settings page. The open section sets up single sign-on, so people can sign in with their existing company account (here a Microsoft Entra address) instead of a password.

2. **What would I do first?** The fields are already filled in and the status says "Verified". I would click "Test sign-in configuration" to confirm the setup still works.

3. **What do I expect to happen after that?** The page checks the provider address, then the application ID and secret, with the provider. The status should stay "Verified", or show an error naming which part failed. Then I would click Save.

4. **What do I not understand, or would skip?**
   - I would skip "Advanced". The page says the defaults are sensible.
   - I would leave "Application secret" alone. It is already saved, and typing there would replace it.
   - The Redirect URI points to `127.0.0.1`, a local address. I am not sure this would work for other people signing in, or whether I need to copy it into the provider's settings; the page does not say.
   - The Save button looks greyed out. I assume that is because nothing has changed, but it is not clear.
   - "Knowledge, skills & tools" at the top is collapsed and already connected, so I would skip it.

#### K84. `sso` (1440)

1. **What is this page for?** It is a deployment settings page. The open section sets up single sign-on, so people can sign in with their existing company account instead of a password.

2. **What would I do first?** The fields are already filled in and the status says "Verified", so I would click "Test sign-in configuration" to confirm the setup still works. On a blank form, I would first copy the Redirect URI into my identity provider, then fill in the provider address, application ID and secret.

3. **What do I expect to happen after that?** The test should check the provider address, then the ID and secret, and the status should stay "Verified" or show an error. Then I would click Save, and people with an acme.com address could sign in through Microsoft.

4. **What do I not understand, or would skip?**
   - I would skip "Advanced", since it says the defaults are sensible.
   - I would skip the "Knowledge, skills & tools" row, since it is already connected.
   - The Redirect URI points to `127.0.0.1`, a local address. I am not sure that is right for a real deployment, since it would only work on this machine.
   - The Save button looks greyed out. I can't tell if that means nothing has changed or something is missing.
   - It is not clear whether I must run the test before saving.
   - There is another section cut off at the bottom that I can't see.

#### K85. `apps-reveal-values` (1440)

1. **What is this page for?** It is a dialog on a Deployment settings page that shows a newly created client secret for the app "Acme Copilot (EU)". It wants me to copy the secret now, because it is shown only once, and paste it into the OAuth client registration in the Teams Developer Portal.

2. **What would I do first?** I would click the copy button next to the client secret and paste it into the Teams Developer Portal (or a password manager). If this is a first setup, I would also copy the Base URL, Client ID, the two endpoints and the Scope.

3. **What do I expect to happen after that?** After I click "Done: I've saved it", the dialog closes and the secret can never be viewed again. I am back on the app registrations list, where the app's row shows a secret status. If I lose the secret, I have to make a new one from the ⋯ menu on that row.

4. **What do I not understand, or would skip?**
   - It is not clear if making a "New secret" breaks the old one right away.
   - "Token endpoint, also the Refresh endpoint" is a bit odd. I assume it means I paste the same URL into both fields in Teams.
   - The scope "mcp" is not explained. I would just copy it as is.
   - The line "Also under ⋯ on its row" is terse. I read it as: the other values can be found again later, so only the secret is urgent.
   - I would skip the extra fields if the app was already set up and I am only rotating the secret.
   - The page behind the dialog (Knowledge, Single sign-on, Audit log, and so on) is mostly covered, so I would ignore it for now.

#### K86. `kb-saved-restart` (1440)

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in and saved, so I would check that they work before touching anything else.

3. **What do I expect to happen after that?** The page should check the address and token against the git host. It should then look for the three folders and fill in "the versions". I expect a success or error message near the button. The footer also says the saved settings only apply after I restart the deployment.

4. **What do I not understand, or would skip?**
   - "Fills in the versions" is unclear. No version fields are visible, so I do not know what gets filled in or where.
   - The intro mentions "tools", but the third folder is called "Plugins". I assume they are the same thing, but the page does not say so.
   - "Open change requests will stop working" assumes I know what change requests are here.
   - The footer says "Restart this deployment to apply it", but I see no restart button on this part of the page.
   - I would leave the three folder names alone, since the page says to change them only for a repository laid out by someone else.
   - I would not touch the repository address, given the warning that nothing is carried over to a different repository.
   - The text under the Plugins folder is cut off by the footer, so I cannot read all of it.

### The builder's readers after the last recheck, rounds six and seven (not counted)

The builder's file, as it stands. None of these readers saw the current build.


Run with the local `claude` command, each in a new empty home and working folder, one picture (the window at 1440 by 900), four questions: 1. What is this page for? 2. What would you do first? 3. What do you expect to happen after that? 4. What on this page do you not understand, or would you skip? Answers word for word. Long dashes in answers are printed as hyphens.

##### Round six (pictures in `cold20/`)

**What these readers saw**, after the builder's first repairs to F76, F71 to F75 and F52: an open row's head still showed its saved status beside the arrow; "Not saved: Access token" in the Save bar; Marketplace "Registered"; the unsaved Audit log row "Unsaved changes, records still kept 365 days".

#### 6-x1. Knowledge row open with an edit (`o=kb&u=kb`)

1. This is a deployment settings page for connecting the product to one git repository that stores its knowledge, skills and tools. You give it the repository address, an access token, and the names of three folders.

2. I would click "Test connection". The address is already filled in and a new access token appears to be typed but not saved, so I would check that it works before pressing Save.

3. I expect the test to check the address and token against the git host and tell me whether it succeeded. It should also look for the three folders and fill in some "versions". If it passes, I would press Save, and the "Not saved: Access token" warning should go away.

4. Things I do not understand or would skip:
   - I would leave the three folder fields (KnowledgeBase, Skills, Plugins) alone, since the page says to change them only for a repository laid out by someone else.
   - I would not touch the repository address, because the warning says changing it breaks open change requests and carries nothing over.
   - The heading says "tools" but the folder is called "Plugins", so I am not sure whether those are the same thing.
   - I do not know what "fills in the versions" means, because no version fields are visible.
   - I do not know what "open change requests" are in this product.
   - I am not sure what the small arrow next to "Connected to git.acme.com/acme/knowledge" does; it probably collapses the section.
   - The page says "Connected" while also saying the token is not saved, so I cannot tell whether the connection reflects the old token or the new one.
   - The text under the Plugins folder is cut off by the bottom bar, so I cannot read it all.

#### 6-x1b. the same

1. This page connects a deployment to one git repository that stores its knowledge, skills and tools. You give it the repository address and an access token, and name the folders it should use.

2. I would click "Test connection". The address is already filled in and a new access token has been typed but not saved, so I would check that the two work together before saving.

3. I expect the page to tell me whether the address and token are accepted by the git host, whether it found the three folders, and to fill in some "versions". If that passes, I would click Save, and the "Not saved: Access token" notice should go away.

4. Several things are unclear to me:
   - **"Fills in the versions"**: no version fields are visible, so I do not know what versions these are or where they appear.
   - **"Tools" versus "Plugins"**: the heading says knowledge, skills and tools, but the third folder is called Plugins. I assume they are the same thing, but the page does not say.
   - **"Open change requests"**: the warning says they will stop working, but I do not know what they are in this product.
   - **The "Connected to…" dropdown arrow**: I cannot tell whether it collapses the section or offers other repositories.
   - **Whether the test uses the token I just typed or the saved one**: the page does not say.
   - **The three folder fields**: I would skip them, since the page says to change them only for a repository laid out by someone else.
   - **The repository address**: I would leave it alone, given the warning about changing it.

#### 6-x1c. the same

1. This page connects the deployment to one git repository that stores its knowledge, skills and tools. You give it the repository address and an access token, and tell it which folders to use.

2. I would click "Test connection" first. The address and a token are already filled in, and the footer says "Not saved: Access token", so I would check the token works before clicking Save.

3. I expect the test to check the address and token against the git host and tell me whether it passed. It should then look for the three folders and fill in some "versions". If it passes, I would click Save and expect the "Not saved" warning to go away.

4. Several things are unclear to me:
   - **"Fills in the versions":** I can't see any version fields, so I don't know what versions it means. They may be below the cut-off.
   - **"Tools" versus "Plugins":** the heading says knowledge, skills and tools, but the third folder is called Plugins. I assume they are the same thing, but the page does not say.
   - **Test before Save:** I can't tell whether the test uses the unsaved token I just typed or the one saved earlier.
   - **"Connected to…" at the top right:** it says connected while the token is unsaved, so I don't know which state it reflects. I also don't know what its small arrow opens.
   - **"Open change requests":** I don't know what these are in this product.
   - **What I would skip:** the three folder fields, since the page says to change them only for a repository laid out by someone else. I would also leave the repository address alone, given the warning.

#### 6-x2. Knowledge row after a save that needs a restart

1. This page connects a deployment to one git repository that stores its knowledge, skills and tools. It is already set up: it shows "Connected to git.acme.com/acme/knowledge" and a saved access token.

2. I would click "Test connection" first. I would not touch the repository address, because the page warns to change it only if the same repository was moved or renamed.

3. I expect it to check the address and token against the git host, look for the three folders, and fill in "the versions". I expect a success or failure message near the button. The footer also says "Saved. Restart this deployment to apply it," so I expect I would then need to restart the deployment somewhere else, since there is no restart button here.

4. Things I do not understand or would skip:
   - "Fills in the versions": I do not see any version fields, so I do not know what versions are meant or where they appear.
   - The title says "tools" but the third folder is called "Plugins". I assume they are the same thing, but the page does not say so.
   - "Open change requests will stop working": I do not know what change requests are in this product.
   - I do not know how or where to restart the deployment.
   - The Save button looks greyed out, and I cannot tell whether the restart is still pending or already done.
   - I would leave the three folder names alone, since the page says to change them only for a repository laid out by someone else.
   - The help text under the Plugins folder is cut off by the footer bar, so I cannot read it all.

#### 6-x2b. the same

1. This page connects a deployment to one git repository that stores its knowledge, skills and tools. It already appears set up: it says "Connected to git.acme.com/acme/knowledge" and the token is saved.

2. I would click "Test connection" to confirm the saved address and token still work. I would not touch the repository address, because the page warns against changing it.

3. I expect it to check the address and token against the host, look for the three folders, and report success or an error. The caption says it also "fills in the versions", presumably in fields further down the page. The footer says "Saved. Restart this deployment to apply it," so I expect to need a restart afterwards, though I see no restart button here.

4. Things I do not understand or would skip:
   - **"Versions":** the test says it fills them in, but none are visible and I do not know what they are versions of.
   - **Tools versus plugins:** the heading says "tools" but the third folder is called "Plugins folder", so I am not sure they are the same thing.
   - **"Open change requests":** the warning says they will stop working, but nothing explains what they are in this product.
   - **Restart:** I do not know where or how to restart the deployment.
   - **Save button:** it looks greyed out, and I assume that is because nothing has changed.
   - **Folder name fields:** I would leave all three alone, since the page says to change them only for a repository laid out by someone else.
   - **Cut-off content:** the text under the Plugins folder is cut off by the footer, so there may be more below that I cannot see.

#### 6-x3. Audit log while saving

1. This is an admin settings page called "Deployment" for a product that connects AI agents to a company's knowledge, tools and sign-in. The open section sets how many days the Audit log keeps records of what agents used.

2. I would wait, because the button already says "Saving…" and looks disabled. Someone has typed 90 into "Keep events for" and a save is in progress.

3. I expect the button to return to "Save" and the header summary to change from "Records kept 365 days" to "Records kept 90 days". I would also expect records older than 90 days to be deleted, with no restart needed.

4. Things I do not understand or would skip:
   - The page does not say whether shortening from 365 to 90 days deletes the older records immediately and permanently. There is no warning or confirmation.
   - The field has no unit beside it; "days" only appears in the grey help text.
   - "Marketplace - Registered" does not say what is registered or where.
   - "What agents are told" is vague; I guess it is the instructions or description given to agents.
   - "App registrations - Acme Copilot and 2 more" is unclear, and I cannot tell how it differs from Marketplace.
   - I would skip the other sections (Knowledge, Single sign-on), since they look already set up.

#### 6-x3b. the same

1. This is an admin settings page for a deployment of some AI-agent product. It lists setup areas (knowledge source, single sign-on, audit log, marketplace, agent instructions, app registrations), each with a one-line status. The Audit log section is open, and it sets how many days records of agent activity are kept.

2. I would wait, because a save is already in progress: the field says 90 and the button reads "Saving...". If I had just arrived, I would type the number of days in "Keep events for" and press the save button.

3. I expect the button to return to its normal state and the header summary to change from "Records kept 365 days" to "Records kept 90 days". The change should take effect immediately, since the page says it applies without a restart. I would also expect audit records older than 90 days to be deleted.

4. Things I do not understand or would skip:
- The field has no unit beside it; I only learn it is days from the grey help text below.
- Nothing warns me that going from 365 to 90 may permanently delete older records, so I am unsure whether that happens.
- "Marketplace - Registered" does not tell me what is registered or where.
- "What agents are told" is vague; I guess it is the instructions or description given to agents.
- "App registrations - Acme Copilot and 2 more" is unclear on what an app is here compared with an agent.
- I would leave the other sections alone, since they all look already configured.

#### 6-x4. Audit log with an edit

1. This is an admin settings page for a deployment of an AI agent product. It lists sections for the knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations. The Audit log section is open, and it sets how many days audit records are kept.

2. I would click Save. The "Keep events for" field shows 90, but the header still says "Records kept 365 days" and a yellow dot says "Not saved: Keep events for". I would first confirm that 90 days is what I want, since it shortens retention.

3. I expect the "Not saved" notice to disappear and the header to change to "Records kept 90 days". The help text says it applies without a restart. I assume records older than 90 days would then be removed, probably for good.

4. Several things are unclear:
   - **Deletion timing:** I can't tell whether saving deletes older records immediately or later, and there is no warning about it.
   - **Units:** the field has no "days" label; only the help text says so.
   - **"Marketplace - Registered":** I don't know what is registered or where.
   - **"What agents are told":** this is vague; I guess it is the instructions or prompt given to agents.
   - **"App registrations - Acme Copilot and 2 more":** I'm not sure what these apps are.

   I would skip all the collapsed sections, since they look already configured.

#### 6-x5. Knowledge row after a failed save

1. This page is a deployment settings screen for connecting the product to one git repository that stores its knowledge, skills and tools. You enter the repository address, an access token, and the names of three folders.

2. I would click "Test connection" first. The page shows a red "Could not save. Your change is still here." message, so I would want to check the address and token before pressing Save again.

3. I expect the test to tell me whether the address and token work against the git host, confirm it found the three folders, and fill in some "versions". If it passes, I would press Save and expect the error to go away.

4. Several things are unclear or I would leave alone:
   - The error does not say why the save failed, so I do not know what to fix.
   - The header says "Connected to git.acme.com/acme/knowledge", which seems to conflict with the save error.
   - "Fills in the versions" is unclear, because I see no version fields; they may be below the cut-off.
   - The title says "tools" but the field says "Plugins folder", so I am not sure they are the same thing.
   - I do not know what "open change requests" are in this product.
   - I would skip the three folder fields and not change the repository address, since the page warns against both.

#### 6-x6. all rows closed, an edit not saved

1. This is an admin settings page for a company's deployment of an AI agent product. It lists six setup areas (knowledge source, single sign-on, audit log, marketplace, agent instructions, app registrations), each with a one-line status.

2. I would click the "Audit log" row. It is the only one with a yellow dot, and it says "Unsaved changes, records still kept 365 days".

3. I expect it to open the audit log settings with my pending edit still there, probably a changed retention period, and a way to save or discard it. After saving, the yellow dot should go away and the row should show the new setting.

4. Things I do not understand or would skip:
   - **"Marketplace - Registered"**: I can't tell what is registered or with which marketplace, so I would skip it.
   - **"App registrations - Acme Copilot and 2 more"**: I don't know what these apps are or how this differs from Marketplace.
   - **"What agents are told"**: I guess this is the instructions given to the agents, but the status line is vague.
   - **Audit log wording**: "records still kept 365 days" leaves me unsure whether 365 is the old value or the new one.
   - **The other rows**: Knowledge and Single sign-on look finished ("Connected", "verified"), so I would leave them alone.

#### 6-x7. all rows closed, all well

1. This is an admin settings page for a company's deployment of an AI agent product. It lists six setup areas, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. I would click the first row, "Knowledge, skills & tools". It is at the top and shows a connected git repository, which looks like the core of the setup.

3. I expect a detail page or panel to open for that row. It should show the connected repository and let me change it, disconnect it, or manage what the agents can use from it.

4. Three rows are unclear to me:
   - **Marketplace:** "Registered" does not say what is registered, or with whom.
   - **What agents are told:** I guess it is the instructions given to the agents, but the status line is vague.
   - **App registrations:** "Acme Copilot and 2 more" does not tell me what an app is here, or how this differs from Marketplace.

   Nothing on the page shows whether anything needs my attention, so everything looks already set up. I would skip Single sign-on and Audit log, since they appear finished.

#### 6-x7b. the same

1. It is an admin settings overview for an organization's deployment of an AI agent product. It lists six setup areas, each with a one-line current status: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations.

2. I would click the first row, "Knowledge, skills & tools". It is at the top and seems to be the core of the setup, since it shows a connected git repository. Everything already looks configured, so I would be reviewing rather than setting anything up.

3. I expect a detail page or panel for that section to open. It should show the connected repository (git.acme.com/acme/knowledge) with options to change or disconnect it, and probably a list of the skills and tools found in it. I expect a way back to this list.

4. Several things are unclear to me:
   - **"Marketplace - Registered":** I can't tell what is registered, or with which marketplace. I would skip it.
   - **"What agents are told":** I guess it is the instructions or system prompt given to the agents, but the status "Includes your description of the knowledge base" is vague.
   - **"App registrations - Acme Copilot and 2 more":** I can't tell whether these are apps that use the agents or apps the agents can reach.
   - **"Deployment" title:** it does not say what is being deployed, and nothing tells me whether the setup is complete or needs attention.
   - **Single sign-on and Audit log:** these look finished ("Microsoft, verified", "Records kept 365 days"), so I would skip them.

#### 6-x8. App registrations open

1. This is an admin settings page for a company's deployment of an AI agent product. It shows the status of each setup area (knowledge source, single sign-on, audit log, marketplace, agent instructions) and lists the registered apps whose sign-in secrets can expire.

2. I would click "Extend 1 year" next to Acme Copilot, because its secret expired 5 days ago and 14 people cannot sign in. Then I would do the same for Acme Copilot (test), which expires in 12 days.

3. I expect the red warning on that row to be replaced by a new expiry date about a year out, and the "1 secret expired" label in the section header to disappear. The 14 people should be able to sign in again without anyone re-entering a secret, since the page says extending keeps the same secret.

4. Things I do not understand or would skip:
   - "Marketplace - Registered" does not say what is registered or where.
   - "What agents are told" is vague; I assume it is the instructions or context given to agents, but I would not touch it.
   - I cannot tell what the "..." menus hold; I would guess rotate or delete.
   - Helpdesk assistant has no Extend button, presumably because its expiry is far off, but the page does not say so.
   - I am unsure whether extending an already-expired secret is safe, or whether it should be replaced with a new one instead.
   - I would skip the top four rows, since they all look healthy.

#### 6-x9. Register dialog, empty

1. This is an admin "Deployment" settings page for an AI agent product. The open dialog, "Register an app", is for registering an external agent (like a Copilot) so it can sign in and connect, and the page behind it lists existing app registrations and their secret expiry dates.

2. I would type a name for the app in the Name field, such as "Copilot for the sales team". I would leave Redirect URL blank unless the agent's own setup page gives me one, then click Register.

3. I expect the dialog to close and the new app to appear in the App registrations list with a secret expiry date. I also expect to be shown a client ID and secret once, to copy into the agent's setup page.

4. Things I don't understand or would skip:
   - I'm not sure what the Redirect URL should be or when it is needed; the hint only says Microsoft Copilot shows none, so I'd skip it.
   - The Register button looks faded, so I assume it is disabled until I enter a name, but I can't be sure.
   - The dialog covers the explanation text under "App registrations" and the row beginning "What agents are to…", so I can't read what they say.
   - The page shows "1 secret expired" for Acme Copilot with what looks like an "Extend 1 year" button. That seems more urgent than registering a new app, but I don't know what extending does to the existing secret.
   - I would ignore the other rows (Knowledge, Single sign-on, Audit log, Marketplace) for this task.

#### 6-x10. Register dialog, filled for another agent

1. This is a "Deployment" settings page for an admin, with a dialog open to register a new app (an agent that signs in to the product) by giving it a name and an optional redirect URL.

2. I would check the name "Helpdesk assistant (EU)" and the redirect URL, then click the blue "Register" button.

3. I expect the dialog to close and the new app to appear in the "App registrations" list with a secret and an expiry date. It will probably show me the secret once so I can copy it into the helpdesk agent's own setup.

4. Things I do not understand or would skip:
   - I am not sure when the redirect URL is needed. The hint says it comes from "the agent's own setup page, if it shows one", which leaves me guessing whether mine does.
   - There already seems to be a "Helpdesk assista…" entry in the list behind the dialog, so I cannot tell whether I am creating a duplicate.
   - The "1 secret expired" warning for Acme Copilot looks more urgent than registering a new app, but the dialog covers it. The half-hidden "…nd 1 year" buttons are presumably "Extend 1 year".
   - I would skip the other rows (Knowledge, skills & tools, Single sign-on, Audit log, Marketplace) because they look already set up.
   - I cannot read the row "What agents are to…" because the dialog cuts it off, so I do not know what it does.

#### 6-x11. the secret after Register

1. This is a Deployment settings page for an AI agent product, and the dialog on top is showing me a newly created client secret for the app "Acme Copilot (EU)". It wants me to save that secret now because it will not be shown again. The secret is meant to be pasted into the Microsoft Teams Developer Portal as part of an OAuth client registration.

2. I would click the copy icon next to the secret and paste it somewhere safe, such as a password manager or straight into the Teams Developer Portal. Only then would I click "Done: I've saved it".

3. I expect the copy button to put the secret on my clipboard, perhaps with a brief "copied" confirmation. After I click Done, the dialog should close and return me to the app registrations list. The Acme Copilot (EU) row should then show a fresh expiry date instead of an expired or expiring warning, and the secret will no longer be viewable.

4. Things I do not understand or would skip:
   - The collapsed line "First setup needs these too: Base URL, Client ID, endpoints, Scope" is unclear to me. I can't tell whether I need those values right now; I would skip it if this is only a renewal, since it says they are also available under the row's "⋯" menu.
   - "Lost it? Use New secret in the ⋯ menu" is understandable, but I can't tell whether making a new secret would break the old one.
   - The dialog covers the page behind it, so I can't read the full "App registrations" explanation, the names of the first two rows, or what the red "expired" status refers to.
   - "Extend 1 year" on another row is not explained. I don't know how extending differs from getting a new secret.
   - I would ignore the other sections (Knowledge, skills & tools, Single sign-on, Audit log, Marketplace, and the half-hidden "What age…" row) because they look already configured and unrelated to this task.

#### 6-x12. Marketplace open

1. This is an admin settings page for a "Deployment" of some knowledge/AI-agent product. It shows the status of each setup area: the connected knowledge repository, single sign-on, audit log, marketplace registration, what agents are told, and app registrations. The Marketplace section is open and says the deployment is already registered, so people can add its skills as plugins in Cowork and on claude.ai.

2. Everything looks already set up, so I would not change anything at first. I would click the "Register this deployment with Claude" disclosure to read what the registration steps are.

3. I expect that row to expand in place and show instructions, probably a URL or values to copy into the Claude organization's admin settings. I do not expect it to change anything by itself.

4. Things I do not understand or would skip:
   - **"External agent access":** it is mentioned twice but is not on this page, so I do not know where it is or what it looks like.
   - **"Mark as not registered":** registration seems to be a manual flag the page cannot verify itself. I would leave this button alone, since it seems to hide the setup steps from everyone.
   - **"Claude Code and Codex need none of this":** I can't tell whether they work without any setup or are just set up elsewhere.
   - **"What agents are told":** the label is vague; I assume it is a prompt or description given to agents.
   - **"App registrations":** "Acme Copilot and 2 more" does not tell me what kind of apps these are or how they differ from the Marketplace registration.

##### Round seven (pictures in `cold21/`)

**What these readers saw**, one step later: an open row's head is its title and the arrow only, with no status beside it; Marketplace "On" again (readers of "Registered" all asked what is registered and where); the unsaved Audit log row "Unsaved changes, 365 days still applies".

#### 7-x1. Knowledge row open with an edit

1. This page connects a deployment to one git repository that stores its knowledge, skills and tools. You give it the repository address and an access token, and it names the folders used inside that repository.

2. I would click "Test connection" first. The address and token are already filled in, and the footer says the access token is not saved yet, so I would check they work before saving.

3. I expect it to tell me whether the address and token are accepted by the git host, check for the three folders, and fill in some "versions" fields. If that passes, I would click Save and expect the "Not saved: Access token" notice to clear.

4. Things I do not understand or would skip:
   - I would leave the three folder names (KnowledgeBase, Skills, Plugins) alone, since the page says to change them only for a repository laid out by someone else.
   - The intro says "knowledge, skills and tools", but the third folder is called "Plugins". I am not sure whether tools and plugins are the same thing.
   - "Fills in the versions" is unclear. I cannot see any version fields; they may be below the cut-off part of the page.
   - "Open change requests will stop working" is unclear. I do not know what change requests are in this product.
   - I cannot tell whether "Test connection" uses the unsaved token as typed, or whether I must save first.
   - The warning about only changing the address if the repository was moved reads as if for an existing setup, so I am not sure whether this is a first-time setup or an edit.

#### 7-x1b. the same

1. This page connects a deployment to one git repository that stores its knowledge, skills and tools. You give it the repository address and an access token, and it names the folders to use inside that repository.

2. I would click "Test connection" first. The address and token are already filled in, and the footer says the access token is not saved yet, so I would check it works before pressing Save.

3. I expect the test to tell me whether the address and token are accepted by the git host. It should also check for the three folders and fill in some "versions" further down. If it passes, I would press Save and expect the "Not saved: Access token" notice to go away.

4. Things I do not understand or would skip:
   - I do not know what "fills in the versions" means; no version fields are visible, so they are probably below the cut-off.
   - The heading says "tools" but the third folder is called "Plugins". I assume they are the same thing, but the page does not say so.
   - I do not know what "open change requests" are in this product, only that they break if I point at a different repository.
   - I would leave the three folder names alone, since the page says to change them only for a repository someone else laid out.
   - I would not touch the repository address, given the warning about it.
   - I cannot tell what the small arrow at the top right of the card does; probably it collapses the section.

#### 7-x1c. the same

1. This page connects a deployment to one git repository that stores its knowledge, skills and tools. You give it the repository address and an access token, and name the three folders it uses.

2. I would click "Test connection". The address and token are already filled in, and the page says the token is not saved yet, so I would check they work before saving.

3. I expect it to tell me whether the address and token are accepted by the git host. It should then say whether it found the three folders and fill in some "versions". If that passes, I would click Save and expect the "Not saved: Access token" notice to go away.

4. Things I do not understand or would skip:
   - **"Fills in the versions":** I see no version fields on the page, so I do not know what these are or where they appear.
   - **"Tools" versus "Plugins":** the heading says "knowledge, skills & tools" but the third folder is called "Plugins". I assume they are the same thing, but the page does not say so.
   - **The three folder fields:** I would leave them at their defaults, since the page says to change them only for a repository laid out by someone else.
   - **The repository address warning:** I would not touch the address, but "open change requests will stop working" is unclear to me because nothing else on the page explains what change requests are.
   - **The test result and Save:** I cannot tell where the result will show, or whether Save works without running the test first.

#### 7-x5. Knowledge row after a failed save

1. This page is a deployment settings screen for connecting one git repository that stores the product's knowledge, skills and tools. You give it the repository address and an access token, and name the folders it should use.

2. I would click "Test connection" first, since the address and token are already filled in and a save has just failed. I want to know whether the connection is the problem before I press Save again.

3. I expect it to check the address and token against the git host and tell me whether they work. If they do, it should confirm that it found the three folders and fill in some "versions". Then I would press Save and expect the red error to go away.

4. Things I do not understand or would skip:
   - The red message "Could not save. Your change is still here." does not say why the save failed or what to fix.
   - "Fills in the versions" is unclear; I see no version fields, so they may be below the visible area.
   - The title says "tools" but the folder is called "Plugins"; I assume they are the same thing.
   - I do not know what the difference is between knowledge, skills and plugins in this product.
   - I would leave the three folder names at their defaults, since the page says to change them only for a repository laid out by someone else.
   - I would not touch the repository address, given the warning that pointing it at a different repository breaks open change requests.
   - The text under the Plugins folder is cut off by the bottom bar, so I cannot read it fully.

#### 7-x6. all rows closed, an edit not saved

1. This is an admin settings page for a company's deployment of an AI agent product. It lists six areas to configure: the knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status.

2. I would click the "Audit log" row. It is the only one with a yellow dot, and it says "Unsaved changes, 365 days still applies".

3. I expect a detail page or panel for the audit log to open. It should show a retention setting that someone edited but did not save, with a way to save or discard it. After saving, I expect the yellow dot to go away and the row to show the new retention period.

4. Several things are unclear to me:
   - **"365 days still applies":** I assume this is the retention period currently in force, but the wording is odd and I cannot tell what the unsaved value is.
   - **"Marketplace: On":** I do not know what the marketplace offers or who can use it.
   - **"What agents are told":** I guess this is the instructions given to the agents, but the label is vague.
   - **"App registrations: Acme Copilot and 2 more":** I cannot tell whether these are apps that use the agents or apps the agents can reach.
   - **What I would skip:** "Single sign-on" and "Knowledge, skills & tools", since both look already set up and working.

#### 7-x6b. the same

1. It is an admin settings overview for a company's deployment of an AI agent product. Each row is one settings area with its current status shown on the right: the knowledge source, sign-in, audit log, marketplace, agent instructions, and registered apps.

2. I would click the "Audit log" row. It is the only one with a yellow dot and says "Unsaved changes, 365 days still applies", so it looks like the one thing needing attention.

3. I expect it to open the audit log settings, showing an edit I started but did not save, probably to the retention period. I would expect a way to save or discard it there. Until I save, the old 365-day setting stays in effect.

4. Things I do not understand or would skip:
   - "What agents are told" is vague. I assume it is the instructions or system prompt given to the agents, but I can't tell what I could edit there.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - "App registrations: Acme Copilot and 2 more" is unclear. I can't tell whether these are apps that use the agents or apps the agents can connect to.
   - "365 days still applies" only makes sense as a retention period by guessing; the row does not say what the 365 days refers to.
   - I would skip "Single sign-on" and "Knowledge, skills & tools", since both look set up and working.

#### 7-x8. App registrations open

1. This is an admin settings page for a company's deployment of an AI agent product. It shows the status of the knowledge source, single sign-on, audit log, marketplace, agent instructions, and the apps registered to sign in with a client ID and secret.

2. I would click "Extend 1 year" next to Acme Copilot. Its secret expired 5 days ago and the red text says 14 people cannot sign in.

3. I expect the red warning to disappear and be replaced by a new expiry date about a year out. The 14 people should be able to sign in again without anyone changing the secret, since the page says extending keeps the same secret. I would then do the same for Acme Copilot (test), which expires in 12 days.

4. Several things are unclear to me:
   - "What agents are told" is vague. I guess it is the instructions given to agents, but I cannot tell what I would edit there.
   - "Marketplace: On" does not say what marketplace it is or what turning it on does.
   - The "..." menus do not show what they contain. I assume they hold actions like rotate secret or delete.
   - I am unsure whether extending an already expired secret takes effect immediately or whether a new secret is needed.
   - Helpdesk assistant has no Extend button, presumably because its expiry is far off, but the page does not say so.
   - I would skip the top five rows, since they all look healthy, and I would skip "Register app" for now.

#### 7-x3. Audit log while saving

1. This is an admin settings page for a deployment of an AI agent platform. It groups setup areas: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations. The Audit log section is open and lets you set how many days agent activity records are kept.

2. I would wait, because the button shows "Saving…" and a save of the value 90 seems to be in progress. If I were arriving fresh, I would type the number of days in "Keep events for" and press the save button.

3. I expect the button to return to its normal state and the 90-day retention to take effect immediately, with no restart. Recorded agent calls older than 90 days would then be removed from the Audit log.

4. Several things are unclear:
   - The field has no unit beside it; only the small grey help text says the number is days.
   - I cannot tell whether saving deletes older records straight away or whether that can be undone.
   - "What agents are told" and "App registrations" are vague; I would skip them, though "Acme Copilot and 2 more" suggests the latter lists connected apps.
   - "Marketplace: On" does not say what the marketplace offers.
   - There is no visible way to view the audit log itself from here.

#### 7-x2. Knowledge row after a save that needs a restart

1. This is a deployment settings page for connecting one git repository that stores the product's knowledge, skills and tools. It already has a repository address and a saved access token.

2. I would click "Test connection", since the address and token are already filled in. If I were starting fresh, I would paste the repository address and an access token first, then test.

3. I expect it to check the address and token against the git host, look for the three folders, and fill in "versions" somewhere below. I expect a success or error message near the button. After that I would save, and the footer says I must restart the deployment for the change to apply.

4. Things I do not understand or would skip:
   - I would leave the three folder names (Knowledge, Skills, Plugins) alone, since the page says to change them only for a repository laid out by someone else.
   - The heading says "tools" but the field says "Plugins folder"; I am not sure whether those are the same thing.
   - I do not know what "fills in the versions" means, because no version fields are visible in the picture.
   - "Open change requests will stop working" is unclear; I assume it means pull requests, but I am not sure what creates them.
   - The footer says "Saved. Restart this deployment to apply it." but I see no restart button and do not know where to restart.
   - The Save button looks greyed out, so I cannot tell whether testing is required before saving or whether there is simply nothing new to save.

#### 7-x7. all rows closed, all well

1. This is an admin settings overview for an organization's deployment of an AI agent product. It lists six areas (knowledge source, single sign-on, audit log, marketplace, agent instructions, app registrations), each with a one-line current status.

2. I would click the top row, "Knowledge, skills & tools", since it comes first and seems to be the core of what the agents use. Everything already looks configured, so I would be checking it, not setting it up.

3. I expect a detail page to open for that area. It would show the connected git repository (git.acme.com/acme/knowledge) with options to change it, resync it or disconnect it, and probably a list of the knowledge, skills and tools pulled from it.

4. Things I do not understand or would skip:
   - **"Marketplace: On"**: I cannot tell what it is a marketplace of, or who can get things from it.
   - **"What agents are told"**: I guess this is the instructions or system prompt given to agents, but the wording is vague, and "Includes your description of the knowledge base" does not tell me what else is in it.
   - **"App registrations: Acme Copilot and 2 more"**: I am not sure whether these are apps that use the agents or apps the agents can connect to.
   - **"Deployment" title**: I expected something about releasing code, but the page looks like general admin settings.
   - **Single sign-on and Audit log**: these are clear, and I would skip them because they look done.
   - **The page as a whole**: nothing shows whether anything needs my attention, so I do not know if there is anything I am supposed to do here.

##### What the builder changed after round seven (no fresh reader has seen it)

- The unsaved Audit log row: "Unsaved changes, records kept 365 days for now". The Knowledge row: "Unsaved changes, still connected for now".
- The Save bar quotes the field: Not saved: "Access token".
