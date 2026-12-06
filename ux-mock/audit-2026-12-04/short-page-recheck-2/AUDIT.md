# UX audit, second full recheck: Hexis, the shorter Deployment page with "App registrations" (mock)

**tl;dr:** Not done, 7 of 8, and closer than last time. The page is what the owner chose and its shape holds. The finding that failed row 5 last time (the Marketplace status) is fixed. Row 5 fails again, narrowly, on one state: the open Knowledge row with an edit. Its head, "Unsaved changes, still connected" with the arrow beside it, is listed by all eight readers of that picture, and two of them list two things in it. One change to where an open row says "not saved", one sentence about the restart, and ten reads should clear it. Nothing needs the owner.

**Verdict:** Not done, 7 of 8. Row 5 fails. Rows 1, 2, 3, 4, 6, 7 and 8 pass. The verdict is narrow. Section 1 says exactly what it hangs on, and what it would be under a softer and a stricter reading.

**The one thing:** An admin opens Deployment for one thing at a time, sees on one screen what is set and what needs them, and opens that one row. For this request: see that a secret expired, and extend or replace it.

**The aim:** "A proper interface where an admin can set these registrations up, see when a secret expires, extend it or issue a new one", on "the shorter page": every section a closed row with a title and one status, so the page fits one screen; no line at the top; one line under each registration; "Register app" as one button that opens a dialog (all decided by the owner). **Met?** Yes. Measured: every closed state fits one screen at 1440 by 900, 700 by 900 and 375 by 812, and only one row can be open.

**Keep:**
- Six rows, one status each, one screen. Red only where something is broken, a dot where something waits.
- One row open at a time, with the clicked row kept in view.
- "On", "Microsoft, sign in once to verify", "Unsaved changes, records still kept 365 days", "Default, records kept forever". Each was read right by every reader asked.
- The closed App registrations row naming the app. Every reader of an expired or expiring secret opened that row first.
- Save off until there is an edit, filled and in view while there is one, and its answer beside the button in the same place: "Saved", "Could not save. Your change is still here."
- "Extending keeps the same secret." Every reader of the open row used it.
- The Register dialog, the secret dialogs, "Show client ID and URLs" and both confirms.

**Cut list:** Empty.

**Move list:** Nothing.

**Fix list:**
1. While a row is open, say "not saved" beside Save and name the field. Leave the open row's head on the saved status (F76, with F64 and F72).
2. The restart sentence says who restarts (F71).
3. Then the ten reads in section 12.
4. Small ones, same round if cheap: "On" against "Registered" (F73), the line that ends on "cannot" (F74), "Paste these too" (F75), the redirect field (F52).

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | All 24 readers of the closed page call it an admin settings page with a status per row. With an expired secret, 2 of 2 open App registrations first (H4, H74), and 2 of 2 with a very long name (H14, H84). With a secret that expires soon 2 of 2 (H12, H81). With sign-on unverified 3 of 3 open Single sign-on (H5, H6, H75). With an unsaved edit 4 of 4 open Audit log (H7, H8, H15, H77). Ten of ten readers of the open row press "Extend 1 year" on the right registration. After the job the reader moves to the next registration (H27) or says nothing needs doing (H32, H60). In the busiest state the reader copies the secret first (H29). All match the task map. [Blurred first screen](annotated/squint-closed-1440.png) |
| 2 | Aim met | Pass | Measured: all eight closed states fit one screen (the last row ends at y 405 of 900 at 1440 and 700, at y 517 of 812 at 375; with a very long app name 424, 440 and 550). Today's page is 3.18 screens. Set up, see expiry, extend and new secret are drawn with confirm, waiting, failure and result. No line at the top. One line under each name at 1440 and 700. "Register app" opens a dialog |
| 3 | One reader, one job | Pass | The page renders only for an admin (`DeploymentPage.tsx`, the admin branch). Everything starts behind a closed row. Nothing belongs to another reader |
| 4 | One focus | Pass | Measured at 1440, 700 and 375 by 812: clicking the six heads in order leaves one row open after each click (`stackOpen` 1,1,1,1,1,1), back up the page too, and the clicked head is inside the window each time. No state holds a choice, more than one kind of filled action, or more than one thing to copy outside the two decided value states. The blurred pictures agree ([closed](annotated/squint-closed-1440.png), [open](annotated/squint-apps-open-1440.png), [an edit](annotated/squint-audit-unsaved-1440.png)) |
| 5 | Little to read | **Fail** | Reading load is inside the budget and the cut list is empty. The cold reads fail it, narrowly. Eighty-nine of 91 readers list none or one of the proposal's items. Two list two (H36, H86), both in the open Knowledge row with an edit: whether the old or the new values are in use beside "Unsaved changes, still connected", and what the arrow beside it does. All eight readers of that picture list its head. [Picture](annotated/f76-kb-unsaved-1440.png) |
| 6 | Actions tell the truth | Pass, on the drawn states | Save is off without an edit and filled with one (measured). Readers tell its states apart: saved (H16, H32, H60, H79), saved and waiting for a restart (H17, H80), failed (H33 presses Save again; H37), waiting (H35, H52, H53 wait). Both links open their row (measured). Register is off until a name is typed, both costly menu actions have a named confirm, a refused copy keeps its message (driven). Open findings, none an action that lies: F71, F72, F73 |
| 7 | The edges hold | Pass | No cut text, no sideways scroll, no console error and no control without a name in 185 captures. Empty, error and long names are drawn and hold. Keyboard: six Tab stops in page order, Enter and Space open and close, focus stays on the head with a ring. With the Save bar stuck, no focused control is under it in four states at four window sizes (F68 fixed). Tab stays inside every dialog. One word alone on a line at 375 in the restart note (under F71) |
| 8 | Craft and consistency | Pass | Built like the sibling page, External agent access: 48rem shell, no outer card, the shared row's own classes and arrow. Titles on x 377, statuses end on x 1041, arrows on x 1049 in all six rows; six heads 44px at 1440 and 700, 62px at 375. Save's top is the same in all five Audit log states (y 413 at 1440 and 700, y 522 at 375; F65 fixed). P3 only: F59 |

This is a review rubric, not a usability score or a customer verdict.

**What the verdict hangs on, plainly.** Row 5 is judged by cold reads, counted per reader, as every earlier recheck of this design did: a reader who lists more than one of the proposal's items under question 4 fails the row. Two of 91 do. I fail the row, for the reasons the last recheck gave for one reader in 75, and they are stronger here:

- The rule as applied before fails on such a reader, and here there are two.
- Their two items are not one-reader hints. Of the six readers of that picture at 1440, five cannot tell what the arrow does. Of all eight, three ask whether the old or the new values are in use, and all eight say nothing shows what changed.
- The status they stumble on is this round's wording for F61. A fix must be shown to work before a row passes. It works in Audit log and does not in the Knowledge row.

**The softer reading.** Count the arrow as something a still picture hides: the admin opened that row by clicking that head, so they know what the arrow does. Then H36 and H86 list one item each, no reader lists two, row 5 passes, and the verdict is Ready to show, 8 of 8, with F71 and F72 open at P2. I do not take this reading: no earlier recheck left out an item for that reason, and six readers in a row is a pattern, not noise.

**The stricter readings.** Count "Marketplace: On does not say what the marketplace offers" as the status and not as the title: then every one of the 20 readers of a closed page that shows it lists it, six of them with a second item, and the row fails clearly. I do not take this reading either; the count below says why. Read the bar's literal way (items across all readers), twelve different items are each not understood by someone, eight of them by two readers or more, and the row fails clearly.

This is a judgment. The counts are in the table below, per reader.

**How row 6 was judged.** The mock is static. Clicking Save does nothing, and typing does not turn Save on (measured: typed 90, Save still off, head unchanged). Its states are drawn by address, like every other state of this mock. The earlier rechecks judged a static state on what it draws and says, and I do the same. What clicking leads to is "not reached" and is in the limits.

| Budget (worst state named per line) | Here | Today's page (reference) | Pass at | Fails at |
| --- | --- | --- | --- | --- |
| Reading load, words | Closed page: 1 counted, 36 to 42 words on the page. App registrations open: 20 words of help (50 counted with the list's data; 60 in `long`). Register dialog: 13. Secret dialogs: 34 and 36. "Show client ID and URLs": 55, most of it the decided labels. A Save failure adds 8 words to its row, the restart note 7 | 202 on the first screen, 563 on the page | 40 | more than 60 |
| Sentences of help per open group | 2 in App registrations when something can be extended, 1 otherwise. 0 in the Register dialog (one long label, F52). 2 lines in the secret dialogs | 2 to 9 per section | 1 | 3 |
| Choices before the action | 0 in every state | 0 | 1 | 2 |
| Things to copy in view | 0 on the page. 1 in the secret dialogs. 5 and 6 in the decided states (`values`, `reveal-values`), not counted | 0 | 1 | 3 |
| Kinds of filled action | 0 on the closed page and in App registrations. 1 in a form row with an edit (Save), in the Register dialog and in the secret dialogs. Never 2: one row is open at a time | 1 (Save and continue, 2.8 screens down) | 1 | 2 |
| Outlined actions competing | 2 kinds in App registrations (Extend 1 year, Register app; Retry and Register app in `error`). 2 in the sign-on row (its test button and Save, off) | 1 | 2 | 4 |
| Text sizes | 3 on the closed page (15, 13, 11.5). 4 in the open App registrations row (13, 12.5, 11.5, and 14 for the "⋯" glyph only). 4 where the product's failure banner shows (13.5) | 3 | 4 | 6 |
| Screenfuls | 1.0 closed, at every size. 1.0 with App registrations open at 1440 and 700, 1.16 at 375 by 812. The longest existing row alone: 1.45 at 1440, 1.48 at 700, 2.03 at 375 by 812 (its own length) | 3.18 at 1440, 3.88 at 375 | 1 | more than 1.5 |

Between pass and fail the auditor decides. Two sentences of help in the open section hold, as in every earlier recheck. The existing sections opened alone hold far more than the budget (212 words in Knowledge, skills & tools, 119 to 125 in Single sign-on, 54 to 63 in the other three). That is the product's page as it ships: reported under F60 and not counted. Their length also sets the 1.45 and 2.03 screens.

### Cold reads

Ninety-one fresh reads were run for this recheck, on pictures taken for this recheck, of the current build (`a6764969`). Each reader was a fresh model started with the local `claude` command in a new empty working folder that held only `screen.png`, with a new empty home folder, standard input closed, the two extra-directory variables unset and no MCP servers. Each got the bar's four questions; twelve got a fifth, named in the table. Answers were written outside the readers' folders, and after each run the folder held only `screen.png`. The reader list is `cold-reads/readers.tsv`, the questions are in `cold-reads/prompts/`, and every answer is in Appendix A, word for word. H0 was the trial run of the method; its answer is kept and counted.

The builder's eight reads after the last recheck (W1 to W8) are printed in Appendix A too. They saw this build but for two statuses, so W6, W7 and W8 read wording that is gone. They are tabled after mine and not added to the count.

**How I counted.** Per reader, under question 4 only, and only what the reader did not understand inside the proposal: a row's status, the row frame with its Save, and the App registrations section with its dialogs. An answer to a fifth question is evidence for a finding and is not added to the count. Not counted, as in the earlier rechecks: a closed row or menu the reader would skip; the page behind a dialog; the inside of an existing section; a right guess, also one given with doubt; what only the admin can know (which field they edited, where their own agent keeps a value); why a failure happened; the owner's decisions ("Extend 1 year", also on a secret that already expired; Microsoft's labels and where in Microsoft's portal a value goes; the five values). And the two things the brief sets apart:

- **An existing title.** "Marketplace", "What agents are told", "Knowledge, skills & tools", "Audit log" and "Deployment" are the product's. A reader who cannot tell what such a row is for lists the title (code t). Where the reader cannot read the status's own words, it is the status and it counts.
- **The name "App registrations".** Decided by the owner (code n).

**The Marketplace row, which carried the last verdict.** Its status is now "On". All 20 readers of a closed page that shows it write a line like: "Marketplace: On does not say what the marketplace offers or who can use it." I count that as the title, for three reasons. Asked what each status says, a reader answers "The feature is switched on. No action asked" (H3). On the fresh page, where the status is "Optional, off", four of four readers write the same complaint about the title alone ("Marketplace is vague. I don't know what is being offered, or to whom", H11). So the question does not move with the status. And the last recheck predicted exactly this for a status of "On", and called it the title's. No one says they cannot read "On".

Counted codes: **S** whether the old or the new values are in use beside "Unsaved changes, still connected" (F76). **C** what the arrow beside that status does (F76). **Z** who restarts the deployment, how or when (F71). **T** the head says "Unsaved changes" while the button says "Saving…" (F72). **R** the redirect field (F52). **V** "Paste these too": needed now or later (F75). **O** whether anything is left to do (F48). **A** what "fails" in the closed App registrations status (F46). **N** "On" against "Registered" (F73). **E** whether "Could not load" means something is broken. **Q** where an unsaved edit is saved from. **B** whether the pale Save is waiting for something.

Listed and not counted: **t** an existing title. **n** the name. **w** "Includes your description": what else is included (read right). **k** "forever": should I change it (read right). **e** which field holds the unsaved edit (the admin's own, F64). **b** the pale Save, guessed right. **c** the line that ends on "cannot", read twice and read right (F74). **g** another right guess. **x** existing content, decided, behind a dialog, a closed menu, or why a failure happened.

| Reader | Picture (width) | Purpose and first action | Counted | Listed, not counted |
| --- | --- | --- | --- | --- |
| H0 | `closed-ok` (1440) | Settings with a status per row. Opens the first row | 1: O | t, w, n |
| H1 | `closed-ok` (1440) | Same | 0 | t, w, n |
| H2 | `closed-ok` (1440) | Same | 0 | t, w, n |
| H3 | `closed-ok` (1440), fifth: what each status says | Same. Reads all six right. Marketplace: "The feature is switched on" | 0 | t, n |
| H4 | `closed` (1440) | Opens App registrations: the only red row | 0 | t |
| H5 | `closed-unverified` (1440) | Opens Single sign-on (the dot), expects to sign in once | 1: O | t, n |
| H6 | `closed-unverified` (1440) | Same | 0 | t, w, n |
| H7 | `closed-unsaved` (1440), fifth: which value is in force | Opens Audit log. "365 days. The word still tells me" | 0 | t, w |
| H8 | `closed-unsaved` (1440), fifth: the same | Same answer | 0 | t, w |
| H9 | `closed-fresh` (1440) | Opens What agents are told: "the most useful gap" | 1: O | t, n, k |
| H10 | `closed-fresh` (1440) | Opens the first row, then What agents are told | 1: O | t, n, k |
| H11 | `closed-fresh` (1440) | Opens What agents are told | 1: O | t, n, k |
| H12 | `closed-soon` (1440) | Opens App registrations (the dot) | 0 | t, w |
| H13 | `closed-error` (1440) | Opens App registrations: "Could not load" | 1: E | t, n |
| H14 | `closed-long` (1440) | Opens App registrations | 1: A | t. The long name is hard to read |
| H15 | `closed-unsaved` (1440) | Opens Audit log | 1: Q | t, n |
| H16 | `kb-saved` (1440), fifth: did a change take effect | Presses Test connection. "It looks saved": the green word, Save greyed | 0 | e, x |
| H17 | `kb-saved-restart` (1440), fifth: the same | "Saved, but it has not taken effect yet" | 0 | e, x |
| H18 | `kb-saved-restart` (1440) | Presses Test connection | 1: Z | b, x |
| H19 | `apps-menu` (1440) | Closes the menu, presses Extend 1 year on Acme Copilot | 0 | g, t, x |
| H20 | `apps-menu` (1440), fifth: Extend against New secret | Same. Tells them apart from "Extending keeps the same secret." | 0 | t, x |
| H21 | `apps-other` (1440) | Checks the fields, presses Register | 1: R | Behind the dialog |
| H22 | `apps-other` (1440) | Same | 1: R | Behind the dialog |
| H23 | `apps-open` (1440) | Presses Extend 1 year on Acme Copilot | 0 | c, g, t, x |
| H24 | `apps-open` (1440), fifth: change anything in Copilot | Same. "No", from "Extending keeps the same secret." | 0 | t, x |
| H25 | `apps-register-form` (1440) | Types a name, leaves the redirect field empty | 1: R | g. Behind the dialog |
| H26 | `apps-extend-failed` (1440) | Presses Extend 1 year again | 0 | t, x |
| H27 | `apps-extended` (1440) | Presses Extend 1 year on the test registration | 0 | t, x |
| H28 | `apps-reveal` (1440) | Copies the secret, then Done | 1: V | g, x |
| H29 | `apps-reveal-values` (1440) | Copies the secret, then the five values | 0 | Decided labels. Behind the dialog |
| H30 | `apps-values` (1440) | Copies each value in turn | 0 | Decided labels |
| H31 | `apps-confirm-secret` (1440) | Cancels: the test secret has 12 days left | 0 | t, x |
| H32 | `audit-saved` (1440), fifth: did a change take effect | "Yes": "Saved", Save greyed, "Records kept 90 days" | 0 | t, x |
| H33 | `audit-save-failed` (1440) | Presses Save again | 0 | t, x |
| H34 | `audit-unsaved` (1440) | Checks 90, presses Save. "Records are still kept for 365 days" | 0 | t, n, x |
| H35 | `audit-saving` (1440) | Waits | 1: T | t, n, x |
| H36 | `kb-unsaved` (1440) | Checks the fields, Test connection, then Save | **2: S, C** | e, x |
| H37 | `kb-save-failed` (1440) | Presses Test connection, then Save again | 0 | e, x |
| H38 | `apps-ok` (1440) | Register app, if a new agent is needed | 0 | t, x |
| H39 | `apps-error` (1440) | Presses Retry | 0 | t, x |
| H40 | `apps-empty` (1440) | Nothing needs fixing. Register app only with an agent to add | 0 | t, w |
| H41 | `apps-long` (1440) | Presses Extend 1 year on the long-named one | 0 | t, g, x |
| H42 | `apps-reveal-other` (1440) | Copies the secret. Skips the closed row: "the same as before" | 0 | Where the agent's settings are: the admin's own |
| H43 | `sso-unverified` (1440) | Presses Test sign-in configuration | 1: B | x |
| H44 | `kb-saved-restart` (1440) | Presses Test connection | 1: Z | b, x |
| H45 | `kb-saved-restart` (1440) | Same | 1: Z | b, x |
| H46 | `kb-saved-restart` (1440) | Same | 1: Z | x |
| H47 | `kb-unsaved` (1440) | Checks the fields, Test connection, Save | 1: S | e, x. The arrow: "It may collapse the section" (g) |
| H48 | `kb-unsaved` (1440) | Same | 1: C | e, x |
| H49 | `kb-unsaved` (1440) | Same | 1: C | e, x |
| H50 | `kb-saved` (1440) | Presses Test connection | 0 | b, x |
| H51 | `kb-saved` (1440) | Same | 0 | b, x |
| H52 | `audit-saving` (1440) | Waits | 1: T | t, x |
| H53 | `audit-saving` (1440) | Waits | 1: T | t, n, x |
| H54 | `apps-open` (1440) | Presses Extend 1 year on Acme Copilot | 0 | t, w, g, x |
| H55 | `apps-open` (1440) | Same | 0 | c, t, x |
| H56 | `apps-reveal` (1440) | Copies the secret, then Done | 1: V | x |
| H57 | `apps-reveal` (1440) | Same | 1: V | x |
| H58 | `audit` (1440) | Checks 365; would type and Save | 0 | b, t, n, x |
| H59 | `sso` (1440) | Presses Test sign-in configuration | 0 | b, x |
| H60 | `audit-saved` (1440) | "It already says Saved". Nothing to do | 0 | t, n, x |
| H61 | `apps-confirm-remove` (1440) | Cancels: used two hours ago | 0 | t, x. Behind the dialog |
| H62 | `apps-register-failed` (1440) | Presses Register again | 1: R | x |
| H63 | `marketplace` (1440) | Opens the registration steps to check | 1: N | x |
| H64 | `told` (1440) | Opens the platform message, then Edit description | 0 | t, n, x |
| H65 | `marketplace` (1440) | Opens the registration steps to check | 0 | t, x |
| H66 | `marketplace` (1440) | Same | 0 | x |
| H67 | `marketplace` (1440), fifth: what is on, and how to turn it off | Same. "My best guess is that On really means registered. The page does not say this outright" | 0 | x. The fifth answer is F73's evidence |
| H68 | `fresh-marketplace` (1440) | Opens the registration steps, then Mark as registered | 0 | n, t, x |
| H69 | `apps-other` (1440) | Checks the fields, presses Register | 1: R | Behind the dialog |
| H70 | `apps-menu` (1440) | Presses Extend 1 year on Acme Copilot | 0 | g, t, x |
| H71 | `kb` (1440) | Presses Test connection | 0 | x. Sees no Save (nothing to save) |
| H72 | `apps-registered` (1440) | Presses Extend 1 year on Acme Copilot | 0 | c, t, x |
| H73 | `closed-ok` (375 by 812) | Opens the first row | 0 | t, w, n |
| H74 | `closed` (375 by 812) | Opens App registrations | 0 | t, n |
| H75 | `closed-unverified` (375 by 812) | Opens Single sign-on | 0 | t, n |
| H76 | `closed-fresh` (375 by 812) | Opens the first row, then What agents are told | 0 | t, n, k |
| H77 | `closed-unsaved` (375 by 812), fifth: which value is in force | Opens Audit log. "365 days" | 0 | t |
| H78 | `apps-open` (375 by 812) | Presses Extend 1 year on Acme Copilot | 0 | c, t, x |
| H79 | `kb-saved` (375 by 812), fifth: did a change take effect | "It looks like something was saved": the green word, Save greyed | 0 | e, x |
| H80 | `kb-saved-restart` (375 by 812), fifth: the same | "Saved, but it has not taken effect yet" | 0 | e, x |
| H81 | `closed-soon` (375 by 812) | Opens App registrations (the dot) | 0 | t. The dot: guessed right |
| H82 | `audit-unsaved` (375 by 812) | Checks 90, presses Save | 0 | t, n, x |
| H83 | `closed-error` (375 by 812) | Opens App registrations | 0 | t, w, n. The error gives no reason |
| H84 | `closed-long` (375 by 812) | Opens App registrations | 1: A | t. The long name is hard to read |
| H85 | `kb-unsaved` (1440) | Checks the fields, Test connection, Save | 1: C | e, x |
| H86 | `kb-unsaved` (1440) | Same | **2: S, C** | e, x |
| H87 | `kb-unsaved` (375 by 812) | Same | 0 | e, x |
| H88 | `kb-unsaved` (375 by 812) | Same | 0 | e, x |
| H89 | `kb-saved-restart` (375 by 812) | Presses Test connection | 1: Z | b, x |
| H90 | `audit-unsaved` (1440) | Checks 90, presses Save | 0 | t, x |

Two readers list more than one item: H36 and H86. Thirty-one list one. Fifty-eight list none.

Per item, counted: **C** 5 of the 6 readers of `kb-unsaved` at 1440 (the sixth guessed right); none of the 2 at 375, where the status sits under the title. **S** 3 of the 8 readers of `kb-unsaved`. **Z** 5 of the 5 readers of `kb-saved-restart` who got the four questions only. **T** 3 of 3 readers of `audit-saving`. **R** 5 of 5 readers of the Register dialog. **V** 3 of 3 readers of the secret dialog after Register. **O** 3 of 4 readers of a fresh deployment, and 2 of the 20 readers of a closed page with nothing fresh. **A** 2 of 2 readers of the very long name, none of the 2 readers of `closed`. **N**, **E**, **Q**, **B** one each.

Not counted: **t** all 24 readers of a closed page list "Marketplace" and "What agents are told". **n** 19 of those 24 list "App registrations". **e** all 8 readers of `kb-unsaved`, and the reader of `kb-save-failed`. **b** 8 readers. **c** 4 of the 10 readers of a list that shows the line. **w** 11. **k** 4 of 4 on a fresh deployment.

Counted with **e** added (F64, which the builder left on purpose), seven of the eight readers of `kb-unsaved` list two or more. I keep **e** out, as the last recheck did: within one visit the admin knows what they typed. It is still the first thing all eight write, and the fix for F76 answers it.

**The builder's eight reads** (W1 to W8), tabled the same way and not counted:

| Reader | Picture (width) | Counted | Listed, not counted |
| --- | --- | --- | --- |
| W1 | `closed-ok` (1440) | 1: O | t, n, w. "Microsoft, verified is understandable, but I do not know what was verified" |
| W2 | `closed-ok` (375) | 0 | t, n, w |
| W3 | `closed` (1440) | 0 | t, n, w |
| W4 | `closed-unverified` (1440) | 1: "Only one row has a status dot, so I cannot tell whether the other rows are healthy" | t, n, w |
| W5 | `closed-unverified` (375) | 1: "Sign in once to verify. It is not clear who must sign in or what is being verified" | t, n, w |
| W6 | `closed-unsaved` (1440), earlier wording, fifth: which value | Answers 365 | Wording since changed |
| W7 | `closed-unsaved` (375), earlier wording, fifth: the same | Answers 365 | Wording since changed |
| W8 | `closed-fresh` (1440), earlier wording | "Optional, records kept forever" confused this reader. The status is "Default, ..." now | O. Wording since changed |

What they add: W5 is the one reader of five who still asks who signs in (F69, a hint now). W6 and W7 asked what "365 days" measures; the words "records still kept" answer it, and none of my four readers asks.

**Purpose and first action against the task map.** They match in every state that asks for something. In the two states that ask for nothing: on the healthy page all readers open the first row because it is first. On a fresh deployment three of four open "What agents are told" as "the most useful gap to fill" and one the first row; none calls a row required.

It is a proxy for a first-time reader, not a user test.

### The best version

Repairs, not a redesign. The shape the owner chose is right and is built.

- **As it opens:** six closed rows, a title and one status each, on one screen. As built.
- **One row open at a time**, as built.
- **An open form row:** its head keeps the saved status. What is not saved is said beside Save, with the name of the field: "Access token not saved". After a save the same place says "Saved", or says to restart. A closed row with an edit says "Unsaved changes" and the value that still holds, as built.
- **App registrations open:** as built.
- **Leaves the page:** nothing.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `a6764969`. The mock page `mock-app-reg.html?<query>` on the dev server that was already running. It was not restarted.
- **What the mock is:** the real Deployment page on canned data (every `/api/` call is stubbed), with the new section mounted through the page's own slot. The mock then rearranges the rendered page in the browser into rows. A product version would build the rows into the page.
- **What works in the mock:** the rows open and close for real, by click and by keyboard, one open at a time. The fields inside the existing sections are the real form and take typing.
- **What is static:** the per-section "Save" does nothing when clicked; its saving, saved, restart and failed states are drawn by address. Typing does not change a row's status or its Save; the unsaved state is drawn only by `u=`. The App registrations buttons do nothing; its states are reached by `s=`. The buttons inside the existing sections call stubs and were not judged.
- **Scope:** the proposal is the row frame around all six sections (heads, statuses, opening and closing, the per-section Save, the page with no outer card) and the whole App registrations section with its menu and dialogs. The inside of the five existing sections is the product as it ships; findings only about it are in F60, "existing product, report only", and fail no row.
- **States, 55 and extras:** the closed page in eight states; each existing section open, with an edit, saving, saved, saved with a restart, and failed; a fresh deployment with each row open; both links that name a section; App registrations open in 21 states with every dialog; today's page as the reference. Each at 1440, 700 and 375 by 900; the closed page and twelve open states also at 375 by 812. 185 captures, none failed.
- **Driven:** every row head by click, in order and back, without closing; the same from the end of a long open row; Tab through the closed page; Enter and Space on a head; a head opened by keyboard while another row is open; Tab into an open row and back; typing into Audit log, closing, opening again, reloading; clicking the drawn Save; both links, also with another row asked for; hover; every dialog's first focus, Tab trail and Escape; Register enabling; a copy refused and a copy allowed; Tab through the Knowledge row in four states with the Save bar stuck, at four window sizes; the menu at a short window.
- **Who audited:** a fresh reviewer who did not build the screen and saw none of the builder's notes or pictures. Read: the request and the owner's decisions as given, the two audits being rechecked, the status file with the builder's claims (each checked here), the builder's eight cold-read answers, and the code of the mock, the Deployment page's admin branch, the Marketplace section and the sibling row.
- **Files:** `make-plan.mjs` writes `plan.json` and `plan-phone.json` (the last recheck's plan, with the Knowledge row's save states added). `check-rows.mjs`, `check-apps.mjs`, `check-extra.mjs` and `shots-extra.mjs` are the last recheck's scripts with the path changed and one state added (`measures/rows.json`, `rows-brief.json`, `apps.json`, `apps-brief.txt`, `extra.json`, `boxes.json`). `check-focus.mjs` is new (`measures/focus.json`). `boxes-annot.mjs` and `annotate-spec.json` draw the marked pictures. `summarise.mjs` prints the budget numbers. `cold-reads/` holds every answer, the questions and the reader list.

## 3. Against the reference and the sibling

The reference is the Deployment page as it ships (`s=today`). The sibling is External agent access, the product's page that already uses closed rows with a status. This dev server serves only the mock page, so the sibling is compared from its code (`ExternalAgentAccessPage.tsx`, the shared `MoreRow.tsx`), as in the earlier audits.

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
| Page height in screenfuls | 3.18 (1440), 3.88 (375) | 1.0 closed; at most 1.48 with the longest row open (2.03 at 375 by 812) | About 1 | On purpose |
| How the page ends | "Save and continue" after the last field | The last row | The last row | On purpose |
| Do open rows close each other | No rows | Yes | Yes: rows share a group | Same as the sibling |
| What a closed row says | No rows | Always a status | A status only when there is one to give | Different on purpose: the owner |
| Where the result of a save shows | Banners above the form | Beside the row's Save, in one box that stays in view | | Different on purpose. The restart notice has its place now (F63 fixed); its words are F71 |
| One name per state | "Registered" for the Marketplace | "On" in the head, "Registered" inside | | Different by accident: F73 |

**The parts.** The row is the sibling's card row, class for class: the head's padding, weight, size and hover (`gap-2 rounded-lg px-4 py-3 text-ui font-semibold text-ink hover:bg-hover`), and the arrow that turns a quarter when open. Inside the open App registrations row the buttons, the menu, the confirm and the dialogs are the product's own components. Save is the product's Button.

![The last build and this build, all well](annotated/pair-before-after-closed-ok-1440.png)

## 4. The three most important conclusions

### 4.1 The closed page is done

The four statuses the last recheck sent back are each read right now. "On": asked, a reader says the feature is switched on, and no reader says they cannot read it. "Microsoft, sign in once to verify": three of three open the row and expect to sign in once, and none lists it. "Unsaved changes, records still kept 365 days": three of three asked readers answer 365 days, "the word still tells me". "Default, records kept forever": four of four read it as a default they may change. What every cold reader still writes down on this page is what a marketplace is and what agents are told. Those are the product's titles standing alone, and they come with the shape the owner chose (section 13).

### 4.2 The open row with an edit says "not saved" in the wrong place

![The Knowledge row with an edit](annotated/f76-kb-unsaved-1440.png)

The words that work on a closed row do not work on an open one. In the open Knowledge row the head reads "Unsaved changes, still connected", with a dot, in ink, right beside the arrow that closes the row. All eight readers list it. They ask what changed, whether the connection uses the old or the new values, and what the arrow opens. While saving, the same head says "Unsaved changes" beside a button that says "Saving…", and three of three readers ask whether the save is stuck. The blue Save, stuck in view, already says there is something to save. The head does not need to say it again while the row is open.

### 4.3 The new Save now answers where the admin is looking, and one answer is short of a word

![The Knowledge row right after Save, the last build and this one](annotated/pair-before-after-kb-saved-1440.png)

"Saved" stays in the window in the long row at every size, the button no longer moves between its states, and a failure is said beside the button. Readers tell saved, saved with a restart, failed and waiting apart. The new restart sentence, "Saved. It applies after this deployment restarts.", is read as saved and not yet in force. Five of five readers then ask how the restart happens, or whether it happens by itself. The product's own notice says the admin restarts it.

## 5. Task map

| Surface and state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All rows closed, a secret expired (`closed`) | Admin | See what needs them | The red status on App registrations | Open that row | The row, open | Five calm rows | None |
| A secret expires soon (`closed-soon`) | Admin | The same, with time | The dot on App registrations | Open it now or later | | | None |
| All well (`closed-ok`) | Admin with an errand | Change one setting | Nothing leads | Open the row they came for | | | None in the proposal |
| A fresh deployment (`closed-fresh`) | Admin after first setup | See what is set | Nothing leads | Open what they want | | | F48, the owner's shape |
| Sign-on not verified (`closed-unverified`) | Admin | Finish sign-on | The dot on Single sign-on | Open, test | | | None |
| An edit not saved (`closed-unsaved`) | Admin | Finish the edit | The dot on Audit log | Open, Save | | | None |
| The list did not load (`closed-error`) | Admin | Get the list | "Could not load", red | Open, Retry | Not reached | | None |
| A very long app name (`closed-long`) | Admin | See what needs them | The red status, two or three lines | Open that row | | | F46, a hint |
| A form row open, no edit | Admin | Look, or change one setting | Its fields | Type | Not reached: typing does not turn Save on in the mock | Save, off | Limit |
| A form row with an edit | Admin | Save it | The blue Save, in view | Save | "Saved" and the new value in the head | The other rows, closed | F76, F64 |
| Saving | Admin | Wait | "Saving…" | None | | | F72 |
| Saved; saved, needs a restart; save failed | Admin | Done; restart; try again | "Saved"; the sentence; the red line | None; restart; Save again | | | F71 |
| The Marketplace row open | Admin | Check or change the registration | The registered line and its button | Mark as not registered | | | F73 |
| App registrations open, a secret expired | Admin | Get sign-ins working | The red line on that registration | Extend 1 year | The green line; the head changes to the next thing | The hint, the other registrations | F74 |
| Extending; extend failed | Admin | Wait; try again | The registration's line | None; Extend 1 year again | | | None |
| All well; none yet; did not load | Admin | Look; add; retry | The list; Register app; the banner | | | | None |
| The menu | Admin | A rarer action | The menu | Pick | A confirm or a dialog | | None |
| New secret confirm; Remove confirm | Admin | Decide | The sentence | Cancel, or the named action | The secret dialog; not reached | | None |
| Register dialog | Admin | Add an agent | Name | Register | The secret dialog | The redirect field | F52 |
| Secret dialog, after Register and after New secret | Admin | Save the secret | The secret | Copy, then Done | The new registration first in the list | The closed row of values | F75 |
| Show client ID and URLs | Admin | Paste the values | The values | Copy each, Done | | The note on the secret | None |
| A link that names a section | Admin | Arrive at that section | That row, open | | | | None |

## 6. Findings

Each finding says where it belongs: **in the proposal** (the builder fixes it in the mock), **existing product** (report only), or **the owner's decision**. None of the new findings is the owner's. F44 to F70 keep their numbers; their status is in section 7. F52 and F48 are restated here because they are still open.

### F76. With an edit in the open Knowledge row, readers cannot read the head: what changed, which values hold, what the arrow does (P1 by the bar's rule, Observed). In the proposal. Caused by F61's fix

![The Knowledge row with an edit](annotated/f76-kb-unsaved-1440.png)

The head reads "Unsaved changes, still connected", with a dot, in ink, beside the row's arrow. F61 asked for the unsaved half first and then the value in force. In Audit log that works: "records still kept 365 days" names a value. "Still connected" names none. "I can't tell what was changed, or whether the connection is using the old values or the new ones" (H36; H47 and H86 the same). "I cannot tell what was changed, or what the arrow next to it opens" (H48; H49, H85, H86 and H36 the same). Of six readers at 1440, five cannot tell what the arrow does. No reader of any other open row lists the arrow, in 46 reads: a calm grey status beside it reads as a status, an ink status with a dot beside it reads as something to open. At 375 the status sits under the title, away from the arrow, and neither reader lists it. Two readers list two of these, which is why row 5 fails.

**Smallest change:** while a row is open, its head keeps the saved status ("Connected to git.acme.com/acme/knowledge", "Records kept 365 days"). What is not saved is said in the Save bar, left of the button, with the field's name: "Access token not saved". The closed row keeps "Unsaved changes, ..." as it is; for the Knowledge row give it the value too, "Unsaved changes, still connected to git.acme.com/acme/knowledge". This puts no new element on the page: the bar and its note place exist. It also settles F64 and F72. The builder picks the words.

**Acceptance:** of three fresh readers of `kb-unsaved` at 1440, none lists more than one of the proposal's items, none asks what the arrow does, and at least two name the changed field. A reader of `audit-unsaved` asked for the value in force still answers 365 days.

### F71. "Saved. It applies after this deployment restarts." does not say who restarts it (P2, Observed). In the proposal. Caused by F63's fix

![A save that needs a restart](annotated/f71-kb-saved-restart-1440.png)

The new state does its first job. Asked whether the change took effect, both readers answer "saved, but it has not taken effect yet" (H17, H80). Then all five readers who got the four questions write the same thing: "does not say how to restart or whether it happens on its own" (H18, H45), "how or when" (H44), "I see no way to restart from here" (H46), "whether I must trigger it" (H89). The product's notices for this case say who acts: the deployment "needs a restart", "restart it when convenient". The mock's sentence turned that into something that may happen by itself. At 375 the sentence also breaks before its last word, and "restarts." stands alone (measured: two lines at 375 by 812 and 375 by 667).

**Smallest change:** the admin as the one who acts: "Saved. Restart this deployment to apply it." Keep "this deployment" together with a space that does not break.

**Acceptance:** of three fresh readers of `kb-saved-restart`, at most one asks whether the restart happens by itself. `check-focus.mjs`: the note's last line at 375 holds more than one word.

### F72. While saving, the head still says "Unsaved changes" (P2, Observed). In the proposal. Caused by F61's fix

![Saving](annotated/f72-audit-saving-1440.png)

"The status says Unsaved changes while the button says Saving…. These two disagree, so I can't tell if the save is stuck" (H35; H52 and H53 in the same words). All three wait, which is right. The last build's head said "Records kept 365 days, unsaved changes" here and drew one such remark; with "Unsaved changes" first it draws three of three.

**Smallest change:** F76's. With the open head on the saved status, nothing disagrees with the button. If the head keeps its words, it says "Saving…" while the button does.

**Acceptance:** two fresh readers of `audit-saving` do not write that the head and the button disagree.

### F73. One state, two names: the Marketplace head says "On", the section says "Registered" (P3, Measured and Observed). In the proposal. Caused by F45's fix

![The Marketplace row, open](annotated/f73-marketplace-1440.png)

The section has one state, registered or not (`MarketplaceSection.tsx`). Inside it reads "Registered." with the button "Mark as not registered", or "Not registered yet". The head reads "On", or "Optional, off". There is no switch. "I do not know what turning Marketplace On or off does separately from registering" (H63). Asked what is on and how to turn it off: "My best guess is that On really means registered. The page does not say this outright" (H67). Two other readers of the open row have no question. The house rule in the request is one name per thing. "On" was the last recheck's own suggestion; it fixed the closed page and left this.

**Smallest change:** the section's word in the head: "Registered", and "Optional, not registered" on a fresh deployment. Read it once on the closed page before keeping it.

**Acceptance:** a fresh reader of `marketplace` asked "what is on, and how do you turn it off" names "Mark as not registered" without calling it a guess. Of three readers of `closed-ok`, none says they cannot read the Marketplace status.

### F74. The broken registration's line ends on "cannot" (P3, Observed). In the proposal. Caused by F70's fix

![App registrations open](annotated/f74-apps-open-1440.png)

"Secret expired 5d ago, the 14 people who sign in with it cannot". F70's question is answered: no reader asks whose people they are. Four of ten readers stop at the end of the line: "reads a bit oddly. I had to read it twice" (H23, H55), "reads as cut off. I assume it means they cannot sign in" (H72, H78). All four read it right, so it is not counted.

**Smallest change:** one "sign in", at the end: "Secret expired 5d ago, the 14 people who use it cannot sign in". Check that it stays on one line at 1440 and 700.

**Acceptance:** of three fresh readers of `apps-open`, none says the line reads as cut off, and none asks whose people they are.

### F75. "Paste these too: ..." in the secret dialog: needed now, or only later (P3, Observed). In the proposal. Carried over

![The secret, after Register](annotated/f75-apps-reveal-1440.png)

The closed row reads "Paste these too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row". Three of three readers list it: "I can't tell whether those values are required for the setup to work or optional" (H28), "whether I need those values right now or only on first setup" (H56), "whether I need them now or can get them later" (H57). The last recheck had one such reader and called it a hint. With four it is a finding. After "New secret" the row says "Not changed: ..." and the reader skips it for the right reason (H42).

**Smallest change:** say when: "First setup needs these too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row". Keep it on one line at 1440 and 700.

**Acceptance:** two fresh readers of `apps-reveal` do not ask whether the values are needed.

### F52, still open. In the Register dialog every reader lists the redirect field (P3, Observed). In the proposal

![The Register dialog filled for another agent](annotated/f52-apps-other-1440.png)

Not changed in this round. "Redirect URL, only if the agent's setup shows one", placeholder "Microsoft Copilot needs none". Five of five readers list it: filled (H21, H22, H69), empty (H25: "I would not know what to enter for other agents") and after a failure (H62: "I do not know where the agent's setup is"). Part of that is the admin's own knowledge of their agent. One item per reader.

**Smallest change:** the last recheck's: label "Redirect URL (optional)", and under it "From the agent's own setup page, if it shows one. Microsoft Copilot shows none." Or leave it: it fails no row alone.

**Acceptance:** a fresh reader of `register-form` and one of `other` do not list the redirect field.

### F48, still open in part. On a fresh deployment readers cannot tell whether setup is finished (P3, Observed). What is left belongs to the owner's shape

![A fresh deployment](annotated/f48-closed-fresh-1440.png)

Five rows now say they can wait ("Optional" four times, "Default" once) and one says "Connected". No reader calls a row required, and "Default, records kept forever" is read right by four of four (F67 fixed). Three of four still write "The page does not show whether anything is required or whether setup is done" (H9, H10, H11). One of them answers it himself: "Only the first row seems essential" (H10). Two readers of a healthy page write the same kind of line (H0, H5). The statuses cannot say more than they do. A sentence that says "nothing is left to do" would be a line above the rows, and the owner chose a title and one status.

**Smallest change:** none for the builder. See section 13.

**Acceptance:** the last recheck's check (at most one of three) does not pass and will not pass with statuses alone.

### Hints, no finding

One reader each, or read right by everyone who raised it.

- "Secret expired: ... fails for 14 people": both readers of the very long name ask what fails (H14, H84). Neither reader of the short name does, nor the builder's W3. One of the two answered it in his own second answer ("sign-in fails for 14 people").
- "Could not load": "I can't tell whether it means something is broken or just that the status failed to fetch" (H13). The other reader has no question.
- An unsaved edit on a closed row: "The page has no Save button of its own, so I can't tell whether the unsaved changes can be saved from here or only inside the Audit log row" (H15). His own third answer expects to save inside the row.
- The pale Save: nine readers remark on it, eight with the right reason or no question ("I assume it only wakes up after I change something"). One, in the sign-on row, cannot tell whether the test needs a save first (H43); that order is the existing section's.
- "Sign in once to verify": the builder's W5 asks who must sign in. None of my three readers lists it.
- "Includes your description of the knowledge base": eleven readers ask what else is included, and the reader asked reads it right (H3).
- "Extend 1 year": two readers ask whether it acts at once or asks first (H27, H78). It acts at once and the line under the name says what it did.
- At 375 by 812 the menu on the second registration opens with its last item below the window (top y 744, bottom y 865). The page scrolls and the menu stays open (driven). A phone flow was not promised.
- With a very long app name the closed status is two lines at 700 and three at 375. It wraps and is never cut.
- When a tall row above closes, the clicked head moves up to its place. It stays in view at every width.

### F60. Inside the five existing sections (existing product, report only)

Unchanged, and no row fails on these: 212 words of help in Knowledge, skills & tools, 119 to 125 in Single sign-on, 54 to 63 in the other three; field hints at 2.61 to 1 and 2.35 to 1; the long dash in "Unverified, sign in once to confirm" inside the sign-on section; and the shared parts numbered earlier (the "⋯" glyph at 2.61 to 1, the closed row in the secret dialog 18px tall). Readers' questions that come back: "fills in the versions" (21 readers), "tools" in the title against "Plugins folder" (16), no unit beside "Keep events for" and whether shortening the period deletes old records at once (every reader of the Audit log row), a redirect address on 127.0.0.1 in the sign-on row (H43, H59), "External agent access" named in the Marketplace row and not on this page (H63, H65 to H68), and whether "Mark as registered" checks anything (H63, H65, H66, H68).

## 7. Status per finding, F44 to F70

The builder's claims were each checked here. "Fixed and verified" means this recheck ran the acceptance check and it passed.

| ID | Priority | Status | The check, and its result |
| --- | --- | --- | --- |
| F44 | P1 | **Fixed and verified**, holds | Click the six heads in order without closing: one row open after each click at 1440, 700 and 375 by 812 (`check-rows.mjs`, `stackOpen` 1,1,1,1,1,1; back up the page the same). The clicked head is in view each time, also from the end of the longest row. A head opened by Enter closes the other row and keeps focus and its ring |
| F45 | P1 by the bar's rule | **Fixed and verified**, on a judgment | "On". A reader asked what each status says answers "The feature is switched on" (H3). Of four readers of `closed-ok`, none says they cannot read the status's word; all four say the row does not tell them what the marketplace offers, which is the title (section 1). Read by the letter ("none quotes the status"), the check fails, since readers quote "Marketplace: On" as one thing. The fix caused F73 |
| F46 | P1 by the bar's rule | **Fixed in part**, what is left is a hint | Neither reader of `closed` asks what fails (H4, H74). Both readers of the long name do (H14, H84) |
| F47 | P2 | **Fixed and verified**, holds | No reader says the status is cut off, none opens that row first on the healthy page. Eleven ask what else is included (hint) |
| F48 | P1 by the bar's rule, P3 now | **Fixed in part**; what is left is the owner's shape | No reader calls an optional row required (4 of 4). Three of four cannot tell whether setup is finished. Restated above |
| F49 | P2 | **Fixed and verified** | Save off and outlined without an edit, filled with one (measured). Saving, saved, saved with a restart and failed open by address at three widths and are told apart by readers (row 6). What was left of it, F62, F63, F65 and F68, is fixed. New: F71, F72 |
| F50 | P3 | **Fixed and verified**, holds | With the row open, the head and the field show both values, and readers say 365 is still kept and 90 is the edit (H34, H82) |
| F51 | P2 | **Fixed and verified**, holds | `#marketplace` and `#app-registrations` open their row and no other at three widths, also when another row is asked for by `o=`. The head is in view |
| F52 | P3 | **Not fixed**, not touched in this round | Five of five readers of the Register dialog list the field. Restated above |
| F53 | P3 | **Fixed and verified**, holds | Three readers of `menu` do not list "Show client ID and URLs" (H19, H20, H70) |
| F54 | P3 | **Fixed and verified**, holds | The reader of `extend-failed` presses "Extend 1 year" again and does not ask what to press (H26) |
| F55 | P3 | **Fixed and verified**, holds | "Could not load" is red on the closed row; both readers open that row first |
| F56 | P3 | **Fixed and verified**, holds | At 375 the six heads are 62px and every status starts on x 33 in seven closed states; 96px with a very long app name |
| F57 | P3 | **Fixed and verified**, holds | The failure banner's last line in `register-failed` at 375 holds more than one word |
| F58 | P3 | **Fixed and verified**, holds | The open head reads "1 secret expired"; the word "people" shows once in the open row |
| F59 | P3 | **Not fixed, left on purpose.** My weighing: leave it | Its check still fails: every reader of an all-closed page expects a detail page or a panel, none a row that opens in place. I weigh it as the last reviewer did. The arrow is the shared row's (`MoreRow.tsx`), it turns when the row opens, the row opens where the reader clicked, nothing is lost and no way back is needed. It fails no row. If it is ever changed, change it in the shared row for both pages |
| F60 | Report only | Existing product, unchanged | Listed above |
| F61 | P2 | **Fixed in part.** Verified for Audit log; not for the Knowledge row | Three readers of `closed-unsaved` asked which value is in force all answer 365 days, from "still" (H7, H8, H77; the builder's two the same). No reader of `audit-saving` asks which value holds. In the Knowledge row the same order reads "Unsaved changes, still connected", and three of eight readers ask whether the old or the new values are in use. The fix caused F76 and F72 |
| F62 | P2 | **Fixed and verified** | `kb-saved`: "Saved" is inside the window without scrolling at y 862 of 900 (1440 and 700), y 774 of 812 and y 629 of 667 at 375 (`check-focus.mjs`). Asked whether a change took effect, readers say yes (H16, H79). [Before and after](annotated/pair-before-after-kb-saved-1440.png) |
| F63 | P2 | **Fixed and verified**; the new sentence is F71 | `kb-saved-restart` opens at three widths with the sentence inside the window (y 862 of 900, y 766 of 812). Asked, readers say the change is saved and waits for a restart (H17, H80) |
| F64 | P3 | **Not fixed, left on purpose.** My weighing: do it with F76 | Its check fails: no reader of `kb-unsaved` names the changed field, and all eight say nothing shows it; so does the reader of the failed save (H37). Not counted for row 5, since the admin knows what they typed. But it is the first thing every reader writes, three of them look to the arrow for it, and F76's change answers it in five words |
| F65 | P3 | **Fixed and verified** | The top of Save is y 413 in `audit`, `audit-unsaved`, `audit-saving`, `audit-saved` and `audit-save-failed` at 1440 and 700, y 522 at 375; the row is 274px tall in all five (`measures/boxes.json`, `rows.json`). The failure is on the button's line. [Before and after](annotated/pair-before-after-audit-save-failed-1440.png) |
| F66 | P3 | **Fixed and verified** | `check-apps.mjs`: the line's last line in `extend-failed` at 375 is "still fail" |
| F67 | P3 | **Fixed and verified** in substance | "Default, records kept forever". All four readers of a fresh deployment read it right: "understandable", "works by default", "is clear". They still list it ("I wonder whether I should set a limit"), so by the letter of the check ("none lists it") it does not pass. Nobody asks whether it is a choice or a fixed fact, which was the finding |
| F68 | P3 | **Fixed and verified** | No stop is under the bar in `kb-unsaved`, `kb-saved`, `kb-saved-restart` and `kb-save-failed` at 1440 by 900, 700 by 900, 375 by 812 and 375 by 667 (`check-focus.mjs`; `check-extra.mjs` the same for its two sizes) |
| F69 | P3 | **Fixed and verified** | Three of three readers of `closed-unverified` open the row, expect to sign in once, and do not list the status (H5, H6, H75). One of the builder's two asks who signs in (hint) |
| F70 | P3 | **Fixed and verified**; the fix caused F74 | No reader of `apps-open`, `apps-menu` or `apps-registered` asks whose people they are (ten readers) |

The earlier findings' checks on the carried-over parts (the list rows, the menu, the secret dialogs, the values dialog, the confirms) were run again by `check-apps.mjs` and hold: one thing to copy and first focus on "Copy client secret" in the secret dialogs; long names end before the button (892 against 904 at 1440) and take two lines at 375 with the whole name in the title; the menu opens 5px under its button with equal right edges, three icons on one line; registrations at 102, 159 and 216 below the row's top in `open`, `extending`, `extended` and `extend-failed` at 1440 and 700; the broken registration's line is one line at 1440 and 700; no "·" and no long dash in any head, in the section or in a dialog; Tab stays inside every dialog; Escape closes both confirms; a refused copy keeps its message and selects the secret; an allowed copy says "Copied".

## 8. The look: colour, spacing, type, separation

![The closed page at 1440, blurred](annotated/squint-closed-1440.png)

On the closed page the eye lands on the page title and then on the one red status: the task map's first focus. With nothing wrong, nothing leads ([all well](annotated/squint-closed-ok-1440.png)).

![App registrations open at 1440, blurred](annotated/squint-apps-open-1440.png)

With the row open the eye goes to the red line under the first registration and the two outlined buttons. No blue. That is the task.

![Audit log with an edit, blurred](annotated/squint-audit-unsaved-1440.png)

In a form row with an edit the blue Save is the only colour, and it is the task. After a save the row has no colour but the green word ([after a save](annotated/squint-audit-saved-1440.png)). In the Knowledge row the stuck Save is the one blue thing at the bottom of the window ([picture](annotated/squint-kb-unsaved-1440.png)).

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `today` | 44.0% | 54.8% | 0.0% | none on the first screen |
| `closed` | 13.1% | 86.2% | 0.0% | red 0.02 (one status) |
| `closed-ok` | 13.3% | 86.1% | 0.0% | none |
| `apps-open` | 27.7% | 71.1% | 0.0% | red 0.04, the amber dot |
| `audit-unsaved` | 24.2% | 74.7% | 0.1% | blue 0.13 (Save), the dot |
| `audit-saved` | 24.5% | 74.7% | 0.0% | the green word only |
| `audit-save-failed` | 24.1% | 74.8% | 0.1% | blue 0.13, red 0.01 (the banner is gone: 0.02 before) |
| `kb-saved-restart` | 34.4% | 64.3% | 0.0% | none: the restart sentence is in ink |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Red `#b3261e` (6.5 to 1) | A secret expired, an action, a load or a save failed, a destructive menu item and confirm button | One meaning: broken, or a loss |
| Amber dot | A secret expires soon, sign-on is not verified, an edit is not saved | One meaning: waits for the admin. Always beside words in ink |
| Green `#337b58` (5.1 to 1) | "Extended to ...", "Saved" | One meaning: it worked and nothing is left |
| Ink, medium | "Saved. It applies after this deployment restarts." | Right: saved, and something is left, so not green |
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

**Type.** 15 semibold for the page title. 13 semibold for the six row titles, 13 medium for registration names. 12.5 for the hint, buttons and the existing sections' labels. 11.5 for statuses, the line under each name, the Save bar's note and the existing hints. 14 only for the "⋯" glyph, 13.5 only in the product's failure banner (the list's load error and the Register failure; the Save failure no longer uses it). The smallest text a person must read is a status at 11.5 in `#73706a`, which passes. What to change: nothing.

**Separation.** Closed: six outlined rows on the pale canvas, no shadow, no outer card (6 boxes, 0 shadows; today 8 boxes and 2 shadows). Open App registrations: the row's outline, the list's own outline inside it, dividers between registrations. A form row adds one divider above its Save bar, in every state now. What to change: nothing.

**Proportion.** The closed page uses 405 of 900px at 1440 and 517 of 812px at 375. The rest is empty canvas under the last row, which is fine. With App registrations open the row takes 334px and everything is in view at 1440 and 700.

## 9. Craft

- **Lines:** fine. Page title on x 360 with the rows' outer edge; row titles on x 377; statuses end on x 1041; arrows on x 1049. In the open row: both Extend buttons on x 904, three menu buttons on x 1022, Save's right edge on x 1063.
- **Matching sizes:** fine. Six heads 44px at 1440 and 700 and 62px at 375, in every closed state but the long name. Extend 106 by 28; menu buttons 28 by 28; Save 62 by 36 ("Saving…" 86 by 36, right edge kept).
- **Icons in one place:** fine. One arrow per row, one menu button per registration, three menu icons on one line.
- **Menus:** fine. Every item has an icon; the destructive one says what it removes.
- **Popovers attach:** fine at 1440, 700 and 375 by 900. At 375 by 812 the last item starts below the window (hint).
- **Nothing left behind:** both confirms close on Escape. A closed row keeps nothing open; a row closed with an edit says so in its head.
- **Hover and focus:** fine. A tint on hover, one 2px ring on keyboard focus, and nothing focused under the Save bar.
- **Reachable without scrolling:** every row head, always. Save with an edit, always. The answer to a save, always (F62 fixed).
- **Things that move:** nothing. Save keeps its place through its five states (F65 fixed).
- **Words at the edges:** "restarts." alone at 375 (under F71). "still fail" together (F66 fixed). Every dialog line ends with more than one word.

**Measured, no finding:**

- No cut text, no sideways scroll, no page overflow, no console error and no control without a name in 185 captures.
- The closed page fits one screen in eight states at 1440 by 900, 700 by 900 and 375 by 812.
- Tab reaches the six heads in page order and nothing else on the closed page. Enter opens, Space closes, focus stays on the head. With App registrations open, Tab goes on into the row: Extend, menu, Extend, menu, menu, Register app.
- Typing 90 into Audit log, closing the row and opening it again keeps 90. A reload brings 365 back, as on today's page.
- Two rows drawn with edits each say "Unsaved changes" in their own head.
- With the Knowledge row scrolled to its end, the stuck Save sits at the row's end and covers no field and no head.
- "Saved" at 5.1 to 1 and the red failure text at 6.5 to 1 pass contrast.
- In the Register dialog both fields keep their labels when filled; focus starts on Name; Register is off until a name is typed.

## 10. What our principles lack

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| A status on an open row says what holds. What is in progress (not saved, saving) is said where the action is, not in the head beside the arrow | The team's UI heuristics, words and states | F76, F72 |
| A status that looks like an alert (a dot, ink) beside a row's arrow reads as something to open. Keep an open row's status calm | The team's UI heuristics, things beside controls | F76 |
| A status uses the word the section uses for the same state | The team's UI heuristics, "Every word is the same word" already says it; add "also between a closed row and its content" | F73 |
| A result that needs the reader to act says who acts ("Restart this deployment"), never that something will happen | The team's UI heuristics, actions and their results | F71 |
| The bar's cold-read rule does not say whether "more than one item" is counted per reader or across readers, what to do with two readers in ninety, or whether what a still picture hides counts | The audit skill's bar | The row 5 judgment here and in the last recheck |
| A reviewer who proposes words tests them on the open state as well as the closed one | The audit skill, under findings | F73 (the last recheck's "On"), F76 (its "Unsaved changes, still ...") |

## 11. What to try with real people

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "People say Copilot stopped signing them in this morning. Fix it." (from the app's home) | Do they find Deployment and the red row? Do they expect a new page? |
| "Change the access token for the knowledge repository." | Once they type, where do they look for "not saved"? After Save, do they know it was saved? |
| "Rename the skills folder." | After Save, what do they do about the restart? |
| "Keep the audit log for 90 days, then check single sign-on before you save." | What do they think the Audit log row says now: 365 or 90? |
| "This is a new deployment. Is anything left to do?" | Which row do they open first, and can they say when they are done? |
| "Register a helpdesk agent that is not Copilot." | Do they fill the redirect field? Do they copy the five values or only the secret? |
| "Is the marketplace on? Turn it off." | Do they find "Mark as not registered"? |
| An admin of this product, not a newcomer: "What is each row for?" | Do the three titles cold readers stumble on ("Marketplace", "What agents are told", "App registrations") need anything for someone who knows the product? |

The audit cannot answer these. It names them.

## 12. Ranked work

**Pass 1, structure:** nothing. The cut list is empty.

**Pass 2, truth:** F71 (who restarts), F72 (the head while saving).

**Pass 3, words:** F76 (carries row 5), then F73, F74, F75, F52.

**Pass 4, craft:** "restarts." alone at 375, with F71.

**Outside the mock, report only:** F60.

**The shortest path to pass.** Only row 5 fails.

1. **F76.** While a row is open, its head shows the saved status and nothing else: "Connected to git.acme.com/acme/knowledge", "Records kept 365 days". In the Save bar, left of the button, where "Saved" already goes: the field's name and "not saved", for example "Access token not saved", "Keep events for not saved". The closed row keeps "Unsaved changes, records still kept 365 days"; the closed Knowledge row gets its value back, "Unsaved changes, still connected to git.acme.com/acme/knowledge". This is the change that matters. It removes the status all eight readers list, takes the dot and the ink away from the arrow, names the field (F64), and leaves nothing for "Saving…" to disagree with (F72).
2. **F71.** "Saved. Restart this deployment to apply it."
3. **Then ten fresh reads, the four questions only:** `kb-unsaved` at 1440 three times, `kb-saved-restart` twice, `audit-saving` twice, `audit-unsaved` once, `kb-save-failed` once, `closed-unsaved` once. **Row 5 passes when no reader lists more than one of the proposal's items**, counted as in section 1.

F73, F74, F75 and F52 do not fail a row. Do them in the same round if they are cheap, and read each changed line once (`marketplace` asked what is on, `closed-ok`, `apps-open`, `apps-reveal`, `apps-other`).

None of it needs the owner.

## 13. Decisions for the owner

No decision is needed for the verdict.

**Decided, and not counted against any row:** the shorter page (every section starts as a closed row with a title and one status); no line at the top; the leaner App registrations (one line under each name, "Register app" as one button that opens a dialog); the place (the Deployment page, after "What agents are told", admins only); the five setup values with one copy button each, in the order and with the labels of Microsoft's form; the name "App registrations"; expiry of one year with "Extend 1 year".

**For the record, with the evidence, once, no action asked:**

- **Titles standing alone.** On the closed page all 24 cold readers write that they cannot tell what "Marketplace" offers or what "What agents are told" holds, and 19 of 24 the same of "App registrations". The first two are the product's titles; the third is the decided name. On the long page each had its explaining lines under it. On the shorter page a title has one status, and a status that tried to explain its title made things worse (the last recheck's F45). An admin of this product knows these words, and the first line inside each row explains it. Recommendation: leave it. If it is ever addressed, it is a change to the product's titles, not to the rows.
- **"Is anything left to do?"** Three of four readers of a fresh deployment, and two of twenty of a healthy page, write that nothing says whether setup is finished (F48). Answering it needs a line above the rows, which the chosen shape does not have. The admin who has just come from first-run setup knows. Recommendation: leave it.
- **"Extend 1 year" on a secret that already expired.** Seven readers wonder whether that is safe or whether a new secret would be better (H19, H31, H41, H54, H55, H72, H78). Every reader of the open row still presses it. The hint and the result line say the secret stays the same.
- **Microsoft's labels and place.** "Token endpoint, also the Refresh endpoint" and "Scope" are asked about by the readers of both value dialogs (H29, H30). Three readers of the secret dialog cannot tell where in the portal the secret goes; the dialog names the portal, its address and the page.

**Still open and the owner's, not a finding:** which existing clients the list shows. No reader raised it.

## 14. Limits

- This is an expert inspection of a mock. It is not a user test.
- **The mock, as given.** It renders the real Deployment page on canned data (every `/api/` call is stubbed), mounts the new section through the page's own slot, then rearranges the rendered page in the browser into rows. A product version would build the rows into the page. The rows open and close for real, by click and by keyboard, one open at a time; the fields inside the existing sections are the real form and respond to typing. Everything else is static. The per-section "Save" does nothing when clicked; its saving, saved, restart and failed states are drawn by address. Typing in a field does not change that row's status or its Save; the unsaved state is drawn only by `u=`. The App registrations buttons do nothing; its states are reached by `s=`. The buttons inside the existing sections call stubs and were not judged. There is no app frame around the page, so how an admin reaches Deployment was not judged. The same form is also the first-run setup screen of a new deployment, where it would stay open and in order; that screen is not drawn. Dates are relative to today.
- **A note for whoever opens the running mock instead of the pictures:** type into a field and Save stays off. That is the mock, not the design; the pictures show the design.
- **Not reached, and so not passed:** that typing turns Save on and changes the head; that pressing Save leads to the drawn states; the product's two other notices after a save (a setting that takes effect when the server starts, and a save with something still missing); leaving the page with an unsaved edit; saving one row while another has an edit; the page's own load failure and loading state inside the row frame; that the App registrations clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…" and "Remove registration…"; the page after a removal; where focus goes when the menu or a dialog closes after a real click; Escape and arrow keys in the menu; Escape in the Register dialog, the secret dialogs and "Show client ID and URLs" (the mock gives them no close handler).
- **Judgments.** Row 5's verdict is a judgment on a narrow count, set out in section 1 with the softer and the stricter readings. Which reader items count as the proposal's, the owner's, an existing title's or the admin's own is a judgment, printed per reader; the largest is that "Marketplace: On does not say what the marketplace offers" is the title and not the status. Row 6 is passed on what the drawn states show and say. Rows 3 and 8 are passed on what the drawn states show and measure, and on the code of the admin branch and the shared row. Priorities are judgments. The smallest changes are proposals; none was built or read.
- **Measured or looked at:** one screen for the closed page, one row open at a time, the position of Save and of its note, focus under the bar, the lines' breaks, contrast, the 185 captures' checks, the keyboard trail, the menu's place. Every picture on the contact sheets was opened.
- **Cold reads.** Readers H0 to H90 were run by this reviewer with fresh models, as described in section 1. They are a proxy for first-time readers. They saw the page with no app frame and a still picture: they did not open the row or type the edit themselves. The builder's W1 to W8 are printed and tabled and not counted. In Appendix A the readers' long dashes are printed as hyphens, because this repository does not take them; nothing else was changed.
- **The sibling page** was compared from its code, not from a capture: this dev server serves only the mock page.
- The fact behind "Extending keeps the same secret" was not read again; earlier rechecks read it in the sign-in library's code.
- Contrast figures are computed from the page's styles. This is not a full accessibility audit: no screen reader was used, and the mock's row heads are buttons added in the browser, not the product's own row.
- Chromium only. No Firefox, no Safari, no real phone, no zoom, no dark theme.
- The capture script is the skill's, run from the scratch copy with the two local changes the earlier reviewers recorded (it starts Playwright's own browser first, and it waits 150 ms for a box that is not on the page). No further change was needed. Pictures are at device scale 1. "Before" pictures in the pairs are the last recheck's own captures of build `97b21e8e`.
- To keep the folder small, captures that add nothing were removed after the checks (listed at the end of `capture-summary.txt`); their measures are kept.
- The reviewer changed no code, did not build the screen, did not edit `STATUS.md` or any earlier audit folder, and wrote only inside this folder.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.

## Appendix A. Every cold-read answer, word for word

Long dashes in the answers are printed as hyphens. Nothing else is changed. The four questions: 1. What is this page for? 2. What would you do first? 3. What do you expect to happen after that? 4. What on this page do you not understand, or would you skip?

### This recheck's readers, H0 to H90 (the current build, `a6764969`)

#### H0. `closed-ok` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's AI agent setup is configured, in six rows: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click the top row, "Knowledge, skills & tools". It is first in the list and shows the connection to git.acme.com/acme/knowledge, which seems to be the core of the setup.

3. **What do I expect to happen after that?** I expect a detail page to open for that row, because of the arrow on the right. It should show the connected repository and let me change or disconnect it, and maybe list the skills and tools found in it.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to agents, but the status "Includes your description of the knowledge base" does not tell me what else is in there.
 - "Marketplace: On" does not say what the marketplace is or who can see it.
 - "App registrations: Acme Copilot and 2 more" is vague. I can't tell if these are apps that use the agents or apps the agents can reach.
 - I would skip "Single sign-on" and "Audit log". Both look already set up (Microsoft verified, records kept 365 days) and need no action.
 - The page has no explanation text and no obvious main action, so I can't tell if anything here still needs doing.

#### H1. `closed-ok` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six settings for how an AI agent product is set up in a company, each with its current status on the right.

2. **What would I do first?** I would click the top row, "Knowledge, skills & tools". It comes first and shows a connection to a git repository (git.acme.com/acme/knowledge), which looks like the core of the setup.

3. **What do I expect to happen after that?** I expect a detail page or panel to open for that setting. It should show the connected repository and let me change or disconnect it, and perhaps list the skills and tools.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the status "Includes your description of the knowledge base" does not tell me much.
 - "Marketplace: On" does not say what the marketplace offers or who can use it.
 - "App registrations: Acme Copilot and 2 more" is vague. I can't tell what an app registration does here.
 - I would skip "Single sign-on" and "Audit log". Both look already set up (Microsoft verified, records kept 365 days) and need no action.

#### H2. `closed-ok` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six areas of an organisation's AI agent setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions and registered apps.

2. **What would you do first?** I would click "Knowledge, skills & tools". It is the top row, and it shows what the agents are connected to (git.acme.com/acme/knowledge).

3. **What do you expect to happen after that?** I expect a detail page or panel to open, because each row has an arrow on the right. It should show the connected repository and let me change it or manage the skills and tools.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to agents, but the status "Includes your description of the knowledge base" does not tell me what else is in there.
 - "Marketplace: On" does not say what the marketplace offers or who can use it.
 - "App registrations: Acme Copilot and 2 more" does not say what an app registration does here.
 - I would skip "Single sign-on" and "Audit log". Both look set up already (Microsoft verified, records kept 365 days).

#### H3. `closed-ok` (1440). Fifth question: For each of the six rows, say in a few words what the grey or coloured text on its right tells you, and whether it asks you to do something.

1. **What is this page for?** It is a "Deployment" settings page for an admin. It shows six areas of an organisation's AI agent setup, each with a one-line status.

2. **What would I do first?** Nothing looks broken, so I would click the top row, "Knowledge, skills & tools", to check that the connected repository is the right one.

3. **What do I expect to happen?** I expect a detail page or panel to open for that row, because every row ends in a ">" arrow. It should show the repository connection and let me change it.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I guess it is the instructions given to agents, but the name does not say so.
 - "Marketplace: On" does not say what the marketplace is for or who can use it.
 - "App registrations" does not say what kind of apps these are or what the other two are.
 - I would skip "Audit log" and "Single sign-on", since both look settled.

5. **The text on the right of each row.** All of it is grey; none is coloured. None of it asks me to do anything.
 - **Knowledge, skills & tools** - "Connected to git.acme.com/acme/knowledge". A repository is linked. No action asked.
 - **Single sign-on** - "Microsoft, verified". Sign-in goes through Microsoft and has been checked. No action asked.
 - **Audit log** - "Records kept 365 days". Logs are kept for one year. No action asked.
 - **Marketplace** - "On". The feature is switched on. No action asked.
 - **What agents are told** - "Includes your description of the knowledge base". The agents' instructions contain text I wrote about the knowledge base. No action asked.
 - **App registrations** - "Acme Copilot and 2 more". Three apps are registered, one named. No action asked.

#### H4. `closed` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas for setting up an AI agent product in a company: knowledge sources, single sign-on, audit log, marketplace, agent instructions and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click the "App registrations" row. It is the only one in red, and it says "Secret expired: Acme Copilot fails for 14 people".

3. **What do I expect to happen after that?** I expect a detail page to open that lists the registered apps, with Acme Copilot marked as broken. There should be a way to enter or generate a new secret. After I save it, the red warning should go away and the app should work again for those 14 people.

4. **What do I not understand, or would skip?**
 - "Marketplace: On" is unclear. I cannot tell what the marketplace offers or who can use it.
 - "What agents are told" is vague. I guess it is the instructions given to the agents, but the label does not say so.
 - "Knowledge, skills & tools" shows only a git address. It says nothing about skills or tools.
 - I would skip "Single sign-on" and "Audit log". They look healthy and need no action.

#### H5. `closed-unverified` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It lists six areas of setup for an AI agent product: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status on the right.

2. **What would you do first?** I would click the "Single sign-on" row. It is the only one with a yellow dot, and it says "Microsoft, sign in once to verify", so it looks unfinished.

3. **What do you expect to happen after that?** I expect a detail page for single sign-on to open. It should ask me to sign in with a Microsoft account once. After that, the yellow dot should turn green or go away, and the row should show as verified.

4. **What do you not understand, or would skip?**
 - "Marketplace: On" is unclear. I can't tell what marketplace it is or what turning it on does.
 - "What agents are told" is vague. I guess it is the instructions given to the agents, but the label does not say so.
 - "App registrations: Acme Copilot and 2 more" does not explain what an app registration is or why I would need one.
 - I would skip "Audit log" and "Knowledge, skills & tools". Both look already set up (365 days kept, repository connected).
 - The page has no explanation text, so I can't tell whether anything other than single sign-on is required.

#### H6. `closed-unverified` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It lists six areas of an AI agent setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would you do first?** I would click the "Single sign-on" row. It is the only one with a yellow dot, and it says "Microsoft, sign in once to verify", so it looks unfinished.

3. **What do you expect to happen after that?** I expect a detail page for single sign-on to open. It should ask me to sign in with a Microsoft account once. After that, the yellow dot should go away or turn green, and the status should show as verified.

4. **What do you not understand, or would skip?**
 - "Marketplace: On" is unclear. I can't tell what marketplace it is or what turning it on does.
 - "What agents are told" is vague. I guess it is the instructions given to the agents, but the status "Includes your description of the knowledge base" does not tell me much.
 - "App registrations: Acme Copilot and 2 more" is unclear. I don't know what the apps are registered for.
 - I would skip "Audit log" and "Knowledge, skills & tools" for now. Both look already set up (records kept 365 days, connected to a git repository).
 - The page has no explanation text and no save button or other controls, so I can only learn more by clicking into each row.

#### H7. `closed-unsaved` (1440). Fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page for an organisation's AI agent setup. It lists six areas an admin can open: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; and App registrations. Each row shows a one-line status.

2. **What would I do first?** I would click the Audit log row. It is the only one with a yellow dot, and it says "Unsaved changes".

3. **What do I expect to happen after that?** I expect it to open the audit log settings with my unfinished edit still there, probably a changed retention period. I would then expect to be able to save it or discard it.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the status "Includes your description of the knowledge base" does not tell me what else is in there.
 - "Marketplace: On" does not say what the marketplace offers or who can use it.
 - "App registrations: Acme Copilot and 2 more" hides the other two apps.
 - I would skip Single sign-on and Knowledge, skills & tools, because both look finished ("Microsoft, verified" and "Connected to git.acme.com/acme/knowledge").

5. **Audit log: which value is in force right now?** Records are kept for 365 days. The row says "Unsaved changes, records still kept 365 days". The word "still" tells me the old value applies until the change is saved. The page does not show what the new, unsaved value is.

#### H8. `closed-unsaved` (1440). Fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page for an organization's AI agent setup. It lists six areas an admin can open: knowledge/skills/tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows a one-line status.

2. **What would I do first?** I would click the Audit log row. It is the only row with a yellow dot, and it says there are unsaved changes.

3. **What do I expect to happen after that?** I expect it to open the audit log settings with my pending edit still there, probably a changed retention period. I expect a way to save or discard it. After saving, the yellow dot and the "Unsaved changes" text should go away and the row should show the new value.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I assume it is the instructions given to the agents, but the status "Includes your description of the knowledge base" does not say what else is in it.
 - "Marketplace: On" does not say what marketplace it is or what turning it on allows.
 - "App registrations: Acme Copilot and 2 more" hides the other two apps.
 - I would skip Single sign-on and Knowledge, skills & tools. They look healthy ("Microsoft, verified" and "Connected to git.acme.com/acme/knowledge").

5. **Audit log: which value is in force right now?** Records are kept for 365 days. The row says "Unsaved changes, records still kept 365 days." The word "still" tells me the old value applies until the change is saved. The page does not show what the unsaved new value is.

#### H9. `closed-fresh` (1440)

1. **What is this page for?** It is a settings page titled "Deployment" for setting up an AI agent product for an organization. It lists six areas, each with its current status on the right: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations.

2. **What would I do first?** I would click "What agents are told". The knowledge source is already connected to a git repository, but this row says the agents have no description of that knowledge base. It looks like the most useful gap to fill.

3. **What do I expect to happen after that?** The arrow on the row suggests it opens a detail page or panel. I expect a text box there where I can write a description of the knowledge base, then save. After that, the row's status should change from "no description" to something showing it is set.

4. **What do I not understand, or would skip?**
 - "Marketplace" is unclear. I cannot tell what is sold or shared there, or what turning it on would do.
 - "App registrations" is also vague. I do not know which apps would be registered, or why.
 - "What agents are told" is an unusual label. I am guessing it means instructions or context given to the agents, but I am not sure.
 - "Audit log: Default, records kept forever" is understandable, but "forever" makes me wonder whether I should set a limit.
 - I would skip Single sign-on, Marketplace, and App registrations for now, since all three are marked optional.
 - The page does not show whether anything is required or whether setup is "done". There is no progress indicator or save/finish button.

#### H10. `closed-fresh` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an AI agent product. It lists six areas an admin can set up, and shows the current status of each on the right.

2. **What would you do first?** I would click "Knowledge, skills & tools". It is the only row that is already connected (to git.acme.com/acme/knowledge), so I would check that it points at the right place. After that I would open "What agents are told", since it says there is no description of the knowledge base.

3. **What do you expect to happen after that?** Each row has an arrow on the right, so I expect it to open a detail page or panel for that setting. There I expect to see the connected repository and options to change it. I expect the status text on this list to update once I change something.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I guess it is a description of the knowledge base given to the agents, but the name alone does not say that.
 - "App registrations" is unclear. I cannot tell what kind of apps, or why I would register one.
 - "Marketplace" does not say what is being offered, or to whom.
 - "Audit log: Default, records kept forever" is understandable, but I do not know whether "forever" is something I should change.
 - I would skip Single sign-on, Marketplace and App registrations for now, because all three are marked "Optional".
 - Nothing on the page tells me whether setup is finished or what is required. Only the first row seems essential.

#### H11. `closed-fresh` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an AI agent product. It lists six areas an admin can set up: knowledge/skills/tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click "What agents are told". The knowledge base is already connected, but this row says agents have no description of it, so it looks like the most useful gap to fill.

3. **What do I expect to happen after that?** I expect a detail page or panel to open, since each row has an arrow. It would probably have a text box where I write a description of the knowledge base, and a way to save. After saving, the row's status should change from "no description" to something like "set".

4. **What do I not understand, or would skip?**
 - "App registrations" is unclear. I can't tell which apps are registered, or why.
 - "Marketplace" is vague. I don't know what is being offered, or to whom.
 - "What agents are told" is an odd label. I am guessing it means instructions or context given to the agents.
 - "Audit log: records kept forever" works by default, so I would leave it, though "forever" might deserve a look later.
 - I would skip single sign-on, marketplace, and app registrations for now, since all three are marked optional.
 - The page does not say what is being deployed, or whether anything is still required before it is "done".

#### H12. `closed-soon` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment" for an AI agent product. It lists six setup areas, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click "App registrations". It is the only row with a yellow warning dot, and it says the secret for "Acme Copilot (test)" expires in 12 days.

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps. There I should find the Acme Copilot (test) entry with its expiry date and a way to renew or rotate the secret.

4. **What do I not understand, or would skip?**
 - "Marketplace: On" is unclear. I can't tell what marketplace it is or what turning it on allows.
 - "What agents are told" is vague. I guess it is the instructions given to the agents, but the status line doesn't say what else is in there.
 - I would skip Single sign-on, Audit log, and Knowledge, skills & tools. Their statuses look healthy (verified, 365 days kept, connected).
 - The app is marked "(test)", so I'm not sure how urgent the expiring secret really is.

#### H13. `closed-error` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas of an organisation's AI agent setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would click the "App registrations" row. It is the only one in red and says "Could not load".

3. **What do I expect to happen after that?** I expect it to open a detail page for app registrations. That page would either retry and show the list, or show an error with a reason and a way to try again.

4. **What do I not understand, or would skip?**
 - "App registrations" is unclear. I can't tell which apps are registered or with what, or whether "Could not load" means something is broken or just that the status failed to fetch.
 - "Marketplace: On" doesn't say what the marketplace offers or who can use it.
 - "What agents are told" is vague. I guess it is the instructions given to agents, but the label doesn't say so.
 - I would skip Single sign-on, Audit log, and Knowledge, skills & tools. They look healthy and need no action.

#### H14. `closed-long` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows the status of six parts of an AI agent setup for a company: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would click "App registrations". It is the only row in red, and it says a secret has expired and sign-in fails for 14 people.

3. **What do I expect to happen after that?** I expect a detail page that lists the app registrations, with the expired one marked. It should let me enter a new secret or renew it, and then the 14 people should be able to connect again.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I guess it is the instructions given to the agents, but the label does not say so clearly.
 - "Marketplace: On" does not say what marketplace it is or what turning it on does.
 - The long registration name (`acme-copilot-production-tenant-europe-west-3-registered-by-platform-team-2026`) is hard to read, and "fails for 14 people" does not say what fails.
 - I would skip the other four rows, since they all look healthy (connected, verified, 365 days, on).

#### H15. `closed-unsaved` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment" for an AI agent product. It lists six areas you can set up: knowledge sources, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status on the right.

2. **What would you do first?** I would click the "Audit log" row. It is the only one with a yellow dot, and it says "Unsaved changes, records still kept 365 days".

3. **What do you expect to happen after that?** I expect a detail page or panel for the audit log to open. It should show the edit that was not saved, probably a change to how long records are kept, with a way to save or discard it. After saving, the yellow dot should go away and the row should show the new retention period.

4. **What do you not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the label does not say so.
 - "Marketplace: On" does not say what marketplace it is or what turning it on does.
 - "App registrations: Acme Copilot and 2 more" does not say what the apps are registered for.
 - I would skip "Single sign-on" and "Knowledge, skills & tools", since they read as already connected and verified.
 - The page has no Save button of its own, so I can't tell whether the unsaved changes can be saved from here or only inside the Audit log row.

#### H16. `kb-saved` (1440). Fifth question: Did the person just change something here, and did it take effect? Say what on the page tells you.

1. **What is this page for?** It is a Deployment settings page. It connects the deployment to one git repository that holds its knowledge, skills and tools.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in, so I would check them before touching anything else.

3. **What do I expect after that?** It should check the address and token against the git host and look for the three folders. The page says it then "fills in the versions", so I expect a success or failure message and some version fields to fill in further down.

4. **What do I not understand, or would skip?**
 - I do not know what "the versions" are. Nothing visible on the page shows them.
 - The third folder is labelled "Plugins folder", but the intro calls the three things "knowledge, skills and tools". I assume plugins and tools are the same thing, but the page does not say so.
 - I would leave the repository address alone. The page warns that pointing it at a different repository carries nothing over and breaks open change requests.
 - I would also leave the three folder names alone. The page says to change them only to read a repository laid out by someone else.
 - The bottom of the page is cut off, so there may be more fields I cannot see.

5. **Did the person just change something, and did it take effect?** Probably yes, and it looks saved. A green "Saved" sits next to the Save button at the bottom right, and the Save button is greyed out, which suggests there are no unsaved changes. The top right also says "Connected to git.acme.com/acme/knowledge", which matches the address in the field. The page does not show which field was changed, and no test result is visible, so I cannot tell if the connection was re-tested after the save.

#### H17. `kb-saved-restart` (1440). Fifth question: Did the person just change something here, and did it take effect? Say what on the page tells you.

1. **What is this page for?** It is a deployment settings page for connecting one git repository that stores the deployment's knowledge, skills and tools. You give it the repository address, an access token and the three folder names.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in, so the next step is to check that they work.

3. **What do I expect to happen after that?** The page should check the address and token against the git host, look for the three folders, and fill in "the versions". I expect a success or failure message near the button.

4. **What do I not understand, or would skip?**
 - I do not know what "fills in the versions" means; no version fields are visible.
 - The label says "Plugins folder" but the intro calls the third thing "tools", so I am not sure they are the same.
 - The text under the Plugins folder is cut off at the bottom.
 - I would leave the repository address alone, because the page warns to change it only if the same repository was moved or renamed.
 - I would leave the three folder names alone too, since they are only meant to be changed for a repository laid out by someone else.

5. **Did the person just change something, and did it take effect?** Yes, something was just saved, but it has not taken effect yet. The bottom bar says "Saved. It applies after this deployment restarts." The Save button is greyed out, which suggests there are no unsaved changes left. The top right says "Connected to git.acme.com/acme/knowledge", and the token field says "Saved. Type to replace", so a token is stored. The page does not show which field was changed.

#### H18. `kb-saved-restart` (1440)

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools. It is already connected to `git.acme.com/acme/knowledge`.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in and saved, so I would not retype them.

3. **What do I expect to happen after that?** The page should check the address and token against the git host. It should then look for the three folders and fill in "the versions". I expect a success or error message near the button. If I changed anything, I would then click Save, and the change would apply only after the deployment restarts.

4. **What do I not understand, or would skip?**
 - "Fills in the versions" is unclear. No version fields are visible, so I do not know what versions it means.
 - The page title says "tools" but the field says "Plugins folder". I assume they are the same thing, but the page does not say so.
 - "Open change requests will stop working" is unclear. I do not know what change requests are here.
 - "Saved. It applies after this deployment restarts." does not say how to restart or whether it happens on its own.
 - The Save button looks greyed out, and I cannot tell whether that is because nothing has changed.
 - The help text under the Plugins folder is cut off at the bottom.
 - I would skip the repository address, since the warning says to change it only if the repository moved or was renamed.
 - I would skip the three folder names, since the page says to change them only for a repository laid out by someone else.

#### H19. `apps-menu` (1440)

1. **What is this page for?** It is an admin settings page for a deployment. It shows the setup for knowledge sources, single sign-on, audit log, marketplace, and app registrations. The open section manages the client secrets that agents such as Microsoft Copilot use to sign in.

2. **What would I do first?** I would click "Extend 1 year" on the Acme Copilot row. Its secret expired 5 days ago and 14 people cannot sign in, so it is the most urgent item. The open menu belongs to the Acme Copilot (test) row, so I would close it first.

3. **What do I expect to happen after that?** The same secret should become valid for another year. The red warning on that row and the "1 secret expired" label should go away. The 14 people should be able to sign in again without anyone changing anything on the Copilot side. Then I would extend the test app too, since it expires in 12 days.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I cannot tell from this page what text agents receive or who it goes to.
 - "Marketplace: On" does not say what the marketplace offers or who can use it.
 - I am not sure when to choose "New secret..." over "Extend 1 year". I assume a new secret is for a leak, and would break sign-in until the app is updated, but the page does not say.
 - Extending an already expired secret is unusual. I would want to confirm it is safe and really restores access.
 - I would skip "Remove registration..." and the top four rows, since they all look healthy.

#### H20. `apps-menu` (1440). Fifth question: What is the difference between "Extend 1 year" and "New secret…"? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page for an admin. It sets up how agents are connected: knowledge source, single sign-on, audit log, marketplace, and app registrations. The open section manages the client secrets that apps like Microsoft Copilot use to sign in.

2. **What would you do first?** I would click "Extend 1 year" on the top row, "Acme Copilot". Its secret expired 5 days ago and the red text says 14 people cannot sign in.

3. **What do you expect to happen after that?** I expect the same secret to work again for another year. The red warning should go away and the 14 people should be able to sign in without anyone changing anything in Copilot. The "1 secret expired" label in the header should disappear too. After that I would extend "Acme Copilot (test)", which expires in 12 days.

4. **What do you not understand, or would skip?**
 - "What agents are told" is vague. I cannot tell what it controls from "Includes your description of the knowledge base".
 - "Marketplace: On" does not say what marketplace it is or what "on" does.
 - I would skip "Remove registration…" because it is red and looks destructive.
 - I would skip "Helpdesk assistant" because its secret is good until Sep 2, 2027.
 - The open menu covers the right side of the Helpdesk assistant row, so I cannot see whether it has its own buttons.

5. **Difference between "Extend 1 year" and "New secret…"?**
 - "Extend 1 year" keeps the existing secret and pushes its expiry date out by a year. The page says so: "Extending keeps the same secret." So nothing needs to be updated in the app that uses it.
 - "New secret…" appears to create a different secret to replace the old one. The page does not explain this; I am inferring it from the name and the key icon. The "…" suggests another step or dialog comes first. A new secret would probably have to be copied into the app (for example Copilot) before sign-in works again.
 - It is also tucked away in the "…" menu while Extend is a visible button, which suggests Extend is the normal choice and a new secret is the less common one.

#### H21. `apps-other` (1440)

1. **What is this page for?** It is an admin "Deployment" settings page. The open dialog is for registering a new app, here called "Helpdesk assistant (EU)", so an agent can sign in.

2. **What would I do first?** I would check that the name and the redirect URL are right, then click the blue "Register" button.

3. **What do I expect to happen after that?** The dialog closes and "Helpdesk assistant (EU)" appears in the App registrations list with a secret expiry date. I would also expect to be shown a client ID and secret to copy into the agent's setup, probably only once.

4. **What do I not understand, or would skip?**
 - "Redirect URL, only if the agent's setup shows one" is unclear. I can't tell if the filled-in URL is needed here or was just pre-filled.
 - The dialog covers part of the page, so the explanation under "App registrations" and the row starting "What agents are to…" are cut off.
 - The red "1 secret expired" warning for Acme Copilot looks urgent, but it is a separate job from this dialog. I would come back to it afterwards, likely with the "Extend 1 year" button.
 - I would skip the rows above (Knowledge, Single sign-on, Audit log, Marketplace). They look set up already.

#### H22. `apps-other` (1440)

1. **What is this page for?** It is an admin "Deployment" settings page for an AI agent product. The open dialog registers a new app, here called "Helpdesk assistant (EU)", so that an agent can sign in.

2. **What would I do first?** I would check that the name and the redirect URL (`https://helpdesk.acme.com/callback`) are right, then click **Register**.

3. **What do I expect to happen next?** The dialog closes and "Helpdesk assistant (EU)" appears in the App registrations list with a secret expiry date about a year out. I would also expect to be shown a client ID and secret once, to copy into the agent's setup.

4. **What do I not understand, or would skip?**
 - The dialog covers part of the page, so some text is cut off: the "What agents are to…" row, the description under "App registrations", and the buttons that end in "…nd 1 year" (probably "Extend 1 year").
 - "Redirect URL, only if the agent's setup shows one" is vague. I cannot tell from this page whether this app needs one.
 - I am not sure the pre-filled URL is correct for an EU app, since it looks the same as what the existing "Helpdesk assistant" would use.
 - "1 secret expired" in red (Acme Copilot, expired 5 days ago) looks more urgent than registering a new app, but I would leave it for now as it is a separate task.
 - I would skip the top rows (Knowledge, Single sign-on, Audit log, Marketplace); they look already set up.

#### H23. `apps-open` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an AI agent setup is connected to a company: its knowledge source, single sign-on, audit log, marketplace, and the apps registered to sign in with a client ID and secret.

2. **What would I do first?** I would click "Extend 1 year" next to Acme Copilot. Its secret expired 5 days ago, and the red text says the 14 people who sign in with it cannot.

3. **What do I expect to happen after that?** The red warning should go away and the row should show a new expiry date about a year out. The 14 people should be able to sign in again without anyone changing the secret, because the page says extending keeps the same secret. The "1 secret expired" label at the top of the section should also clear.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to agents, but the name does not say so.
 - "Marketplace: On" does not say what the marketplace is or what turning it on does.
 - The "..." menus do not show what is inside them. I assume they hold actions like rotate or delete.
 - Helpdesk assistant has no "Extend" button. I assume that is because its expiry is far off, but the page does not say.
 - The sentence "the 14 people who sign in with it cannot" reads a bit oddly. I had to read it twice.
 - I would skip the top five rows for now, since they all look healthy. I would come back to Acme Copilot (test) afterwards, as it expires in 12 days.

#### H24. `apps-open` (1440). Fifth question: After you do that first thing, do you have to change anything in Microsoft Copilot itself? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page for an admin. It shows how the organisation's setup is connected: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The open section, "App registrations", manages the client IDs and secrets that agents such as Microsoft Copilot use to sign in.

2. **What would I do first?** I would click "Extend 1 year" on the "Acme Copilot" row. Its secret expired 5 days ago, and the red text says the 14 people who sign in with it cannot.

3. **What do I expect to happen after that?** The secret should become valid again for another year. The red warning and the "1 secret expired" label at the top should go away, and those 14 people should be able to sign in again.

4. **What do I not understand, or would skip?**
 - I would skip the five collapsed rows above (Knowledge, Single sign-on, Audit log, Marketplace, What agents are told), since they all look healthy.
 - I would leave "Helpdesk assistant" alone, since it does not expire until Sep 2, 2027.
 - I would extend "Acme Copilot (test)" next, since it expires in 12 days, but it is not urgent.
 - I do not know what is behind the "…" menus; I would guess options like rotating the secret or deleting the app.
 - "What agents are told" is a vague label, and I am not sure what "Marketplace: On" turns on.
 - The page does not say whether the 14 people have to do anything themselves after the fix.

5. **Do I have to change anything in Microsoft Copilot itself?** No. The page says "Extending keeps the same secret." Copilot already has that secret stored, so it should start working again without any change there.

#### H25. `apps-register-form` (1440)

1. **What is this page for?**
   It is a Deployment settings page for an admin. The open dialog, "Register an app", is for registering a new app (an agent, such as a Copilot) so it can sign in.

2. **What would you do first?**
   I would type a name for the app in the Name field, which is already focused. I would leave the Redirect URL empty unless the agent's setup asks for one.

3. **What do you expect to happen after that?**
   The Register button looks dimmed now and should become active once a name is entered. After clicking it, I expect the dialog to close and the new app to appear in the App registrations list, probably with a secret and an expiry date. I would guess the secret is shown once for me to copy, but the page does not say so.

4. **What do you not understand, or would you skip?**
 - The Redirect URL field is unclear. Its hint says "Microsoft Copilot needs none", but I would not know what to enter for other agents.
 - The dialog covers part of the page, so some text is cut off: the "What agents are to…" row, the explanation under App registrations ("For agents that sign… Extending keeps the…"), and the buttons that end in "…nd 1 year" (probably "Extend 1 year").
 - "1 secret expired" in red and "Acme Copilot - Secret expired 5d a…" look like the urgent problem. I am unsure whether registering a new app is the right fix or whether I should cancel and extend the expired secret instead.
 - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace) and the "…" menus, as they are not needed for this task.

#### H26. `apps-extend-failed` (1440)

1. **What is this page for?**
   It is an admin settings page called "Deployment". It shows how an AI agent product is set up for a company: its knowledge source, single sign-on, audit log, marketplace and app registrations. The open section, "App registrations", manages the client secrets that outside agents such as Microsoft Copilot use to sign in.

2. **What would you do first?**
   I would deal with the red error on "Acme Copilot". Its secret has expired, and the page says "Could not extend the secret, sign-ins still fail". I would click "Extend 1 year" on that row to try again.

3. **What do you expect to happen after that?**
   If it works, the red message should be replaced by a new expiry date about a year away, and the "1 secret expired" warning in the header should go away. Sign-ins from Acme Copilot should start working again with the same secret. If it fails again, I would open the "…" menu on that row to look for another option, such as creating a new secret.

   After that I would extend "Acme Copilot (test)", which expires in 12 days.

4. **What on this page do you not understand, or would you skip?**
 - The page does not say why the extension failed, so I cannot tell whether retrying will help.
 - I do not know what is behind the "…" menus.
 - "What agents are told" is vague. I guess it is the instructions or description given to agents, but the label does not make that clear.
 - "Marketplace: On" does not say what the marketplace is or what turning it on does.
 - I would skip Knowledge, Single sign-on, Audit log and "Helpdesk assistant" (which expires Sep 2, 2027). They all look healthy.
 - I would also skip "Register app", since nothing suggests a new app is needed.

#### H27. `apps-extended` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's AI agent setup is configured: knowledge source, single sign-on, audit log, marketplace, and app registrations. The open section, "App registrations", lists apps that sign in with a client ID and secret, and when each secret expires.

2. **What would I do first?** I would click "Extend 1 year" next to "Acme Copilot (test)". Its secret expires in 12 days, and it is the only item flagged with a yellow warning dot.

3. **What do I expect to happen after that?** The row should turn green and read something like "Extended to Dec 2027, nothing to change in the agent", as the "Acme Copilot" row above it already does. The yellow "1 secret expires in 12 days" warning in the section header should disappear. The secret itself should stay the same, so the app keeps working without any update.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I guess it is the instructions or context given to agents, but the label does not say so.
 - "Marketplace: On" does not say what marketplace it is or what turning it on does.
 - The "…" menus on each row hide their actions; I can't tell what is in them (rotate, delete, view the secret?).
 - I can't tell whether "Extend 1 year" asks for confirmation or acts at once.
 - I would skip the top four rows (Knowledge, Single sign-on, Audit log, Marketplace) and "Helpdesk assistant", since they look healthy and need no action.

#### H28. `apps-reveal` (1440)

1. **What is this page for?** It is a Deployment settings page for an admin. A pop-up on top is showing a new client secret for the app "Acme Copilot (EU)", which I need to save now because it is shown only once. The secret is meant to be pasted into the Teams Developer Portal, in the OAuth client registration.

2. **What would I do first?** I would click the copy button next to the secret and paste it into the Teams Developer Portal (or a password manager). Only then would I click "Done: I've saved it".

3. **What do I expect to happen after that?** The pop-up closes and the secret can never be viewed again. I am back on the app registrations list, where the Acme Copilot (EU) row should now show a new expiry date instead of an expired warning.

4. **What do I not understand, or would skip?**
 - The collapsed line "Paste these too: Base URL, Client ID, endpoints, Scope" is unclear. I can't tell whether those values are required for the setup to work or optional, and I would have to expand it to see them.
 - "Also under ··· on its row" is cryptic. I guess it means I can find those values later in the row's three-dot menu.
 - I don't know exactly where in the Teams Developer Portal the secret goes; the pop-up gives no link or field name.
 - The pop-up hides part of the page, so I can't read the text under "App regis…" or which row shows the red "expired" label.
 - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace) and the "Extend 1 year" button on the test app, as they aren't part of this task.

#### H29. `apps-reveal-values` (1440)

1. **What is this page for?** It is a pop-up on a Deployment settings page that shows a newly created client secret for an app called "Acme Copilot (EU)". It wants you to copy the secret now, because it is shown only once, and paste it into the Teams Developer Portal's OAuth client registration.

2. **What would I do first?** I would click the copy button next to the client secret and paste it into the Teams Developer Portal (or a password manager) straight away. Then I would copy the other values (Base URL, Client ID, the two endpoints, Scope) into the same place.

3. **What do I expect to happen after that?** After I click "Done: I've saved it", the pop-up closes and the secret can never be viewed again. I am back on the app registrations list, where the other values are still available under the "···" menu on the app's row. If I lose the secret, I would have to use "New secret" from that menu.

4. **What do I not understand, or would skip?**
 - I can't tell whether making this secret cancels an older one. A row behind the pop-up shows red "Secret e…" text and something says "expired", but it is covered up.
 - "Token endpoint, also the Refresh endpoint" is a little unclear. I assume it means pasting the same URL into two fields in the Teams portal.
 - The scope "mcp" is not explained. I would just paste it as given.
 - I would skip everything behind the pop-up (Knowledge, Single sign-on, Audit log, Marketplace). It is dimmed and partly hidden.

#### H30. `apps-values` (1440)

1. **What is this page for?** It is a pop-up on a Deployment settings page. It shows the connection details (Base URL, Client ID, endpoints, scope) for an app called "Acme Copilot (test)", so you can copy them into the Teams Developer Portal's OAuth client registration.

2. **What would I do first?** I would click the copy icon next to Base URL and paste it into the matching field in the Teams Developer Portal. Then I would do the same for each of the other fields in turn.

3. **What do I expect to happen after that?** Each value lands on my clipboard, probably with a brief "copied" confirmation. Once all are pasted, I click Done, the pop-up closes, and I am back on the Deployment page with the app registrations list.

4. **What do I not understand, or would skip?**
 - The Client secret has no value to copy. The note says it was shown only once, so if I did not save it I would have to close this and use "New secret" in the ··· menu on the app's row.
 - Behind the pop-up there is red text that looks like "Secret expired" on a row. I cannot tell if it is this app, but if so I would need a new secret anyway.
 - I do not know what the scope "mcp" grants; I would just copy it as given.
 - "Token endpoint, also the Refresh endpoint" presumably means the same URL goes in two fields in Teams, but that is a guess.
 - I would skip the "Teams Developer Portal" link unless I did not already have that portal open.
 - The rest of the page behind the pop-up is mostly hidden, so I cannot read those rows fully.

#### H31. `apps-confirm-secret` (1440)

1. **What is this page for?**
It is an admin "Deployment" settings page. The open dialog asks whether to issue a new secret for the app registration "Acme Copilot (test)".

2. **What would you do first?**
I would click Cancel. The expired secret belongs to "Acme Copilot", but this dialog is for "Acme Copilot (test)", whose secret still has 12 days left. I would then use "Extend 1 year" on the "Acme Copilot" row, which is the one that is actually broken.

3. **What do you expect to happen after that?**
Cancel should close the dialog and change nothing. Extending should clear the red "1 secret expired" warning and, judging by the half-hidden "Extending keeps the…" text, keep the same secret so nobody is locked out. If I clicked "New secret" instead, the test app's current secret would stop working at once, and its 2 users could not sign in until the new secret is put into Microsoft Copilot.

4. **What do you not understand, or would you skip?**
- The dialog covers the explanation text under "App registrations", so I cannot read the full difference between extending and issuing a new secret.
- I cannot tell whether "Extend 1 year" works on a secret that has already expired; if not, "Acme Copilot" would need a new secret after all.
- "Helpdesk assistant" has no Extend button, and I do not know why - perhaps because its secret runs until Sep 2, 2027.
- "What agents are told" is vague; I am not sure what it controls.
- I would skip the top rows (Knowledge, Single sign-on, Audit log, Marketplace) and "Register app". They look healthy and are not related to the expired secret.

#### H32. `audit-saved` (1440). Fifth question: Did the person just change something here, and did it take effect? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page for an admin. It manages how AI agents are set up for an organisation: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would I do first?** Nothing needs doing right now, because the open section is already saved. If I wanted a different retention period, I would type a new number in "Keep events for" and press Save.

3. **What do I expect after that?** The Save button would become active once I change the number. After pressing it, I expect a "Saved" note to appear and the row summary at the top to update to the new number of days. The help text says it applies without a restart.

4. **What do I not understand, or would skip?**
 - The field has no unit beside it. I only learn that "90" means days from the small grey help text and the row summary.
 - "What agents are told" is vague. I can't tell what it controls without opening it.
 - "Marketplace: On" does not say what marketplace or what turning it on does.
 - I would skip Single sign-on, Knowledge, and App registrations, since they look already set up.
 - It is unclear whether shortening the period deletes older records straight away.

5. **Did the person just change something, and did it take effect?** Yes, it looks like they just saved the retention period, and it took effect. Three things tell me:
 - A green "Saved" label sits next to the Save button.
 - The Save button is greyed out, which means there are no unsaved changes.
 - The row summary reads "Records kept 90 days", matching the 90 in the field.

   The page does not show what the value was before, so I can't tell what was changed, only that the current value is saved.

#### H33. `audit-save-failed` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an organisation's AI agent setup. The open section, "Audit log", sets how many days records of agent tool use are kept. The other rows cover the knowledge source, single sign-on, the marketplace, what agents are told, and app registrations.

2. **What would you do first?** I would click the blue "Save" button again. The page says "Could not save. Your change is still here.", and the box still holds my new value of 90 days.

3. **What do you expect to happen after that?** If the save works, the red error and the yellow "Unsaved changes" note should go away. The header should then say records are kept 90 days instead of 365. The page says this applies without a restart. If it fails again, I expect the same red message, and I would still not know why.

4. **What do I not understand, or would skip?**
 - The error does not say why the save failed, so I cannot tell whether retrying will help or whether I need to fix something.
 - I am not sure what happens to records older than 90 days once the change saves. They may be deleted right away, and nothing warns me about that.
 - "Unset, they are kept forever" and "leave it blank, or enter 0" say the same thing twice in slightly different ways, which made me read it twice.
 - "What agents are told" is a vague name; I only guess that it is the instructions given to agents.
 - I would skip the other rows (Knowledge, Single sign-on, Marketplace, App registrations), since they look already set up and are not part of this task.

#### H34. `audit-unsaved` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin who manages AI agents in a company. The open section, "Audit log", sets how many days the records of what each agent used are kept.

2. **What would I do first?** I would check that 90 is the number of days I really want, then click the blue "Save" button. The page says the change is unsaved and records are still kept for 365 days.

3. **What do I expect to happen after that?** The yellow "Unsaved changes" note should go away and the row should show 90 days. The change should apply right away, with no restart. I also expect records older than 90 days to be removed, which worries me a little because the page does not say whether that can be undone.

4. **What do I not understand, or would skip?**
 - I am not sure whether saving deletes old records at once or later, and there is no warning about it.
 - "Unset, they are kept forever" and "enter 0 to keep them forever" are a bit confusing; 0 looks like it should mean "keep nothing".
 - The field has no unit next to it. I only learn it means days from the small grey text below.
 - "What agents are told" and "App registrations" are unclear from their titles alone.
 - I would skip the other rows (Knowledge, Single sign-on, Marketplace), since they look already set up.

#### H35. `audit-saving` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It sets up how AI agents work in a company: their knowledge source, sign-on, audit log, marketplace, instructions and registered apps. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would you do first?** I would wait. The button says "Saving...", so a save is already running that changes the retention from 365 days to 90. I would not click anything until it finishes.

3. **What do you expect to happen after that?** The button should go back to "Save" or show "Saved". The status line should change from "Unsaved changes, records still kept 365 days" to something like "Records kept 90 days". Records older than 90 days will then be removed, with no restart needed.

4. **What do I not understand, or would skip?**
 - The status says "Unsaved changes" while the button says "Saving...". These two disagree, so I can't tell if the save is stuck.
 - The field "Keep events for" has no unit next to the number. Only the small help text says it is days.
 - The description says "unset, they are kept forever", but the current value is 365, so I am not sure what the default is.
 - Shortening to 90 days appears to delete older records, and there is no warning about that.
 - "What agents are told" and "App registrations" are vague to me. I would skip them, along with the other collapsed rows, since they already look set up.

#### H36. `kb-unsaved` (1440)

1. **What is this page for?**
   It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools.

2. **What would I do first?**
   I would check that the repository address and access token are right, then click "Test connection". I would not change the address unless the same repository had been moved or renamed, because the page warns against it.

3. **What do I expect to happen after that?**
   The test checks the address and token against the git host. It then looks for the three folders and "fills in the versions". If it passes, I would click "Save", and the "Unsaved changes, still connected" status should clear.

4. **What do I not understand, or would skip?**
 - I would skip the three folder fields (Knowledge, Skills, Plugins). The page says to change them only for a repository laid out by someone else.
 - "Fills in the versions" is unclear. No version fields are visible, so I don't know what versions it means.
 - The heading says "tools" but the folder is called "Plugins". I assume they are the same thing, but the page doesn't say.
 - "Unsaved changes, still connected" is a little confusing. I can't tell what was changed, or whether the connection is using the old values or the new ones.
 - The arrow next to the status has no label, so I don't know what it opens.
 - The help text under the Plugins folder is cut off at the bottom, so there may be more below that I can't see.

#### H37. `kb-save-failed` (1440)

1. **What is this page for?** It is a deployment settings page for connecting one git repository that stores the knowledge, skills and tools. You give it the repository address, an access token and three folder names.

2. **What would I do first?** I would click "Test connection". The page shows "Could not save. Your change is still here." and I want to know whether the address and token are the cause before I press Save again.

3. **What do I expect to happen after that?** I expect the test to check the address and token against the git host and look for the three folders. It should then tell me either that it works or what is wrong. If it passes, I would press Save and expect the status to change from "Unsaved changes, still connected" to a plain connected state.

4. **What do I not understand, or would skip?**
 - The save error does not say why it failed, so I don't know what to fix.
 - "Fills in the versions" is unclear. I see no versions field in the screenshot; it may be below the cut-off.
 - "The rest fills itself in" is vague about what "the rest" is.
 - "Plugins folder" does not match the heading, which says "tools". I assume plugins and tools are the same thing, but the page does not say so.
 - I cannot tell which field has the unsaved change.
 - I would leave the three folder names alone, since the page says to change them only for a repository laid out by someone else.
 - I would also leave the repository address alone, given the warning that it should change only if the same repository was moved or renamed.

#### H38. `apps-ok` (1440)

1. **What is this page for?**
   It is an admin settings page called "Deployment". It shows how an organisation's AI agents are set up: their knowledge source, sign-in, audit log, marketplace, instructions, and the apps registered to connect.

2. **What would you do first?**
   I would click "Register app" at the bottom of the open "App registrations" section. It is the only clear action button on the page.

3. **What do you expect to happen after that?**
   I expect a form asking for a name for the new app. Then it should give me a client ID and a secret to copy into the app, and the app should appear in the list with an expiry date.

4. **What do you not understand, or would you skip?**
 - "What agents are told" is vague. I would guess it is the instructions given to agents, but I would have to open it to know.
 - "Marketplace: On" does not say what the marketplace offers or who can use it.
 - The "…" menus on each app do not show what they contain. I would guess rename, renew secret and delete.
 - I would skip Single sign-on and Audit log. They already look set up ("Microsoft, verified" and "Records kept 365 days").

#### H39. `apps-error` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It shows how an AI agent setup is configured: the knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would click "Retry" in the red box. The "App registrations" section says "Could not load the app registrations," and it is the only thing on the page that is broken.

3. **What do I expect to happen after that?** I expect the error to go away and a list of registered apps to appear, or an empty list if there are none. If it fails again, the red message will stay, and I would not use "Register app" until the list loads.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to agents, but the name does not say so.
 - "Marketplace: On" does not say what marketplace it is or what turning it on does.
 - The error does not say why loading failed, so I can't tell whether Retry will help.
 - I would skip the first four rows (knowledge, sign-on, audit log, marketplace), because they all look healthy.

#### H40. `apps-empty` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's AI agent setup is configured: the knowledge source, sign-in, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** Nothing needs fixing, because every row already shows a healthy status. The only open action is the "Register app" button, so I would click it only if I had an agent such as Microsoft Copilot that signs in with a client ID and secret. Otherwise I would open "Knowledge, skills & tools" to check that the connected repository is the right one.

3. **What do I expect to happen after that?** Clicking "Register app" should open a form asking for an app name, then give me a client ID and secret. The row's status should then change from "no apps registered" to showing one app. Clicking any other row should open its detail settings.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to agents, but the status "Includes your description of the knowledge base" does not say what else is included.
 - "Marketplace: On" does not say what the marketplace offers or who can use it.
 - I would skip "App registrations", since it is marked optional.
 - The page does not say which product or organisation this deployment belongs to.

#### H41. `apps-long` (1440)

1. **What is this page for?** It is an admin settings page for a deployment of AI agents. It shows the knowledge source, single sign-on, audit log, marketplace, what agents are told, and the apps registered to sign in with a client ID and secret.

2. **What would I do first?** I would click "Extend 1 year" on the first app, `acme-copilot-production-tenant-europe-west-3-registered-by-platform-team-2026`. Its secret expired 5 days ago and 14 people cannot sign in with it.

3. **What do I expect to happen after that?** The red warning on that row and the "1 secret expired" label at the top should go away. The row should show a new expiry date about a year out, and the 14 people should be able to sign in again without changing anything, since the page says extending keeps the same secret. Next I would extend "Acme Copilot (test)", which expires in 12 days.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I can't tell whether it is a system prompt or something else without opening it.
 - "Marketplace: On" does not say what the marketplace offers or who can use it.
 - The "…" menus hide their actions. I assume they hold things like rotate or delete, but I can't tell.
 - The Helpdesk row has no "Extend" button. I assume this is because its expiry is far off (Sep 2, 2027), but the page does not say so.
 - I can't tell whether extending an already expired secret is safe, or whether a new secret would be the better choice.
 - I would skip the Knowledge, Single sign-on and Audit log rows, since they look healthy.

#### H42. `apps-reveal-other` (1440)

1. **What is this page for?** It is a Deployment settings page, and a pop-up on top is showing a new client secret for the app called "Helpdesk assistant". The secret is shown only this one time, so the pop-up is there to make you save it.

2. **What would I do first?** I would click the copy button next to the secret and paste it into the Helpdesk assistant's OAuth settings (or a password manager). Only then would I click "Done: I've saved it".

3. **What do I expect to happen after that?** The pop-up closes and the secret can never be viewed again. The Helpdesk assistant row stays in the list with "Secret expires Dec 6, 2027". Sign-ins for that agent work again once the new secret is in its OAuth settings; until then they fail.

4. **What do I not understand, or would skip?**
 - I would skip the collapsed line "Not changed: Base URL, Client ID, endpoints, Scope". It says those values are the same as before, so I don't need to open it.
 - I would skip the rows behind the pop-up (Knowledge, Single sign-on, Audit log, Marketplace). They are not part of this task.
 - I can't tell exactly where "the agent's OAuth settings" are. The pop-up does not say which screen or system to paste the secret into.
 - The two other apps in the list are partly hidden. One shows red text and one a yellow dot, and the section header says something "expired", so they probably have expired or soon-to-expire secrets, but I can't read the details.

#### H43. `sso-unverified` (1440)

1. **What is this page for?** It is a deployment settings page. The open section sets up single sign-on, so people can log in with their existing Microsoft account instead of a password.

2. **What would I do first?** The fields are already filled in, so I would click "Test sign-in configuration". The status says "Unverified - sign in once to confirm".

3. **What do I expect to happen after that?** I expect it to check the provider address, then the application ID and secret. I would probably be sent to a Microsoft sign-in page, and on return the status should change from "Unverified" to verified. Then I would click Save if it is still needed.

4. **What do I not understand, or would skip?**
 - I would skip "Advanced", since the page says the defaults are sensible.
 - I would leave "Application secret" alone, since it says it is already saved.
 - The Redirect URI points to `127.0.0.1`, a local address. I am not sure whether that is correct for a real deployment or whether I need to copy it into the Microsoft app registration.
 - It is unclear whether the test alone verifies the setup, or whether I must do a separate real sign-in.
 - The Save button looks greyed out, so I cannot tell whether anything is unsaved or whether testing needs a save first.
 - The "Knowledge, skills & tools" row above is already connected, so I would ignore it.

#### H44. `kb-saved-restart` (1440)

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools.

2. **What would I do first?** It already shows "Connected to git.acme.com/acme/knowledge" and a saved token, so I would click **Test connection** to confirm the setup works. I would not change the repository address.

3. **What do I expect to happen after that?** The page should check the address and token against the git host and look for the three folders. It says it then "fills in the versions", so I expect a success or error message and some version details to appear.

4. **What do I not understand, or would skip?**
 - "Fills in the versions" is unclear: I see no version fields on the screen, so I don't know versions of what.
 - The heading says "tools" but the third field is called "Plugins folder". I assume they are the same thing, but the page does not say so.
 - "Saved. It applies after this deployment restarts." does not tell me how or when to restart, and the Save button looks greyed out.
 - The Plugins folder help text is cut off at the bottom, so there may be more below that I cannot see.
 - I would skip the three folder name fields and the access token field. The page says to change the folders only for a repository laid out by someone else, and the token is already saved.

#### H45. `kb-saved-restart` (1440)

1. **What is this page for?** It is a Deployment settings page for connecting one git repository that stores a team's knowledge, skills and tools. It is already connected to `git.acme.com/acme/knowledge`, with a saved access token and three folder names filled in.

2. **What would I do first?** I would click "Test connection". Everything is already filled in and saved, so I would not change any field before checking that it works.

3. **What do I expect to happen after that?** I expect it to check the address and token against the git host and look for the three folders. It should then show a success or error message and fill in "the versions". The footer says the saved settings only apply after the deployment restarts, so I would expect to need a restart too.

4. **What do I not understand, or would skip?**
 - **"Fills in the versions":** I don't know which versions these are, and no version field is visible on screen.
 - **"The rest fills itself in":** it is not clear what "the rest" is, since the folder fields already have values.
 - **Tools vs. plugins:** the heading says "knowledge, skills & tools", but the third folder is called "Plugins folder". I assume they are the same thing, but the page does not say so.
 - **Restart:** the page says the settings apply after a restart, but not how to restart or whether it happens on its own.
 - **Save button:** it looks greyed out, presumably because nothing has changed since the last save.
 - **What I would skip:** the repository address, because of the warning to change it only if the repository moved or was renamed. I would also skip the access token, which is already saved, and the three folder names, which the page says to change only for a repository laid out by someone else.
 - **Cut-off text:** the help text under "Plugins folder" is cut off at the bottom, so I can't read the rest of it.

#### H46. `kb-saved-restart` (1440)

1. **What is this page for?**
   It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools. It is already connected to `git.acme.com/acme/knowledge`.

2. **What would I do first?**
   I would click "Test connection". The address and token are already saved, so there is nothing to type in first.

3. **What do I expect to happen after that?**
   It should check the address and token against the git host. It should then look for the three folders and fill in "the versions". I expect a success or failure message near the button. The footer says saved changes only apply after the deployment restarts, so I would expect to need a restart too.

4. **What do I not understand, or would skip?**
 - I would leave the repository address alone. The page warns that pointing it at a different repository carries nothing over and breaks open change requests.
 - I would skip the access token, since it is already saved.
 - I would skip the three folder names. The page says to change them only for a repository laid out by someone else.
 - I do not know what "fills in the versions" means. No version fields are visible in the screenshot.
 - The section is titled "Knowledge, skills & tools", but the third folder is called "Plugins". I am not sure whether tools and plugins are the same thing.
 - The page says "Saved. It applies after this deployment restarts", but I see no way to restart from here.
 - The help text under the Plugins folder is cut off at the bottom, so there may be more below that I cannot see.

#### H47. `kb-unsaved` (1440)

1. **What is this page for?** It is a deployment settings page for connecting one git repository that stores the knowledge, skills and tools. You give it the repository address, an access token and three folder names.

2. **What would I do first?** I would check that the repository address and access token are right, then click "Test connection". The status says "Unsaved changes, still connected", so something has been edited but not yet saved.

3. **What do I expect to happen after that?** The test should check the address and token against the git host and look for the three folders. It should then tell me whether it worked and fill in "the versions". If it passes, I would click Save, and the status should change to a plain connected state.

4. **What do I not understand, or would skip?**
 - "Fills in the versions" is unclear. No versions field is visible, so I do not know what gets filled in or where.
 - "The rest fills itself in" is vague. I cannot tell whether it means the folder names, the versions, or something else.
 - The section title says "tools", but the field is called "Plugins folder". I assume they are the same thing, but the page does not say so.
 - "Open change requests will stop working" assumes I know what change requests are here. I guess they are pull requests.
 - "Unsaved changes, still connected" does not say which field changed, or whether the connection uses the old values or the new ones.
 - I do not know what the small arrow beside the status does. It may collapse the section.
 - I would skip the three folder fields. The page says to change them only for a repository laid out by someone else.
 - I would leave the repository address alone unless the repository was moved or renamed, as the warning says.
 - The help text under the Plugins folder is cut off at the bottom, so I cannot read the rest of it.

#### H48. `kb-unsaved` (1440)

1. **What is this page for?**
   It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools.

2. **What would you do first?**
   I would check that the repository address and access token are right, then click "Test connection". The page itself says to connect a repository and test it.

3. **What do you expect to happen after that?**
   The test should check the address and token against the git host. It should then look for the three folders and fill in "the versions". If it passes, I would click "Save", and the "Unsaved changes, still connected" status should clear.

4. **What do you not understand, or would skip?**
 - I would leave the three folder names (KnowledgeBase, Skills, Plugins) alone. The page says to change them only for a repository laid out by someone else.
 - I would not change the repository address unless the same repository was moved or renamed. The warning says pointing to a different one carries nothing over and breaks open change requests.
 - "Fills in the versions" is unclear. No versions field is visible, so I do not know what versions it means or where they appear.
 - The heading says "tools" but the folder is called "Plugins". I assume they are the same thing, but the page does not say so.
 - "Unsaved changes, still connected" is a little unclear. I cannot tell what was changed, or what the arrow next to it opens.
 - The page is cut off at the bottom, so there may be more settings below the Plugins folder that I cannot see.

#### H49. `kb-unsaved` (1440)

1. **What is this page for?**
   It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools.

2. **What would I do first?**
   I would check the repository address and access token, then click "Test connection". I would not click Save yet.

3. **What do I expect to happen after that?**
   The page should check the address and token against the git host. It should then look for the three folders and fill in "the versions". If that works, I would click Save, and the "Unsaved changes, still connected" status should clear.

4. **What do I not understand, or would skip?**
 - "Fills in the versions" is unclear. No version fields are visible, so I don't know what gets filled in.
 - The section is called "Knowledge, skills & tools", but the third folder is called "Plugins". I assume tools and plugins are the same thing, but the page doesn't say so.
 - "Unsaved changes, still connected" doesn't tell me what changed, and I can't tell what the arrow next to it opens.
 - "Open change requests will stop working" assumes I know what change requests are here.
 - I would skip the three folder fields and leave the defaults. The page says to change them only for a repository laid out by someone else.
 - I would also leave the repository address alone, given the warning that changing it carries nothing over.

#### H50. `kb-saved` (1440)

1. **What is this page for?** It is a settings page that connects a deployment to one git repository where its knowledge, skills and tools are stored. It already shows as connected to `git.acme.com/acme/knowledge` and saved.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in, so I would not retype them.

3. **What do I expect to happen after that?** It should check the address and token against the git host and tell me whether they work. It should also look for the three folders and fill in "the versions".

4. **What do I not understand, or would skip?**
 - "Fills in the versions" is unclear. I see no version fields on the screen, so they may be below the cut-off.
 - The intro says "tools", but the third folder is called "Plugins". I assume they are the same thing, but the page does not say so.
 - I would leave the repository address alone. The warning says changing it to a different repository carries nothing over and breaks open change requests.
 - I would leave the three folder names at their defaults. The help text says to change them only for a repository laid out by someone else.
 - The Save button looks greyed out next to "Saved". I assume it only wakes up after I change something.
 - The text under the Plugins folder is cut off at the bottom, so I cannot tell what else is further down the page.

#### H51. `kb-saved` (1440)

1. **What is this page for?** It is a deployment settings page that connects one git repository where the knowledge, skills and tools are stored. It is already set up: it says "Connected to git.acme.com/acme/knowledge" and "Saved".

2. **What would I do first?** I would click "Test connection". Everything is already filled in, so I would not change the address or token.

3. **What do I expect to happen after that?** It should check the address and token against the git host and look for the three folders. I expect a success or failure message near the button, and some "versions" to be filled in.

4. **What do I not understand, or would skip?**
 - I do not know what "fills in the versions" means. No version fields are visible on the screen.
 - The intro says "knowledge, skills and tools", but the third folder is called "Plugins". I am not sure whether tools and plugins are the same thing.
 - The help text under the Plugins folder is cut off at the bottom, so I cannot read all of it.
 - I would leave the three folder names alone. The page says to change them only for a repository laid out by someone else.
 - I would leave the repository address alone. The warning says pointing it at a different repository carries nothing over and breaks open change requests.
 - The Save button looks greyed out. I assume that is because nothing has changed.

#### H52. `audit-saving` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It sets up how AI agents are connected and governed: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would I do first?** Nothing yet; I would wait. The button says "Saving...", so a save is already in progress, changing the retention from 365 days to 90.

3. **What do I expect to happen after that?** The button should return to its normal state, and the status line should stop saying "Unsaved changes, records still kept 365 days" and show 90 days instead. Records older than 90 days will then be removed, with no restart needed. If the status still shows unsaved changes after a while, I would assume the save failed and try again.

4. **What do I not understand, or would skip?**
 - The text contradicts itself a little: the status says "Unsaved changes" while the button says "Saving...". I cannot tell if the save is stuck.
 - It is not clear whether cutting 365 days to 90 deletes the older records right away, or whether that can be undone. There is no warning.
 - The field has no unit next to the number; "days" only appears in the help text below it.
 - "What agents are told" is vague. I would guess it is the instructions given to agents, but I would have to open it to know.
 - I would skip Knowledge, Single sign-on, Marketplace and App registrations, as they look already set up.

#### H53. `audit-saving` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It sets up how AI agents connect to a company's knowledge, sign-in, audit log, marketplace and apps. The open section sets how many days audit log records are kept.

2. **What would I do first?** I would wait. The button says "Saving...", so a save of the new value (90 days) is already in progress. I would not click anything until it finishes.

3. **What do I expect to happen next?** The button should stop saying "Saving...". The yellow note "Unsaved changes, records still kept 365 days" should change to something like "Records kept 90 days". Records older than 90 days would then be removed, with no restart needed.

4. **What do I not understand, or would skip?**
 - The status says "Unsaved changes" while the button says "Saving...". I can't tell whether the save is working or stuck.
 - There is no unit next to the "90" box. Only the small grey text says it means days.
 - The description says "unset, they are kept forever", and the help text says blank or 0 means forever. This is repeated, and 0 meaning "forever" is odd.
 - I see no cancel or undo button. Shortening from 365 to 90 days would delete old records, and there is no warning about that.
 - "What agents are told" and "App registrations" are vague to me. I would skip those, along with the other closed sections.

#### H54. `apps-open` (1440)

1. **What is this page for?**
   It is an admin settings page called "Deployment". It shows how an AI agent setup is configured for a company: the knowledge source, single sign-on, audit log, marketplace, and the apps registered to sign in with a client ID and secret.

2. **What would you do first?**
   I would click "Extend 1 year" next to Acme Copilot. Its secret expired 5 days ago and 14 people cannot sign in, and it is the only thing in red.

3. **What do you expect to happen after that?**
   I expect the red warning to go away and the row to show a new expiry date about a year out. The "1 secret expired" label at the top of the section should clear. The 14 people should be able to sign in again without changing anything, because the page says extending keeps the same secret.
   After that I would extend Acme Copilot (test) as well, since it expires in 12 days.

4. **What do you not understand, or would you skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to agents, but the summary "Includes your description of the knowledge base" does not tell me much.
 - "Marketplace: On" does not say what marketplace it is or what turning it on does.
 - I do not know what is behind the "…" menus on each app row.
 - Helpdesk assistant has no Extend button. I assume that is because its expiry is far off (Sep 2027), but the page does not say so.
 - I am not sure whether extending an already expired secret is safe, or whether it should be replaced with a new one instead.
 - I would skip the top five rows (Knowledge, Single sign-on, Audit log, Marketplace, What agents are told). They all look healthy and need no action.

#### H55. `apps-open` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an AI agent setup is configured for a company: its knowledge source, single sign-on, audit log, marketplace, agent instructions and registered apps.

2. **What would I do first?** I would click "Extend 1 year" next to Acme Copilot. Its secret expired 5 days ago, and the red text says the 14 people who sign in with it cannot.

3. **What do I expect to happen after that?** The red warning should go away and the row should show a new expiry date about a year out. The 14 people should be able to sign in again without changing anything, because the page says extending keeps the same secret. I would then extend Acme Copilot (test) too, since it expires in 12 days.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I can't tell from this page what the agents are actually told, or who wrote it.
 - "Marketplace: On" does not say what the marketplace is or what turning it on does.
 - The "…" menus hide their options, so I don't know what else I can do to an app (rotate the secret? delete it?).
 - The red sentence ends oddly: "the 14 people who sign in with it cannot". I had to read it twice to understand it means they cannot sign in.
 - I am not sure whether extending an already expired secret is safe, or whether I should make a new one instead.
 - I would skip the top four rows (Knowledge, Single sign-on, Audit log, Marketplace). They all look healthy and need nothing from me.

#### H56. `apps-reveal` (1440)

1. **What is this page for?** It is a Deployment settings page for an admin. A pop-up on top is showing a new client secret for the app "Acme Copilot (EU)", which I need to save and paste into the Microsoft Teams Developer Portal.

2. **What would you do first?** I would click the copy button next to the secret and paste it somewhere safe, such as a password manager or straight into the Teams Developer Portal. Only then would I click "Done: I've saved it".

3. **What do you expect to happen after that?** The pop-up closes and the secret is never shown again. The Acme Copilot (EU) row in the app list behind should stop showing as expired and show a new expiry date instead.

4. **What do you not understand, or would skip?**
 - The collapsed line "Paste these too: Base URL, Client ID, endpoints, Scope" is unclear. I can't tell whether I need those values right now or only on first setup. It says they are also under the ··· menu, so I would skip it for now.
 - I can't tell exactly where in the Teams Developer Portal the secret goes; "OAuth client registration" is the only hint.
 - The pop-up covers part of the page, so I can't read the full "App regi…" section title, its description, or the two app rows behind it. One of them shows red "Secret e…" text, so another app may also have an expired secret.
 - I would ignore the rows above (Knowledge, Single sign-on, Audit log, Marketplace) and the "Register app" button, since they are not related to this task.

#### H57. `apps-reveal` (1440)

1. **What is this page for?** It is a Deployment settings page for an admin. A pop-up on top is showing a new client secret for the app "Acme Copilot (EU)", and it wants me to save it now because it is shown only once. The secret is meant to be pasted into the Teams Developer Portal, in the OAuth client registration.

2. **What would I do first?** I would click the copy button next to the secret and paste it into the Teams Developer Portal (or a password manager). Only then would I click "Done: I've saved it".

3. **What do I expect to happen after that?** The pop-up closes and the secret can never be viewed again. I would expect the Acme Copilot (EU) row behind it to stop showing an expired or expiring secret and show a new expiry date instead.

4. **What do I not understand, or would skip?**
 - The line "Paste these too: Base URL, Client ID, endpoints, Scope" is collapsed, so I cannot see the values. I am not sure whether I need them now or can get them later from the "⋯" menu on the row, as the text suggests.
 - It is not clear where exactly in the Teams Developer Portal the secret goes.
 - The pop-up covers part of the page, so I cannot fully read the "App registrations" section, the "What ag…" row, or which row is marked expired.
 - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace), "Extend 1 year" on the test app, and "Register app". They are not part of this task.

#### H58. `audit` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It sets up how AI agents connect to a company's knowledge, sign-in, logging, marketplace and apps. The open section, "Audit log", sets how many days the records of agent activity are kept.

2. **What would I do first?** I would check the "Keep events for" box, which now says 365. If I wanted a different number of days, I would type it there and press Save.

3. **What do I expect to happen after that?** The new number is saved and takes effect right away, with no restart. The line at the top of the section should change to "Records kept [new number] days". Records older than that would be removed.

4. **What do I not understand, or would skip?**
 - The Save button looks greyed out. I assume it only turns on after I change the number, but I can't tell for sure.
 - The box has no unit beside it. I only learn it means days from the small grey text below.
 - If I lower the number, I am not sure whether old records are deleted at once, and there is no warning about it.
 - "What agents are told" is vague. I would have to open it to know what it means.
 - "App registrations" and "Marketplace" (On) don't say what they do here. I would skip both, along with "Knowledge, skills & tools" and "Single sign-on", since they already look set up.

#### H59. `sso` (1440)

1. **What is this page for?**
   It is a deployment settings page. The open section sets up single sign-on, so people can sign in with their existing Microsoft account instead of a password.

2. **What would you do first?**
   Everything is already filled in and the status says "Verified". I would click "Test sign-in configuration" to confirm it still works before changing anything.

3. **What do you expect to happen after that?**
   The page checks the provider address, then the application ID and secret, with Microsoft. I expect the status to stay "Verified", or to show an error telling me which of those failed. If I then changed a field, I would press Save.

4. **What do I not understand, or would skip?**
 - I would skip "Advanced". The page itself says the defaults are sensible.
 - I would leave "Application secret" alone. It is already saved, and typing there replaces it.
 - The Redirect URI is unclear. It points to `127.0.0.1`, which is a local address, and the page does not say what to do with it. I assume I must copy it into the provider's app registration, but that is a guess.
 - The Save button looks greyed out. I assume it only becomes active after I change something, but the page does not say so.
 - The "Leave blank to allow any address" note on allowed email domains is a little hard to follow. I would keep `acme.com` and not leave it blank.
 - "Knowledge, skills & tools" at the top is a separate section, already connected. I would not open it for this task.

#### H60. `audit-saved` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment" for a system that connects AI agents to a company's knowledge, skills and tools. The open section, "Audit log", sets how many days the records of what each agent used are kept.

2. **What would I do first?** I would check the "Keep events for" box, which says 90. If 90 days is what I want, I would do nothing, because it already says "Saved". If not, I would type a new number and press Save.

3. **What do I expect to happen after that?** The Save button should become active once I change the number. After I press it, "Saved" should appear again and the header should show the new value, such as "Records kept 30 days". The change should apply right away, with no restart, and older records should be removed.

4. **What do I not understand, or would skip?**
 - The box has no unit beside it. I only learn it means days from the small grey text below.
 - "Events", "records" and "recorded calls" seem to mean the same thing, but three words are used.
 - Entering 0 means "keep forever", which is surprising; I would have guessed 0 means keep nothing.
 - It is not clear whether shortening the number deletes old records at once, or whether that can be undone.
 - "What agents are told" and "App registrations" are vague to me from their titles alone.
 - I would skip the other rows (Knowledge, Single sign-on, Marketplace), since they look already set up.

#### H61. `apps-confirm-remove` (1440)

1. **What is this page for?** It is a Deployment settings page for an admin. It manages how AI agents are set up: knowledge source, single sign-on, audit log, marketplace, and app registrations. Right now a dialog is open asking to confirm removing the app registration "Acme Copilot (test)".

2. **What would I do first?** I would click Cancel. The dialog says 2 people would lose access, it cannot be undone, and the app was used 2 hours ago, so it is still in use. Then I would deal with the real problem: "Acme Copilot" has a secret that expired 5 days ago, so I would click its "Extend 1 year" button.

3. **What do I expect to happen after that?** The dialog closes and nothing is removed. After extending, the red "Secret expired" warning on Acme Copilot should go away and show a new expiry date about a year out. The "1 secret expired" note in the section header should disappear too.

4. **What do I not understand, or would skip?**
 - The dialog covers part of the page, so I cannot read the full explanation under "App registrations" ("For agents that sign…", "Extending keeps the…") or the full button on the first row.
 - "What agents are told" is vague. I guess it is the instructions given to agents, but I would have to open it to know.
 - I am not sure whether "Extend 1 year" keeps the same secret or issues a new one that I must copy into the app.
 - Helpdesk assistant has no Extend button. I assume that is because its secret is good until Sep 2, 2027, but the page does not say.
 - I would skip the top rows (Knowledge, Single sign-on, Audit log, Marketplace). They all look healthy.

#### H62. `apps-register-failed` (1440)

1. **What is this page for?** It is a Deployment settings page for an admin. The open dialog is for registering a new app (here "Acme Copilot (EU)") so an agent can sign in. Behind it is a list of existing app registrations and their secrets.

2. **What would you do first?** I would click "Register" again, because the red message says "Could not register Acme Copilot (EU). Try again." I would leave the Redirect URL empty, since the hint says Microsoft Copilot needs none.

3. **What do you expect to happen after that?** I expect the dialog to close and "Acme Copilot (EU)" to appear in the App registrations list with a new secret and an expiry date. If it fails again, I would cancel and deal with the expired secret on "Acme Copilot" instead, using its "Extend 1 year" button.

4. **What do you not understand, or would skip?**
 - The error does not say why registration failed, so I cannot tell if retrying will help or if something needs fixing (the name, the missing URL, a network problem).
 - "Redirect URL, only if the agent's setup shows one" is unclear. I do not know where "the agent's setup" is or how to check it.
 - The dialog covers part of the page, so some text is cut off: the "What agents are to…" row, the explanation under App registrations, and the buttons I am guessing say "Extend 1 year".
 - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace) and the "…" menus. They look set up already and are not related to this task.

#### H63. `marketplace` (1440)

1. **What is this page for?** It is an admin settings page for a "Deployment". It shows six sections: knowledge source, single sign-on, audit log, Marketplace, what agents are told, and app registrations. The Marketplace section is open, and it lets people add the deployment's skills as plugins in Cowork and on claude.ai.

2. **What would I do first?** I would click "Register this deployment with Claude" to expand it and read the steps. Everything else already looks set up, so I would mostly be checking that the registration was really done.

3. **What do I expect to happen after that?** I expect the row to unfold and show instructions for registering the deployment with my Claude organization. Nothing should change, because the page already says "Registered". I would then leave the "Mark as not registered" button alone.

4. **What do I not understand, or would skip?**
 - "External agent access" is mentioned twice but is not on this page, so I do not know where it lives.
 - The "registered" status seems to be a manual flag I set myself, not something the page checks. I cannot tell whether registration really happened.
 - "Mark as not registered" is unclear: I do not know if it undoes the registration or only changes what people are shown.
 - "Claude Code and Codex need none of this" leaves me unsure what those tools need instead.
 - I do not know what turning Marketplace "On" or off does separately from registering.
 - I would skip Single sign-on, Audit log, and App registrations, since they look finished.

#### H64. `told` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment" for an organisation's AI agent setup. It shows the connected knowledge repository, single sign-on, audit log, marketplace and app registrations. The open section, "What agents are told", shows the text every agent receives at the start of each session.

2. **What would I do first?** I would click "Platform message (fixed, sent first)" to see what agents are told before my own description. Then I would click "Edit description", because the current text is only 114 of 6,000 characters and is quite vague.

3. **What do I expect to happen after that?** The platform message should expand in place and be read-only. "Edit description" should turn the grey box into an editable text field with a save and cancel option. Once saved, I expect agents to get the new description at the start of their next session.

4. **What do I not understand, or would skip?**
 - "Marketplace: On" is unclear. I cannot tell what marketplace this is or what turning it on does.
 - "App registrations: Acme Copilot and 2 more" is unclear too. I would guess these are apps allowed to connect, but the page does not say.
 - The phrase "whatever it may read in the repository" is awkward. I think it means the message is sent regardless of the repository contents, but I am not sure.
 - I cannot tell whether a description change applies immediately or only to new sessions.
 - I would skip Single sign-on and Audit log, as they look set up already ("Microsoft, verified" and "Records kept 365 days").

#### H65. `marketplace` (1440)

1. **What is this page for?**
   It is an admin settings page for a "Deployment". It shows the status of six areas: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Marketplace section is open, and it controls whether people can add this deployment's skills as plugins in Cowork and on claude.ai.

2. **What would you do first?**
   I would click "Register this deployment with Claude" to expand it. I want to see the registration steps and check they were really done, since the page already says "Registered".

3. **What do you expect to happen after that?**
   I expect the row to unfold in place and show instructions, probably a URL or some values to copy into the Claude organization settings. I do not expect it to change anything by itself.

4. **What do you not understand, or would you skip?**
 - "External agent access" is named twice but is not on this page, so I don't know where it lives or what it looks like.
 - The registered state is only a manual flag. The page seems to trust me rather than check with Claude, so "Registered" may not be true.
 - I would not click "Mark as not registered". It looks like it would change what everyone sees, and there is no hint of whether it asks for confirmation.
 - The sentence "Claude Code and Codex need none of this" is unclear on whether they skip registration only or the whole marketplace.
 - "What agents are told" is a vague title; I can only guess it is the instructions given to agents.
 - I would skip Single sign-on, Audit log and App registrations. They look set up and healthy.

#### H66. `marketplace` (1440)

1. **What is this page for?** It is an admin settings page for a "Deployment". It shows the status of six areas: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Marketplace section is open and deals with registering the deployment with a Claude organization so people can add its skills as plugins in Cowork and on claude.ai.

2. **What would I do first?** I would click "Register this deployment with Claude" to expand it. The page says the deployment is already registered, so I would only be checking the steps, not changing anything.

3. **What do I expect to happen after that?** The row should unfold and show the registration instructions, probably a URL or steps to copy into the Claude organization settings. Nothing should be saved or changed just by opening it.

4. **What do I not understand, or would skip?**
 - "External agent access" is mentioned twice but is not on this page. I do not know where it lives or what it looks like.
 - "Mark it registered below" seems to be a manual flag. I can't tell whether the page checks that registration really happened.
 - "Claude Code and Codex need none of this" is unclear: none of the registration, or none of the marketplace?
 - I would leave "Mark as not registered" alone, since it looks like it would change what everyone sees.
 - I would skip the other rows (single sign-on, audit log, app registrations), since they look set up already.

#### H67. `marketplace` (1440). Fifth question: The open row says "On" at its top right. What is on, and what would you press to turn it off? Say what on the page tells you.

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six settings for a company's knowledge deployment: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** Everything already looks set up, so I would change nothing. To learn more, I would click "Register this deployment with Claude" in the open Marketplace row, to see the registration steps.

3. **What do I expect after that?** That small triangle line should unfold and show instructions for registering the deployment with a Claude organization. I expect it only shows steps and changes nothing.

4. **What do I not understand, or would skip?**
 - "External agent access" is named twice, but it is not a row on this page, so I do not know where it lives.
 - "Claude Code and Codex need none of this" tells me I could skip the whole Marketplace row if people only use those tools.
 - I would skip the closed rows (Single sign-on, Audit log, App registrations), since their summaries look fine.

5. **What is "On", and how do I turn it off?**
 - "On" sits on the Marketplace row, so it seems to mean the marketplace is on: people can add this deployment's skills as plugins in Cowork and on claude.ai.
 - The page shows no off switch. "On" is plain text next to an arrow that only folds the row closed.
 - The only button is "Mark as not registered". The line beside it says "Registered. Everyone sees the Cowork and claude.ai steps on External agent access."
 - So my best guess is that "On" really means "registered", and pressing "Mark as not registered" would flip it. The page does not say this outright.
 - The text also suggests that button only changes what people are told ("an admin still has to set it up"). It may not truly switch the marketplace off, and the page does not tell me how to do that.

#### H68. `fresh-marketplace` (1440)

1. **What is this page for?** It is an admin settings page for a "Deployment". It lists six setup areas: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Marketplace section is open, and it is about letting people add the deployment's skills as plugins in Cowork and claude.ai.

2. **What would I do first?** I would click "Register this deployment with Claude" to expand it and read the steps. I would not click "Mark as registered" yet, because the text says to register first and then mark it.

3. **What do I expect to happen after that?** The row should expand and show instructions for registering with my Claude organization. After following them, I would click "Mark as registered". I expect the status to change from "Optional, off" to something like "on" or "registered", and the "Not registered yet" message to go away.

4. **What do I not understand, or would skip?**
 - "External agent access" is mentioned as if I should know it, but it does not appear anywhere on this page.
 - "Mark as registered" seems to be an honor-system button. It is not clear whether it checks anything, or what happens if I click it without really registering.
 - "Claude Code and Codex need none of this" leaves me unsure whether I need the Marketplace at all.
 - "What agents are told" is a vague title. Only the hint about a "description of the knowledge base" tells me what it means.
 - "App registrations" sounds similar to registering the deployment, and I cannot tell how the two differ.
 - I would skip Single sign-on, Audit log and App registrations for now, as they are marked optional or default.

#### H69. `apps-other` (1440)

1. **What is this page for?** It is an admin "Deployment" settings page for an AI agent product. The open dialog registers a new app, here named "Helpdesk assistant (EU)", so that an agent can sign in.

2. **What would I do first?** I would check that the name and the redirect URL (`https://helpdesk.acme.com/callback`) are right, then click **Register**.

3. **What do I expect to happen after that?** The dialog closes and "Helpdesk assistant (EU)" appears as a new row in the App registrations list. I expect it to show a new secret with an expiry date, probably about a year out. The page may show the secret once for me to copy into the agent's setup.

4. **What do I not understand, or would skip?**
 - "Redirect URL, only if the agent's setup shows one" is unclear. I can't tell from here whether this agent needs it, yet the field is already filled in.
 - The dialog hides part of the page, so I can't read the full explanation under "App registrations" or the full "What agents are to…" row.
 - "Acme Copilot" has a secret that expired 5 days ago, flagged in red. That looks more urgent than registering a new app, but the dialog doesn't address it.
 - The partly hidden buttons probably say "Extend 1 year", but I'm guessing.
 - I would skip the top rows (Knowledge, Single sign-on, Audit log, Marketplace). They look already set up and unrelated to this task.

#### H70. `apps-menu` (1440)

1. **What is this page for?** It is an admin "Deployment" settings page. It sets up how an AI agent product is connected for a company: its knowledge source, sign-on, audit log, marketplace, and the apps that sign in with a client ID and secret.

2. **What would I do first?** I would click "Extend 1 year" on the Acme Copilot row. Its secret expired 5 days ago and 14 people cannot sign in.

3. **What do I expect to happen after that?** The red warning should go away and the row should show a new expiry date about a year out. The same secret keeps working, so the 14 people can sign in again without anyone changing anything. The "1 secret expired" label at the top of the section should also clear.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I can't tell what it controls without opening it.
 - "Marketplace: On" does not say what marketplace or what turning it on does.
 - I am not sure when to pick "New secret..." over "Extend 1 year". I assume a new secret means updating the app on the other side, but the page does not say so.
 - The open menu belongs to Acme Copilot (test) and covers the Helpdesk assistant row's buttons. I would close it and leave "Remove registration..." alone.
 - I would skip the top rows (knowledge, single sign-on, audit log), since they look healthy.
 - Acme Copilot (test) expires in 12 days. That is not urgent, but I would extend it afterwards.

#### H71. `kb` (1440)

1. **What is this page for?** It is a deployment settings page that connects one git repository where the knowledge, skills and tools are stored. It is already connected to `git.acme.com/acme/knowledge`.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in and saved, so I would not change them.

3. **What do I expect to happen after that?** It should check the address and token against the git host and look for the three folders (KnowledgeBase, Skills, Plugins). Then it should "fill in the versions" and show whether the connection worked.

4. **What do I not understand, or would skip?**
 - "Fills in the versions" is unclear. No version fields are visible on the page, so I can't tell what gets filled in or where.
 - The heading says "tools" but the folder is called "Plugins". I assume they are the same thing, but the page does not say so.
 - I would leave the three folder names alone, since the page says to change them only for a repository laid out by someone else.
 - I would skip the "Advanced" section, since it says the defaults are sensible.
 - I would not touch the repository address. The warning says pointing it at a different repository carries nothing over and breaks open change requests.
 - There is no Save button visible in the screenshot, so I can't tell how changes get applied. It may be further down the page.

#### H72. `apps-registered` (1440)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an AI agent setup is connected for a company: the knowledge source, single sign-on, audit log, marketplace, and the apps registered to sign in with a client ID and secret.

2. **What would I do first?** I would click "Extend 1 year" on the "Acme Copilot" row. Its secret expired 5 days ago and 14 people cannot sign in.

3. **What do I expect to happen after that?** The red warning should go away and the row should show a new expiry date about a year out. The 14 people should be able to sign in again without anyone changing the secret, since the page says extending keeps the same secret. The "1 secret expired" label at the top of the section should also clear. Next I would extend "Acme Copilot (test)", which expires in 12 days.

4. **What do I not understand, or would skip?**
 - The red line "the 14 people who sign in with it cannot" reads as cut off. I assume it means they cannot sign in.
 - "What agents are told" is vague. I guess it is the instructions given to agents, but I would have to open it to know.
 - I do not know what the "..." menus hold; probably rotate or delete.
 - It is unclear whether extending an already expired secret works instantly or whether it is safe to reuse the same secret.
 - I would skip the top rows (Knowledge, Single sign-on, Audit log, Marketplace) and "Register app". They all look healthy and need no action.

#### H73. `closed-ok` (375 by 812)

1. **What is this page for?** It is a settings page called "Deployment". It lets an admin manage how an AI agent product is set up for a company: its knowledge source, sign-in, audit log, marketplace, agent instructions, and registered apps.

2. **What would I do first?** I would tap "Knowledge, skills & tools", since it is at the top and shows what the agents are connected to.

3. **What do I expect to happen after that?** I expect a detail page to open. It should show the connected repository (git.acme.com/acme/knowledge) and let me view or change the knowledge, skills, and tools.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to agents, but the subtitle "Includes your description of the knowledge base" does not tell me much.
 - "Marketplace: On" does not say what the marketplace offers or what turning it on does.
 - "App registrations: Acme Copilot and 2 more" is vague. I do not know what registering an app means here.
 - I would skip "Single sign-on" and "Audit log". They already look set up (Microsoft verified, records kept 365 days).

#### H74. `closed` (375 by 812)

1. **What is this page for?** It is a settings page called "Deployment" for an admin. It lists six areas of an AI agent setup: knowledge and tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows a one-line status.

2. **What would I do first?** I would tap "App registrations". It is the only row in red, and it says "Secret expired: Acme Copilot fails for 14 people".

3. **What do I expect to happen after that?** I expect a detail page to open that lists the registered apps, with Acme Copilot marked as broken. I expect a way to renew or replace the expired secret there. Once that is done, the red warning should go away and the app should work again for those 14 people.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the name does not say so plainly.
 - "Marketplace: On" does not say what the marketplace is, or what turning it on does.
 - "App registrations" does not say what an app is here, or which secret expired.
 - I would skip Single sign-on, Audit log, and Knowledge, skills & tools. They look healthy and need no action.

#### H75. `closed-unverified` (375 by 812)

1. **What is this page for?** It is a settings page called "Deployment" for an admin. It lists six areas you can set up for an AI agent product in a company: knowledge and tools, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would tap "Single sign-on". It is the only row with a yellow dot, and it says "Microsoft, sign in once to verify", so it looks unfinished.

3. **What do I expect to happen after that?** I expect a detail screen to open that asks me to sign in with a Microsoft account. After I sign in, I expect the yellow dot to turn green or disappear and the row to say it is verified.

4. **What do I not understand, or would skip?**
 - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the name does not say so plainly.
 - "Marketplace: On" does not say what the marketplace offers or who can use it.
 - "App registrations: Acme Copilot and 2 more" is vague. I can't tell what an app registration is here or why I would need one.
 - I would skip "Audit log" and "Knowledge, skills & tools", because they look already set up (365 days kept, and a connected git address).

#### H76. `closed-fresh` (375 by 812)

1. **What is this page for?** It is a settings page for a deployment. It lists six areas you can configure, each with its current status: knowledge/skills/tools, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. **What would you do first?** I would tap "Knowledge, skills & tools". It is the only one already connected (to git.acme.com/acme/knowledge), so I would check that it is correct. After that I would open "What agents are told", because it says there is no description of the knowledge base yet.

3. **What do you expect to happen after that?** I expect each row to open a detail page for that setting. The first should show the connected repository and let me change it. The second should let me write a description that agents receive.

4. **What do I not understand, or would skip?**
 - "App registrations" is unclear. I cannot tell what kind of apps or why I would register one.
 - "Marketplace" does not say what it offers or what turning it on does.
 - "What agents are told" is a vague title; I only guess its meaning from the subtitle.
 - "Audit log: records kept forever" is clear, but I can't tell whether "Default" means I should leave it alone.
 - I would skip single sign-on, marketplace and app registrations for now, since they are marked optional.

#### H77. `closed-unsaved` (375 by 812). Fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. **What is this page for?** It is a "Deployment" settings page. It lists six areas an admin can set up: knowledge/skills/tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows a one-line status.

2. **What would I do first?** I would tap the "Audit log" row. It is the only one with a yellow dot, and it says there are unsaved changes.

3. **What do I expect to happen?** I expect it to open the audit log settings, with my edited but unsaved value still there. I would then be able to save or discard it. After that, the yellow dot and the "Unsaved changes" text should go away.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I guess it is the instructions given to agents, but the row does not say.
 - "Marketplace: On" does not say what marketplace, or what "on" allows.
 - "App registrations: Acme Copilot and 2 more" does not name the other two.
 - I would skip "Single sign-on" and "Knowledge, skills & tools", since they look finished ("verified", "Connected").

5. **Audit log: which value is in force right now?** Records are kept for 365 days. The row says "Unsaved changes, records still kept 365 days". The word "still" tells me the old value of 365 days applies until the change is saved. The page does not show what the new, unsaved value is.

#### H78. `apps-open` (375 by 812)

1. **What is this page for?** It is an admin settings page for a deployment. It lets you manage how agents connect: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations with their secrets.

2. **What would I do first?** I would click "Extend 1 year" under Acme Copilot. Its secret expired 5 days ago and 14 people are blocked from signing in.

3. **What do I expect to happen after that?** The red warning should go away and the same secret should work again for another year. The 14 people should be able to sign in without changing anything on their side. The "1 secret expired" note at the top of the section should also clear. After that I would extend Acme Copilot (test), which expires in 12 days.

4. **What do I not understand, or would skip?**
 - The red sentence "the 14 people who sign in with it cannot" reads as cut off. I assume it means "cannot sign in".
 - I am not sure if clicking "Extend 1 year" acts right away or asks for confirmation first.
 - Reviving an already expired secret unchanged is unusual, so I would wonder if that is safe or if I should rotate it instead. The "…" menu may hold that option, but I cannot tell.
 - "What agents are told" is vague. I guess it is the instructions given to agents.
 - "Marketplace: On" does not say what marketplace it is.
 - There is a third app registration cut off at the bottom that I cannot read.
 - I would skip the top five rows for now, since they all look healthy.

#### H79. `kb-saved` (375 by 812). Fifth question: Did the person just change something here, and did it take effect? Say what on the page tells you.

1. **What is this page for?** It is a deployment settings page for connecting one git repository that stores the deployment's knowledge, skills and tools. You give it the repository address and an access token.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in, so I would not change either.

3. **What do I expect to happen after that?** The page says it checks the address and token against the host, looks for the folders below, and fills in the versions. I would expect a success or failure message, and the fields further down (such as "Knowledge folder") to fill themselves in.

4. **What do I not understand, or would skip?**
 - I would leave the repository address alone. The page warns to change it only if the same repository was moved or renamed, because otherwise nothing carries over and open change requests stop working.
 - I can't tell what "the versions" are; nothing visible explains them.
 - The page is cut off at "Knowledge folder", so I can't see what is below it.
 - The token is masked and "never shown again", so I can't check that it is the right one.

5. **Did the person just change something, and did it take effect?** It looks like something was saved. There is a green "Saved" label at the bottom next to the Save button, and Save is greyed out, which suggests there are no unsaved changes. The header also says "Connected to git.acme.com/acme/knowledge", which matches the address in the field. The page does not show what was changed, and there is no test result on screen, so I can't tell whether the connection was tested after the save.

#### H80. `kb-saved-restart` (375 by 812). Fifth question: Did the person just change something here, and did it take effect? Say what on the page tells you.

1. This page is a deployment settings screen for connecting one git repository that stores the knowledge, skills and tools.

2. I would click "Test connection" first. The repository address is already filled in and the access token is already saved, so there is nothing to type.

3. I expect it to check the address and token against the git host, look for the folders listed further down, and fill in the versions. I would then see whether the connection works.

4. I would leave the repository address alone. The page warns to change it only if the same repository was moved or renamed, because pointing to a different one carries nothing over and breaks open change requests. I would also skip the access token field, since typing there replaces the saved one. I cannot see what is below "Knowledge folder" because the screenshot is cut off there, and "fills in the versions" is not explained in the visible part.

5. Yes, something was just saved, but it has not taken effect yet. The bottom bar says "Saved. It applies after this deployment restarts." The Save button is greyed out, which suggests there are no unsaved changes left. The page does not say which setting was changed. The header still reads "Connected to git.acme.com/acme/knowledge", which matches the address in the field.

#### H81. `closed-soon` (375 by 812)

1. **What is this page for?** It is a settings overview for a company's deployment of an AI agent product. Each row shows one area's current status and opens that area's settings: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations.

2. **What would I do first?** I would tap "App registrations". It is the only row with a warning dot, and it says the secret for "Acme Copilot (test)" expires in 12 days.

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps, with Acme Copilot (test) showing its expiry date and a way to renew or rotate the secret. After I renew it, the yellow dot should go away.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I guess it is the system instructions given to agents, but the title does not say so.
 - "Marketplace: On" does not say what the marketplace offers or who can use it.
 - "Knowledge, skills & tools" shows only a git address, so I cannot tell whether the skills and tools also come from there.
 - I would skip Single sign-on and Audit log. Both look healthy ("verified", "365 days") and need no action.
 - The yellow dot has no label, so I am assuming it means a warning rather than an error.

#### H82. `audit-unsaved` (375 by 812)

1. **What is this page for?** It is a Deployment settings page for an admin. It controls how agents are set up: their knowledge source, sign-on, audit log, marketplace, and app registrations. The Audit log section is open, and it sets how many days records are kept.

2. **What would I do first?** I would check that 90 is the number I really want in "Keep events for". The yellow note says the change is unsaved and records are still kept 365 days. If 90 is right, I would press Save.

3. **What do I expect to happen after that?** The yellow "Unsaved changes" note should go away, and the section should show 90 days. The change takes effect right away, with no restart. I expect records older than 90 days to be removed, which likely cannot be undone.

4. **What do I not understand, or would skip?**
 - It is unclear whether saving deletes the old records (days 91-365) at once or later, and there is no warning about it.
 - "Unset, they are kept forever" and "leave it blank, or enter 0" say the same thing twice in slightly different ways.
 - "What agents are told" is vague; I can't tell what it holds without opening it.
 - "App registrations: Acme Copilot and 2 more" does not explain what a registration is.
 - I would skip the other sections (Knowledge, Single sign-on, Marketplace), since they look already set up.

#### H83. `closed-error` (375 by 812)

1. **What is this page for?** It is a settings overview for a company's deployment of an AI agent product. Each row shows one area and its current status: knowledge source, sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would tap "App registrations", because it is the only row showing a problem ("Could not load" in red).

3. **What do I expect to happen after that?** I expect it to open a detail page for app registrations. That page would either retry loading or show an error with more detail and a way to fix it or try again.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I guess it is the instructions given to the agents, but the subtitle "Includes your description of the knowledge base" does not tell me much.
 - "App registrations" is unclear. I cannot tell which apps are registered or with what, and the error gives no reason.
 - "Marketplace: On" does not say what the marketplace offers or what turning it on does.
 - I would skip "Single sign-on" and "Audit log". They look healthy ("Microsoft, verified", "Records kept 365 days") and need no action.

#### H84. `closed-long` (375 by 812)

1. **What is this page for?** It is a "Deployment" settings page for an admin. It lists six areas of an AI agent setup for a company: knowledge and tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status.

2. **What would I do first?** I would tap "App registrations". It is the only row in red, and it says a secret has expired and is failing for 14 people.

3. **What do I expect to happen after that?** I expect a detail page to open for app registrations. It should show the expired registration and give me a way to renew or replace the secret, so that it works again for those 14 people.

4. **What do I not understand, or would skip?**
 - "What agents are told" is vague. I guess it is the instructions given to the agents, but the title does not say so clearly.
 - "Marketplace: On" does not say what the marketplace offers or who can use it.
 - The long name "acme-copilot-production-tenant-europe-west-3-registered-by-platform-team-2026" is hard to read, and "fails for 14 people" does not say what exactly fails.
 - I would skip the rows that look healthy (Single sign-on, Audit log, Knowledge, skills & tools), as nothing there asks for action.

#### H85. `kb-unsaved` (1440)

1. **What is this page for?**
   It is a settings page that connects a deployment to one git repository. That repository stores the deployment's knowledge, skills and tools.

2. **What would I do first?**
   I would check that the repository address and access token are right, then click "Test connection". The status at the top says "Unsaved changes, still connected", so something has been edited but not saved.

3. **What do I expect to happen after that?**
   The test should check the address and token against the git host. It should then look for the three folders and fill in "the versions". If it passes, I would click "Save", and the "Unsaved changes" status should clear.

4. **What do I not understand, or would skip?**
 - **"Fills in the versions":** I can't see any version fields, so I don't know what gets filled in. They may be below the visible part of the page.
 - **"Tools" versus "Plugins":** the heading says "Knowledge, skills & tools", but the third folder is called "Plugins". I assume they are the same thing, but the page doesn't say so.
 - **"Open change requests will stop working":** the page doesn't explain what a change request is here. I'd guess pull requests.
 - **What changed:** the status says there are unsaved changes, but nothing shows which field was edited.
 - **The arrow next to the status:** I don't know what it opens or collapses.
 - **What I would skip:** the three folder names, since the page says to change them only for a repository laid out by someone else. I would also leave the repository address alone unless the repository was moved or renamed, as the warning says.

#### H86. `kb-unsaved` (1440)

1. **What is this page for?** It is a Deployment settings page for connecting one git repository that stores the deployment's knowledge, skills and tools. You give it the repository address, an access token and three folder names.

2. **What would I do first?** I would check that the repository address and access token are right, then click "Test connection". I would not click Save yet.

3. **What do I expect to happen after that?** The page should check the address and token against the git host and tell me whether it worked. It should also look for the three folders and fill in "the versions". If the test passes, I would click Save, and the "Unsaved changes, still connected" status at the top should change to a plain connected state.

4. **What do I not understand, or would skip?**
 - "Fills in the versions" is unclear. No versions field is visible, so I don't know what gets filled in or where.
 - The section is called "Knowledge, skills & tools", but the third folder is called "Plugins". I assume plugins are the tools, but the page does not say so.
 - "Unsaved changes, still connected" does not tell me what changed, or whether the old settings stay in use until I save.
 - I can't tell what the small arrow next to the status does.
 - "Open change requests will stop working" is unexplained. I assume it means pull requests in the old repository.
 - I would leave the three folder names alone, since the page says to change them only for a repository laid out by someone else.
 - I would also leave the repository address alone unless the repository was moved or renamed, as the warning says.

#### H87. `kb-unsaved` (375 by 812)

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that holds its knowledge, skills and tools. You give it the repository address and an access token.

2. **What would I do first?** I would check that the repository address is right, because the status says "Unsaved changes, still connected". Then I would click "Test connection" before saving.

3. **What do I expect to happen after that?** The test should check the address and token against the git host. It should then look for the folders and fill in the fields below, such as "Knowledge folder" and the versions. If it passes, I would click "Save" and the unsaved-changes warning should go away.

4. **What do I not understand, or would skip?**
 - I am not sure what "fills in the versions" means. No versions are visible in the screenshot.
 - "Open change requests will stop working" is unclear. I assume these are pull requests in the old repository, but the page does not say.
 - I cannot tell what was changed to cause "Unsaved changes". The page does not show whether it was the address or the token.
 - The page is cut off at "Knowledge folder", so I cannot see the fields below it.
 - I would leave the access token alone unless it needs replacing, since it is already filled in and is never shown again.

#### H88. `kb-unsaved` (375 by 812)

1. **What is this page for?** It is a deployment settings page for connecting a git repository that stores the deployment's knowledge, skills and tools. You give it the repository address and an access token.

2. **What would I do first?** I would check that the repository address is right and then click "Test connection". The status says "Unsaved changes, still connected", so something was edited and I would want to test it before saving.

3. **What do I expect to happen after that?** The page should check the address and token against the git host and look for the expected folders. It should then fill in the remaining fields below, such as the knowledge folder and the versions. If the test passes, I would click "Save" and expect the unsaved-changes notice to clear.

4. **What do I not understand, or would skip?**
 - "Fills in the versions" is unclear: I can't tell what versions these are or where they appear.
 - "Open change requests will stop working" is a term I have to guess at; I assume it means pull requests.
 - "Unsaved changes, still connected" does not say which field changed, and the token is masked, so I can't tell what is different.
 - The page is cut off at "Knowledge folder", so I can't see the fields below it.
 - I would leave the repository address alone unless the repository was moved or renamed, as the bold warning says.

#### H89. `kb-saved-restart` (375 by 812)

1. **What is this page for?** It is a deployment settings page for connecting a git repository that stores the deployment's knowledge, skills and tools. It is already connected to `git.acme.com/acme/knowledge`, and a token is saved.

2. **What would I do first?** I would click "Test connection", because the address and token are already filled in. I would not touch the repository address, since the page warns to change it only if the same repository was moved or renamed.

3. **What do I expect to happen after that?** The page should check the address and token against the host and look for the folders. It should then fill in the fields below, such as the knowledge folder and the versions, and show whether the test passed or failed.

4. **What do I not understand, or would skip?**
 - "Fills in the versions" is unclear: I cannot tell what versions it means or where they appear.
 - "Open change requests will stop working" is unclear, because nothing on the page explains what a change request is here.
 - The footer says "Saved. It applies after this deployment restarts," but I cannot see how or when a restart happens, or whether I must trigger it.
 - The Save button looks greyed out, so I assume there is nothing to save right now.
 - I would skip the access token field, since it says one is already saved.
 - The page is cut off at "Knowledge folder", so I cannot see what comes below.

#### H90. `audit-unsaved` (1440)

1. **What is this page for?** It is a "Deployment" settings page for an AI agent setup. It has sections for knowledge sources, single sign-on, the audit log, a marketplace, what agents are told, and app registrations. The Audit log section is open, and it sets how many days agent activity records are kept.

2. **What would I do first?** I would check that 90 is the number of days I really want, then click the blue Save button. The page says there are unsaved changes and records are still kept for 365 days.

3. **What do I expect to happen after that?** The "Unsaved changes" warning should go away and the status should show records are kept for 90 days. The change should apply right away, with no restart. I would also expect records older than 90 days to be removed, which likely cannot be undone.

4. **What do I not understand, or would skip?**
 - It is not clear whether saving deletes the old records (days 91 to 365) immediately or later. There is no warning or confirmation about that, so I would want to know before saving.
 - "Unset, they are kept forever" and "enter 0 to keep them forever" are a little confusing, since 0 could be read as "keep nothing".
 - "What agents are told" is vague; I can't tell what it controls without opening it.
 - "Marketplace: On" does not say what the marketplace is or what turning it on does.
 - I would skip the other sections (Knowledge, Single sign-on, App registrations), since they look already set up and nothing there asks for attention.

### The builder's readers after the last recheck, W1 to W8 (not counted)

They saw this build but for two statuses: the unsaved Audit log row said "Unsaved changes, still 365 days" (now "Unsaved changes, records still kept 365 days"), and on a fresh deployment the Audit log said "Optional, records kept forever" (now "Default, records kept forever"). So W6, W7 and W8 read wording that is gone.

#### W1. all rows closed, all well, 1440

1. It is an admin settings page for a company's deployment of the product. It lists six areas an administrator can open: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations. Each row shows its current state on the right, so the page also works as a quick status overview.

2. I would read the right-hand status of each row to check everything looks set up, then click the first row, "Knowledge, skills & tools", since it is at the top and seems to be the core connection (it shows a git address).

3. I expect the row to open a detail page or panel for that one setting, where I can see the connected repository and change or reconnect it, with a way back to this list.

4. Things I do not understand or would skip:
- "Deployment" as the title is vague. I cannot tell whether it means this install of the product, a release, or a server. Nothing says who I am or which organisation this is.
- "What agents are told" is unclear. I guess it is the instructions given to AI agents, but "Includes your description of the knowledge base" does not tell me what I can edit there.
- "App registrations: Acme Copilot and 2 more" I do not understand. I cannot tell whether these are chat apps, sign-in apps or integrations. I would skip it.
- "Marketplace: On" gives no hint what the marketplace offers or who sees it. I would skip it.
- "Knowledge, skills & tools" bundles three things under one git connection. I do not know what "skills" and "tools" are here or how they differ.
- "Microsoft, verified" is understandable, but I do not know what was verified (the domain, the connection, or a test sign-in).
- Nothing on the page says what needs my attention, if anything. Every row looks equally fine, so there is no obvious first task.
- There is no navigation, help text or back link visible, so I do not know where this page sits in the product.

#### W2. all rows closed, all well, 375

1. It is a settings page called "Deployment" for whoever administers the product in an organisation. It lists six areas to manage: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations. Each row shows its current state in one line, so the page also works as a status overview.

2. I would tap the first row, "Knowledge, skills & tools", because it is at the top and says it is connected to git.acme.com/acme/knowledge. If I came with a specific job, I would tap the row that matches it. Nothing on the page asks me to do anything: every row already looks set up.

3. I expect a detail screen for that one area to open, with a way back to this list. For the first row I expect to see the connected repository and options to change or disconnect it, and probably lists of the skills and tools.

4. Things I do not understand or would skip:
- "Marketplace: On". I do not know what marketplace this is, what is sold or shared in it, or what turning it off would do.
- "App registrations: Acme Copilot and 2 more". I do not know what an app registration is here. I guess external apps allowed to connect, but that is a guess.
- "What agents are told: Includes your description of the knowledge base". I guess this is the instruction text given to AI agents, but I do not know what else is in it or who the agents are.
- "Knowledge, skills & tools". I understand "knowledge" as the repository, but I am not sure what "skills" and "tools" mean in this product or why they sit in one row with it.
- The title "Deployment" is vague. It reads like a software release term, but the page looks like organisation settings.
- There is no back button, menu or other navigation in view, so I do not know where this page sits or how to leave it.
- I would skip Single sign-on and Audit log. They are clear and already look done ("Microsoft, verified", "Records kept 365 days").

#### W3. all rows closed, a secret expired, 1440

1. It is an admin settings page called "Deployment". It lists six areas of the setup, each as a row with a one-line status on the right: Knowledge, skills & tools (connected to a git repository), Single sign-on (Microsoft, verified), Audit log (records kept 365 days), Marketplace (On), What agents are told, and App registrations. It looks like the place where an administrator checks and changes how the product is installed for their organisation.

2. I would click the bottom row, "App registrations". It is the only one in red and it says "Secret expired: Acme Copilot fails for 14 people", so it is the one thing on the page that is broken.

3. I expect a detail page for app registrations to open, showing the Acme Copilot entry with its expired secret and a way to enter or generate a new one. After I do that, I expect the red message to go away and the app to work again for those 14 people.

4. Things I do not understand or would skip:
- "Marketplace: On" tells me nothing about what the marketplace is, what is in it, or what turning it off would do.
- "What agents are told: Includes your description of the knowledge base" is vague. I can guess it is instructions given to AI agents, but I do not know what else it includes or whether I need to do anything.
- "App registrations" is not explained. I only guess from the error that it is about apps like "Acme Copilot" that connect with a secret. I do not know what Acme Copilot is or who the 14 people are.
- "Knowledge, skills & tools" bundles three things, but the status only mentions one repository connection, so I cannot tell if skills and tools are also fine.
- The page has no intro line, no navigation and no visible buttons other than the row arrows, so I cannot tell where I am in the product or how to go back.
- I would skip Single sign-on, Audit log and Knowledge for now, since their statuses read as healthy.

#### W4. all rows closed, sign-on not verified, 1440

1. It is a settings page called "Deployment" for whoever runs this product in a company. It lists six areas, each with a one-line status: Knowledge, skills & tools (connected to git.acme.com/acme/knowledge), Single sign-on (Microsoft, sign in once to verify), Audit log (records kept 365 days), Marketplace (On), What agents are told (includes your description of the knowledge base), and App registrations (Acme Copilot and 2 more). It looks like the place to set up and check how the product is connected to the company's systems.

2. I would click the "Single sign-on" row. It is the only row with a yellow dot, and its text "Microsoft, sign in once to verify" reads like the one thing still unfinished.

3. I expect a detail page or panel for single sign-on to open, with a button to sign in with a Microsoft account. After I sign in once, I expect the yellow dot to turn green or go away and the row to say something like "Microsoft, verified".

4. Things I do not understand or would skip:
- "Marketplace: On" does not say what the marketplace is, what it sells or offers, or who can see it. I would not know whether "On" is safe.
- "App registrations: Acme Copilot and 2 more" is unclear. I cannot tell if these are apps that connect into this product, or apps this product registered somewhere else (for example in Microsoft).
- "What agents are told" is a guess for me: probably the instructions given to AI agents, but "Includes your description of the knowledge base" does not tell me what else is included or whether I need to do anything.
- "Knowledge, skills & tools" bundles three things under one git address. I understand the knowledge part, but not what "skills" and "tools" are or whether they also live in that repository.
- The title "Deployment" is a bit technical. I am not sure if this is settings for the whole company install or for one environment.
- Only one row has a status dot, so I cannot tell whether the other rows are healthy or simply have no status.
- I would skip Audit log for now. It looks fine and needs nothing from me.

#### W5. all rows closed, sign-on not verified, 375

1. This looks like an admin settings page called "Deployment". It lists six areas to set up or check for an organisation's installation: the knowledge source, sign-in, the audit log, a marketplace, what agents are told, and app registrations. Each row shows its current state in one line under the title.

2. I would tap "Single sign-on" first. It is the only row with a yellow dot, and its line says "Microsoft, sign in once to verify", which reads like the one thing still unfinished.

3. I expect a detail page for single sign-on to open, with a button to sign in with Microsoft. After I sign in once, I expect the yellow dot to turn green or go away and the row to say it is verified.

4. Things I do not understand or would skip:
- "Deployment" as a title. I am not sure if it means this installation's settings or the act of shipping something.
- "Sign in once to verify". It is not clear who must sign in (me, or any user) or what is being verified.
- "Marketplace: On". I cannot tell what the marketplace offers or what turning it on does.
- "What agents are told". I guess it is the instructions given to AI agents, but "Includes your description of the knowledge base" does not tell me what else is included or whether I can edit it.
- "App registrations: Acme Copilot and 2 more". I do not know what an app registration is here, or if these are apps allowed to connect.
- "Knowledge, skills & tools" shows a git address. I would skip it since it says "Connected" and seems fine, though I do not know what "skills" means in this product.
- "Audit log: Records kept 365 days" looks finished, so I would skip it.
- There is no back button, menu or other navigation in the picture, so I do not know how to leave this page.

#### W6. all rows closed, an edit not saved, 1440. Fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. It is a settings overview for a "Deployment" of some agent or knowledge product. Each row is one area (Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations) with its current state shown on the right and a chevron to open it.

2. I would click the Audit log row. It is the only row with a yellow dot and it says "Unsaved changes", so it looks like something there is waiting on me.

3. I expect it to open the audit log settings, showing the retention period with my pending edit still in the field, and a Save button (and probably a way to discard). After saving, I expect the row to lose the yellow dot and show the new number of days.

4. Things I do not understand or would skip:
- "Marketplace: On". I cannot tell what marketplace this is or what turning it on does.
- "App registrations: Acme Copilot and 2 more". I do not know what an app registration is here (apps allowed to connect, or apps this product is registered in).
- "What agents are told: Includes your description of the knowledge base". I guess this is the instruction text given to agents, but I cannot tell what else is in it or whether I need to act.
- "365 days" does not say what it measures. I assume it is how long audit entries are kept, but the row does not say so.
- The page does not tell me what the unsaved value is, or who made the change. I would skip the other rows since they all read as fine (connected, verified, on).

5. 365 days is in force right now. The row says "Unsaved changes, still 365 days": the word "still" tells me the edit has not been applied and the old value holds. The yellow dot marks the pending change. The new value is not shown on this page.

#### W7. all rows closed, an edit not saved, 375. Same fifth question.

1. It is a settings overview called "Deployment". It lists six areas an administrator sets up for the whole installation: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations. Each row shows a one-line status and an arrow to open it.

2. I would tap the "Audit log" row. It is the only row with a yellow dot and it says "Unsaved changes", so it looks like the one thing that needs attention.

3. I expect a detail page for the audit log to open, showing the edit that was started but not saved, with a way to save it or throw it away. After saving, I expect the yellow dot to go and the row to show the new value.

4. Things I do not understand or would skip:
   - "Audit log ... 365 days": the page does not say what the 365 days are. I guess it is how long log entries are kept, but that is a guess.
   - I cannot tell what the unsaved change is, what the new value would be, or whether it is my change or someone else's.
   - "Marketplace: On": I do not know what the marketplace offers or who it is on for.
   - "What agents are told: Includes your description of the knowledge base": I guess this is instruction text given to AI agents, but I do not know what else it includes or which description it means.
   - "App registrations: Acme Copilot and 2 more": I do not know what a registered app is here or what it is allowed to do.
   - "Knowledge, skills & tools: Connected to git.acme.com/acme/knowledge": I understand it points at a git repository, but not what "skills" and "tools" are in this product.
   - "Single sign-on: Microsoft, verified" reads as done, so I would skip it.
   - "Deployment" as a title is a bit vague. It could mean this installation's settings or a release of software.

5. 365 days is in force right now. The Audit log row says "Unsaved changes, still 365 days" next to a yellow dot. "Unsaved" tells me the edit has not been applied, and "still" tells me the old value of 365 days keeps applying until someone saves. The page does not show the pending new value, and it does not say what the 365 days measure.

#### W8. all rows closed, a fresh deployment, 1440

1. This looks like an admin settings page for setting up a deployment of the product. It lists six areas to configure: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations. Each row shows its current state on the right and a chevron to open it. Only the first one is set up (connected to git.acme.com/acme/knowledge). The other five are marked "Optional".

2. I would click the first row, "Knowledge, skills & tools", because it is the only one that is not optional and it is already connected, so I would want to check what it is connected to. If I trusted that, I would open "What agents are told" next, because "no description of the knowledge base" reads like something missing.

3. I expect the row to open a detail page or panel for that one setting, with a form or more options and a way back to this list. For the first row I expect to see the git repository details and maybe a way to change or disconnect it. For "What agents are told" I expect a text box where I write a description of the knowledge base.

4. Things I do not understand or would skip:
- "Deployment" as a title does not tell me what is being deployed or whether this page is setup, settings or status. There is no intro line, no navigation and no primary button, so I cannot tell if I am done or not.
- "Marketplace: Optional, off". I do not know what the marketplace sells or holds, or what turning it on does. I would skip it.
- "App registrations: Optional, no apps registered". I cannot tell which apps (chat apps, OAuth clients, something else) or why I would register one. I would skip it.
- "Audit log: Optional, records kept forever". This is confusing: it says optional, but also says records are kept, so I cannot tell if it is on or off.
- "What agents are told" is an unusual label. I guess it means instructions given to AI agents, but I do not know which agents.
- "Knowledge, skills & tools" bundles three things under one git connection. I do not know what "skills" and "tools" mean here.
- "Optional" is repeated on five rows with no hint about which, if any, is recommended.
