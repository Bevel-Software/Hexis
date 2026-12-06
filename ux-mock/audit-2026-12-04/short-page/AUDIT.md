# UX audit: Hexis, the shorter Deployment page with "App registrations" (mock)

**tl;dr:** Not done, but close, and nothing left needs the owner. The first screen does what the owner chose: six closed rows on one screen, one status each, and the expired secret is the only colour. Every fresh reader of that screen opened App registrations first, and every reader of the open row pressed "Extend 1 year" on the right registration. Three things stop it. The rows open without closing each other, so two clicks give two filled buttons on one screen and six clicks give back the 3.2 screen page (F44). Four row statuses do not read as states, and 13 of 40 fresh readers stumbled on more than one of them (F45, F46, F48, with F47). The new "Save" per section has no drawn result, and the product's own link into Marketplace lands on a closed row (F49, F51). The App registrations section itself and its dialogs pass their checks and their reads.

**Verdict:** Not done, 5 of 8. Rows 4, 5 and 6 fail. Row 4 on one finding (F44). Row 5 on the wording of four statuses and one field label. Row 6 because the per-section Save was not demonstrated and one link lands wrong.

**The one thing:** An admin opens Deployment for one thing at a time, sees on one screen what is set and what needs them, and opens that one row. For this request the one thing inside it is: see that a secret expired, and extend or replace it.

**The aim:** "A proper interface where an admin can set these registrations up, see when a secret expires, extend it or issue a new one", on "the shorter page": every section a closed row with a title and one status, so the page fits one screen; no line at the top; one line under each registration; "Register app" as one button that opens a dialog (all decided by the owner). **Met?** Yes for what was decided. The page fits one screen in every closed state at 1440 by 900 and at 375 by 812. All four jobs are drawn with their confirm, waiting, failure and result states.

**Keep:**
- Six rows, one status each, one screen. The red status is the only colour on the closed page.
- "Unsaved changes" with its dot on a closed row. Both readers who saw it opened that row to save.
- "Save" at the end of its own section. The two readers asked what it saves both said: this section only. So did one of the earlier reads.
- "Extending keeps the same secret." Seven readers used it to say nothing changes in Copilot.
- One line per registration, with the people count only on the broken one and in the two confirms.
- The Register dialog: focus starts on Name, Register is off until a name is typed.
- The secret dialogs, "Show setup values" and both confirms, as carried over.

**Cut list:** One item. While the App registrations row is open, its head still says "14 people affected" in red, four lines above the registration that says it again in red (F58).

**Move list:** Nothing.

**Fix list:**
1. Rows close each other, as the rows on External agent access do (F44).
2. Reword four statuses so each reads as a state: Marketplace, App registrations, the three "not set" statuses on a fresh deployment, and the quoted description (F45, F46, F48, F47).
3. Draw what "Save" shows while saving, after saving and after a failure, and give it a place in view in the two long rows (F49).
4. A link that names a section opens that row (F51).
5. In the Register dialog, say when a redirect URL is needed (F52).

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | Four of four readers of the closed page with an expired secret (A1, A2, B13 at 1440; C1 at 375) call it an admin settings page with a status per row and open App registrations first. Readers of the open row (A5, A6, C18) press "Extend 1 year" on Acme Copilot. After extending (B9) the reader moves to the next registration. In the busiest state (C5) the reader copies the secret first. All match the task map. [Blurred first screen](annotated/squint-closed-1440.png) |
| 2 | Aim met | Pass | Measured: all seven closed states fit one screen (the last row ends at y 405 of 900 at 1440 and 700; at y 424 to 480 of 812 at 375). Today's page is 3.18 screens. Set up, see expiry, extend and new secret are drawn with confirm, waiting, failure and result. No line at the top; one line under each name (measured, one line at 1440 and 700); "Register app" opens a dialog. Only four mock files differ from 0.44.0 |
| 3 | One reader, one job | Pass | The page and the section render only in the admin branch (`DeploymentPage.tsx`). Everything starts behind a closed row. Nothing on the page belongs to another reader |
| 4 | One focus | **Fail** | F44. Rows open without closing each other. Measured: six clicks leave six rows open and a page of 3.22 screens at 1440 (3.36 at 700, 4.56 at 375 by 812). Two clicks on a fresh deployment put two different filled actions and 120 words of help on one screen ([picture](annotated/f44-two-filled-1440.png)). With Audit log and App registrations open, the blurred picture leads with a blue "Save" nobody needs ([blurred](annotated/squint-two-open-1440.png)). Each state taken alone passes: no choice, nothing to copy, at most one filled action |
| 5 | Little to read | **Fail** | 13 of 40 fresh readers list more than one thing they did not understand inside the proposal. All 13 are about the closed rows' statuses: Marketplace (F45), what App registrations counts (F46), which rows a fresh deployment needs (F48). No reader lists more than one item inside the App registrations section or its dialogs. Reading load is inside the budget: 20 words of help in the open section, 10 in the Register dialog. One item on the cut list (F58) |
| 6 | Actions tell the truth | **Not demonstrated** (counts as not passed) | The new "Save" per section does nothing in the mock, and no saving, saved or failed state is drawn for it (F49). The product's own link `/deployment#marketplace` lands on a closed Marketplace row (F51, observed). Everything that is drawn in App registrations tells the truth: Register is off until a name is typed (driven), both costly menu actions have a named confirm that says who is cut off, a refused copy keeps its message and selects the secret (driven), an allowed copy says "Copied" (driven) |
| 7 | The edges hold | Pass | No cut text, no sideways scroll, no console error and no control without a name in 153 captures at 1440, 700 and 375. Empty, error and long names are drawn and hold. Keyboard: six Tab stops in page order, Enter and Space open and close a row, focus stays on the row head with a ring. Tab stays inside every dialog. Escape closes both confirms. Two P3 findings at 375 only (F56, F57) |
| 8 | Craft and consistency | Pass | Built like the sibling page, External agent access: the same shell width (48rem), no outer card, the same row (13px semibold title, 11.5px muted status, faint 14px arrow, 12px between rows). Titles on x 377, statuses end on x 1041, arrows on x 1049 in all six rows. Inside the open row: both "Extend 1 year" on x 904, the three menu buttons on x 1022, "Save" ends on x 1063 with the list. P3 findings only (F59, and F56 at 375). That the rows do not close each other, unlike the sibling's, is counted once, under row 4 |

This is a review rubric, not a usability score or a customer verdict.

**How rows 4, 5 and 6 were judged, plainly.** Row 4 follows the bar's own test: open every row without closing any, and judge the stacked screen like any other state. Row 5 is counted per reader, as every earlier recheck of this design did, and only inside the proposal (the row frame with its statuses, and the App registrations section). Row 6 is a judgment on how to apply "a row that was not demonstrated counts as not passed": the earlier rechecks passed this row on drawn states while some secondary states were missing. Here the control that is missing its states is the proposal's own new main control for five sections, so the row is not passed. Judged on drawn states only, row 6 would still hold one observed miss (F51).

| Budget (worst state named per line) | Here | Today's page (reference) | Pass at | Fails at |
| --- | --- | --- | --- | --- |
| Reading load, words | Closed page: 1 counted, 26 words of status in six rows, 42 words on the page. App registrations open: 20 words of help (49 counted with the list's data; 59 in `long`). Register dialog: 10. Secret dialogs: 34 and 36. "Show setup values": 53, most of it the decided labels. **Stacked: 108 (`two-open`), 120 (`x-fresh-audit-marketplace`), 213 (`all-open`, first screen)** | 202 on the first screen, 563 on the page | 40 | more than 60 |
| Sentences of help per open group | 2 in App registrations when something can be extended, 1 otherwise. 0 in the Register dialog. 2 lines in the secret dialogs | 2 to 9 per section | 1 | 3 |
| Choices before the action | 0 in every state | 0 | 1 | 2 |
| Things to copy in view | 0 on the page. 1 in the secret dialogs. 5 and 6 in the decided states (`values`, `reveal-values`), not counted | 0 | 1 | 3 |
| Kinds of filled action | 0 on the closed page and in App registrations. 1 in an open form row (Save), in the Register dialog and in the secret dialogs. **Stacked: 2 (`x-fresh-audit-marketplace`: Save and Mark as registered)** | 1 (Save and continue, 2.8 screens down) | 1 | 2 |
| Outlined actions competing | 2 kinds in App registrations (Extend 1 year, Register app; Retry and Register app in `error`). 1 in the sign-on and knowledge rows | 1 | 2 | 4 |
| Text sizes | 3 on the closed page (15, 13, 11.5). 4 in the open App registrations row (13, 12.5, 11.5, and 14 for the "⋯" glyph only). Still 4 in `error`, where the product's failure banner brings 13.5 and there is no glyph. 5 only in a stacked state (`two-open`) | 3 | 4 | 6 |
| Screenfuls | 1.0 closed, at every size. 1.0 with App registrations open at 1440 and 700, 1.12 at 375 by 812. **Stacked: 3.22 at 1440, 3.36 at 700, 4.56 at 375 by 812** | 3.18 at 1440, 3.88 at 375 | 1 | more than 1.5 |

Between pass and fail the auditor decides. Two sentences of help in the open section hold, as in every earlier recheck: one says what the section is for, the other is the sentence readers use before they press Extend. The existing sections opened alone hold far more than the budget (212 words in Knowledge, skills & tools, 119 to 125 in Single sign-on). That is the product's page as it ships: reported under F60 and not counted.

### Cold reads

Forty-four fresh reads were run for this audit, on pictures taken for this audit, of the current build (`bbe44716`). Each reader was a fresh model started with the local `claude` command in a new empty working folder that held only `screen.png`, with a new empty home folder, standard input closed, the two extra-directory variables unset and no MCP servers. Each got the bar's four questions and nothing else. Eight got a fifth question, and five got one question only; these are named in the table. Answers were written outside the readers' folders. After the run every folder held only `screen.png`. The reader list is in `cold-reads/readers.tsv`, the questions in `cold-reads/prompts/`, every answer word for word in Appendix A.

Counted, per reader: only what the reader did not understand inside the proposal. Not counted, as in the earlier rechecks: a closed menu or row the reader would skip; the page behind a dialog; what an existing section's title means; the inside of an existing section; the owner's decisions (the name "App registrations", "Extend 1 year", Microsoft's labels, the five values and the closed row that holds them); a right guess. Readers took the product for a setup of Claude because the Marketplace status names Claude; that is not counted either.

Codes: **M** the Marketplace status (F45). **A** what the App registrations status counts (F46). **O** which rows a fresh deployment needs (F48). **K** "Kept forever": a log or a setting (F48). **U** "unverified": broken or not confirmed. **S** the saved value hidden by "Unsaved changes" (F50). **B** Save below the screen (F49). **R** the redirect label (F52). **V** "Show setup values" (F53). **T** "Try again" (F54). **Q** the quote called cut off, with a right guess of what the row is (F47, listed but not counted).

| Reader | Picture (width) | Purpose and first action | Not understood, the proposal's | Decided, existing, or not counted |
| --- | --- | --- | --- | --- |
| A1 | `closed` (1440) | Settings with a status per row. Opens App registrations | **2**: M, A (affected how) | Q |
| A2 | `closed` (1440) | Same | **2**: M, A (what the 14 have lost) | Q |
| A3 | `closed-fresh` (1440) | Setup page. Opens What agents are told | **3**: M, A (needed or not), O | Title of What agents are told |
| A4 | `closed-fresh` (1440) | Same | **4**: M, A, O, K | Title of What agents are told |
| A5 | `apps-open` (1440) | Presses Extend 1 year on Acme Copilot | 0 | Q. Decided: the year from today or from the old date; extending an expired secret. Closed menus |
| A6 | `apps-open` (1440), fifth: change anything in Copilot? | Same. Answers "No", from "Extending keeps the same secret." | 0 | Q. Decided: from today or the old date. Closed menus |
| A7 | `apps-menu` (1440) | Closes the menu, presses Extend 1 year on Acme Copilot | 1: V | New secret against Extend: guessed right |
| A8 | `apps-menu` (1440), fifth: Extend against New secret | Same. Tells the two apart, from "Extending keeps the same secret." | 1: V | Whether an expired secret can be extended: guessed right |
| A9 | `apps-confirm-secret` (1440) | Cancels: the test secret has 12 days left | 0 | Behind the dialog. Where to paste: the next dialog says |
| A10 | `apps-confirm-secret` (1440) | Cancels, same reason | 0 | "4 people affected": cut by the dialog |
| B1 | `closed-unsaved` (1440) | Opens Audit log, expects to save or discard | **2**: M, A (3 active: which apps) | Q |
| B2 | `closed-unsaved` (1440), fifth: what "Unsaved changes" means | Same. Says the edits are not in effect yet and are saved inside the row | **2**: M, A | Q |
| B3 | `closed-soon` (1440) | Opens App registrations (the dot) | 1: M | Q. Which apps: the name |
| B4 | `closed-ok` (1440) | Opens What agents are told: "the only row whose summary is cut off" | **2**: M, A (3 active) | Q, and it set the first action |
| B5 | `closed-error` (1440) | Opens App registrations: "Could not load" | 1: M | Q |
| B6 | `closed-unverified` (1440) | Opens Single sign-on (the dot) | **3**: M, A (3 active), U | Q. Knowledge row's title |
| B7 | `apps-register-form` (1440) | Types a name | 1: R (when it is needed, what Copilot means here) | Behind the dialog |
| B8 | `apps-other` (1440) | Checks the fields, presses Register | 1: R (fill it or leave it) | Behind the dialog. Sample data |
| B9 | `apps-extended` (1440) | Presses Extend 1 year on the test registration | 1: M (who the people are) | Q. Closed menus |
| B10 | `apps-extend-failed` (1440) | Presses Extend 1 year again | 1: T | Why it failed: not said by any product failure line. Closed menus |
| B11 | `apps-fresh-empty` (1440) | Opens What agents are told | **3**: M, O, K | Title of What agents are told |
| B12 | `apps-error` (1440) | Presses Retry | 1: M (which people, where) | Q. Knowledge row's title |
| B13 | `closed` (1440), fifth: what each status says | Opens App registrations. Reads five statuses as "no action", one as "a problem to fix" | **2**: M, A (affected how) | Q |
| B14 | `closed-fresh` (1440), fifth: what each status says | Opens What agents are told. Reads "yet" as a hint to add | **3**: M, A (needed or not), O | Title of What agents are told |
| C1 | `closed` (375 by 812) | Opens App registrations | 1: A (cannot judge how serious) | Q. Knowledge row's title |
| C2 | `closed-soon` (375 by 812) | Opens App registrations | 1: M | Q |
| C3 | `closed-fresh` (375 by 812) | Opens What agents are told | **2**: M, A (needed or not) | Title of What agents are told |
| C4 | `apps-reveal` (1440) | Copies the secret, then Done | 0 | Behind the dialog. Skips the closed row: it says the values are also under the menu |
| C5 | `apps-reveal-values` (1440) | Copies the secret, then the five values | 0 | Decided: where each value goes in the portal, the token label, Scope |
| C6 | `apps-reveal-other` (1440), fifth: paste anything else? | Copies the secret. Answers "No", from "Not changed" | 0 | Behind the dialog |
| C7 | `apps-reveal-other` (1440), that question only | "No. Only the client secret" | 0 | |
| C8 | `apps-values` (1440) | Opens the portal link, copies each value | 0 | Decided: the token label, Scope. Whether a new secret breaks the old one: its confirm says |
| C9 | `apps-confirm-remove` (1440) | Cancels: still in use two hours ago | 0 | "4 people affected": cut by the dialog |
| C10 | `audit-unsaved` (1440), fifth: what does Save save? | Checks 90, presses Save. "The Audit log retention setting" | 1: S | Existing: no unit beside the field, no warning about deleting |
| C11 | `two-open` (1440), fifth: what does Save save? | Presses Extend 1 year. "The audit log retention period", not the other sections | 0 | Q. Existing: no unit |
| C12 | `sso-unverified` (1440) | Presses Test sign-in configuration | 0 | Existing: test before or after saving; the redirect address |
| C13 | `told` (1440) | Opens the platform message, then Edit description | **2**: M (who the people are), A (3 active) | Existing: the section's own words |
| C14 | `marketplace` (1440) | Opens the registration steps to check | 0 | Existing: the section's own words. Marketplace against App registrations: the two names |
| C15 | `apps-reveal` (1440), one question: where to paste | Names the portal, its address and the page | 0 | Decided: the portal's own menu path |
| C16 | `apps-reveal` (1440), one question: if lost | "Use New secret in the menu on its row" | 0 | |
| C17 | `apps-values` (1440), one question: where is the secret | "Not on this page. Close, then New secret in the row's menu" | 0 | |
| C18 | `apps-open` (375 by 812) | Presses Extend 1 year on Acme Copilot | 0 | Q. Closed menus. How extending an expired secret works: guessed right |
| C19 | `kb` (1440) | Presses Test connection | 1: B ("I see no Save button") | Existing: the section's own words |
| C20 | `apps-ok` (1440) | Looks at the list; would press Register app for a new agent | 1: M | Q. Closed menus. What happens when a secret expires |

Thirteen readers list more than one item: A1, A2, A3, A4, B1, B2, B4, B6, B11, B13, B14, C3, C13. Row 5 fails. Counted the softer way, with every "3 active: which apps" put down to the decided name instead of the status, nine readers still list more than one (A1, A2, A3, A4, B6, B11, B13, B14, C3). Per item: M 19 readers (10 could not tell whether it is a setting that is on, 4 more asked who the people are, 5 asked what registering gives). A 13 readers. O 4 readers, and all five readers of a fresh deployment opened "What agents are told" first. Q 18 readers. R 2, V 2, K 2, and S, T, U, B one each.

**Purpose and first action against the task map.** They match in every state that asks for something: the red status (A1, A2, B13, C1), the dot for a secret that expires soon (B3, C2), the dot for an unsaved edit (B1, B2), the dot for sign-on (B6), "Could not load" (B5). In the two states that ask for nothing, the wording picks the first action instead: "No description yet" on a fresh deployment (five of five readers, F48) and the cut quote on a healthy one (B4, F47). All 15 readers of an all-closed page expected a row to open a detail page or panel; it opens in place (F59).

**The builder's twelve earlier reads** (S1 to S8, T1 to T4) are printed in Appendix A as they came. They saw earlier wording, so they are not counted for the verdict. What they add: the same first actions (the red row, the dotted row, "No description yet" in T2), the same question about the arrow (S2, T2: "the arrow suggests it goes somewhere"), and the history of two statuses. Marketplace was "Registered with Claude", then "Skills as Claude plugins, registered", and readers asked what was registered and where; the current wording answers that and loses the state. App registrations was "1 secret expired", then "1 secret expired, sign-ins fail", which one reader read as contradicting "Single sign-on: Microsoft, verified"; the current "14 people affected" avoids that and loses what happened.

It is a proxy for a first-time reader, not a user test.

### The best version

Repairs, not a redesign. The shape the owner chose is right and is built.

- **As it opens:** six closed rows, a title and one status each, on one screen. Nothing else. A status is a state in a few words, and starts with the state: "On", "Not set up", "3 agents", "1 secret expired". Colour only where the admin is needed.
- **One row open at a time.** Opening a row closes the one that was open. A row that closes with an edit says "Unsaved changes". A link that names a section arrives with that row open.
- **An open form row** shows its fields and one Save that appears, in view, once something has changed; the row says what it did after.
- **App registrations open:** as built. The list, one line under each name, one "Extend 1 year" where a secret runs out, the rest under the menu, "Register app" as a dialog.
- **Leaves the page:** nothing.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `bbe44716`, on version 0.44.0. The mock page `mock-app-reg.html?<query>` on the dev server that was already running. It was not restarted.
- **What the mock is:** the real Deployment page on canned data (every `/api/` call is stubbed in the page), with the new section mounted through the page's own slot. The mock then rearranges the rendered page in the browser into rows. A product version would build the rows into the page.
- **What works in the mock:** the rows open and close for real, by click and by keyboard, independently of each other. The fields inside the existing sections are the real form and take typing.
- **What is static:** the per-section "Save" does nothing. Typing in a field does not change that row's status; the unsaved status is drawn only by `u=audit`. The App registrations buttons do nothing; its states are reached by `s=`. The buttons inside the existing sections call stubs and are not part of the proposal.
- **Scope:** the proposal is the row frame around all six sections (heads, statuses, opening and closing, the per-section Save, the page with no outer card) and the whole App registrations section with its menu and dialogs. The inside of the five existing sections is the product as it ships; findings only about it are in F60, marked "existing product, report only", and fail no row.
- **States, 46 and three extra:** the closed page in seven states; each existing section open; two rows open; all six open; a fresh deployment with three rows open one at a time; App registrations open in 21 states with every dialog; today's page as the reference. Each at 1440, 700 and 375 by 900, and the closed page and two open states at 375 by 812. Three more stacked states were added (`x-`).
- **Driven:** every row head by click, in order, without closing; Tab through the closed page; Enter and Space on a head; Tab into an open row and back; typing into Audit log, closing, opening again, reloading; the link `#marketplace`; hover; every dialog's first focus, Tab trail and Escape; Register enabling; both dialog fields typed and read back; the closed row after New secret opened by a click; a copy refused and a copy allowed.
- **Who audited:** a fresh reviewer who did not build the screen and saw none of the builder's notes or pictures. Read: the request and the owner's decisions as given, the earlier audits in this folder's parent, the builder's twelve cold-read answers with their pictures, and the code of the mock, the Deployment page and External agent access.
- **Files:** `make-plan.mjs` writes `plan.json` and `plan-phone.json`; `plan-extra.json` holds the three extra stacked states. `check-rows.mjs` (the row frame) and `check-apps.mjs` (the section and its dialogs, with the earlier findings' checks) wrote `measures/rows.json` and `measures/apps.json`. `annotate-spec.json` draws the marked pictures. `cold-reads/` holds every answer, the questions and the reader list.

## 3. Against the reference and the sibling

The reference is the Deployment page as it ships (`s=today`). The sibling is External agent access, the product's one page that already uses closed rows with a status. The sibling could not be opened on this dev server (it serves only the mock page), so it is compared from its code (`ExternalAgentAccessPage.tsx`, `MoreRow.tsx`, `PageShell.tsx`) and its own test.

![Today's page and the shorter page, first screens at 1440](annotated/pair-today-closed-1440.png)

| Shape | Today's page | The shorter page | External agent access (from code) | Same, on purpose, or by accident? |
| --- | --- | --- | --- | --- |
| Jobs on the page | Five, all open at one weight | Six, all closed | One open, two closed rows | Different on purpose: the owner |
| Steps to finish the lead job (extend a secret) | Not possible | Open the row, press Extend 1 year | | New |
| Choices asked of the reader | 0 | 0 | 0 | Same |
| Section headings | 4 at 15px, the size of the page title, and one small capital label | 6 row titles at 13px | Row titles at 13px | Same as the sibling, on purpose |
| Words on the first screen, and in total | 202 counted; 563 | 42; 42 | | Different on purpose |
| Filled actions | 1, at the end of the form | 0 closed; 1 per open form row | 1 | Different on purpose; see F44, F49 |
| Column width, where the title starts | 896px shell with one outer card; sections 672px wide; title at x 296 | 768px, no outer card; title at x 360 | 768px, no outer card | Same as the sibling, on purpose. The title moves 64px from today's place to where the other settings pages have it |
| Page height in screenfuls | 3.18 (1440), 3.88 (375) | 1.0 closed; 3.22 and 4.56 with every row opened | About 1 | Closed: on purpose. Stacked: by accident (F44) |
| How the page ends | "Save and continue" after the last field | The last row | The last row | On purpose |
| Do open rows close each other | No rows | No | Yes: both rows share one group, and the product's test pins it | **Different, and not decided by the owner (F44)** |
| What a closed row says | No rows | Always a status | A status only when there is one to give ("2 active", "Could not load") | Different on purpose: the owner asked for a title and one status |

**The parts.** The row is the sibling's card row, class for class: the same border, radius and surface, the same head padding, title weight, status size and colour, the same arrow that turns a quarter when the row opens, the same 12px between rows. Inside the open App registrations row the buttons, the menu, the confirm and the dialogs are the product's own components.

![Today's whole page beside the shorter page with all six rows opened](annotated/pair-today-allopen-tall-1440.png)

With every row opened and none closed, the shorter page is today's page again, 34px longer.

## 4. The three most important conclusions

### 4.1 As it opens, the shorter page does its job

Measured: one screen in every closed state at every size, 42 words, three text sizes, one colour. Observed in fresh reads: every reader of a state that needs the admin went to the right row first, on a wide screen and on a phone, and every reader of the open row took the right action and expected the right result. The decisions the owner made hold up.

### 4.2 It stays short only if the reader closes rows by hand

The rows are independent, so the page grows with every row opened. Two clicks reach two filled actions on one screen. Six clicks rebuild the page the owner called very long, and move the expired secret's status 2.8 screens down with no line at the top to point at it. The product's own closed rows close each other, and the bar asks for exactly that. One small change removes the whole class.

### 4.3 The statuses now carry the page, and four of them are not yet statuses

On the long page a section explained itself. On the short page six statuses are all an admin sees. Readers read the plain ones without a pause: "Connected to...", "Microsoft, verified", "Kept 365 days", "1 secret expires in 12 days", "Unsaved changes". They stumbled where a status describes instead of stating ("People can add skills as Claude plugins"), counts without saying what ("14 people affected", "3 active"), quotes instead of stating, or marks only some optional rows as optional. Each is a wording fix.

## 5. Task map

| Surface and state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All rows closed, a secret expired (`closed`) | Admin | See what needs them | The red status on App registrations | Open that row | The row, open | Five calm rows | F46 |
| A secret expires soon (`closed-soon`) | Admin | The same, with time | The dot on App registrations | Open it now or later | | | None |
| All well (`closed-ok`) | Admin with an errand | Change one setting | Nothing leads | Open the row they came for | | | F45, F47 |
| A fresh deployment (`closed-fresh`) | Admin after first setup | See what is set | Nothing should lead | Open what they want | | | F48: "No description yet" leads |
| Sign-on not verified (`closed-unverified`) | Admin | Finish sign-on | The dot on Single sign-on | Open, test | | | None in the frame |
| An edit not saved (`closed-unsaved`) | Admin | Finish the edit | The dot on Audit log | Open, Save | Not drawn | | F49, F50 |
| The list did not load (`closed-error`) | Admin | Get the list | "Could not load" | Open, Retry | Not reached | | F55 |
| An existing row open | Admin | Change one setting | Its fields | Save, or the section's own button | Not drawn | The other rows, closed | F49; F44 once a second row opens |
| App registrations open, a secret expired | Admin | Get sign-ins working | The red line on that registration | Extend 1 year | The green line; the head changes to the next thing | The hint, the other registrations | F58 |
| Extending; extend failed | Admin | Wait; try again | The registration's line | None; Extend 1 year again | | | F54 |
| All well; none yet; did not load | Admin | Look; add; retry | The list; Register app; the banner | | | | None |
| The menu | Admin | A rarer action | The menu | Pick | A confirm or a dialog | | F53 |
| New secret confirm; Remove confirm | Admin | Decide | The sentence | Cancel, or the named action | The secret dialog; not reached | | None |
| Register dialog | Admin | Add an agent | Name | Register | The secret dialog | The redirect field | F52 |
| Secret dialog, after Register and after New secret | Admin | Save the secret | The secret | Copy, then Done | The new registration first in the list | The closed row of values | None |
| Show setup values | Admin | Paste the values | The values | Copy each, Done | | The note on the secret | None |

## 6. Findings

Each finding says where it belongs: **in the proposal** (the builder fixes it in the mock), **existing product** (report only), or **the owner's decision**. None of the new findings is the owner's.

### F44. Rows open without closing each other, so they pile up (P1, Measured). In the proposal

![Two rows opened on a fresh deployment: two filled actions on one screen](annotated/f44-two-filled-1440.png)

![All six rows opened: 3.2 screens, the expired secret 2.8 screens down](annotated/f44-all-open-tall-1440.png)

![Audit log and App registrations open together](annotated/f44-two-open-1440.png)

Opening a row never closes another. Clicking the six heads in order leaves six rows open: 2898px at 1440 (3.22 screens), 3023px at 700, 3701px at 375 by 812. That is today's page again. Two clicks are enough to break a budget: Audit log and Marketplace open on a fresh deployment show two different filled buttons and 120 words of help on one screen. With Audit log and App registrations open, the blurred picture leads with the blue Save of a row nobody edited, and the expired secret comes second. With Knowledge or Single sign-on left open, the red status of App registrations is off the first screen, and the line at the top that used to say so is gone by decision. The sibling page's rows are one group and close each other; the product's own test holds them to it. P1 by the bar's rule: closed rows must close each other, and a stacked screen is judged like any other state. The mock's code says the rows are independent on purpose. No decision of the owner covers it: the owner chose that every section starts closed.

**Smallest change:** make the six rows one group, as `MoreRow` does with `group`: opening a row closes the open one. A row that closes with an edit keeps "Unsaved changes" (already drawn). Keep the clicked head where the reader's pointer is when a tall row above it closes.

**Acceptance:** at 1440, 700 and 375, click the six heads in order without closing any; after each click `section.mock-row[data-open]` counts 1. `check-rows.mjs` prints the count per click (`stackOpen`); today it prints 1,2,3,4,5,6. The clicked head's top is inside the window after each click.

### F45. The Marketplace status reads as a description, not a state (P1 by the bar's rule, Observed). In the proposal

![The three statuses readers could not read, marked](annotated/f45-f46-f47-closed-1440.png)

Registered: "People can add skills as Claude plugins". Ten readers could not tell whether that is a setting that is on or just a description (A1, A2, B1, B2, B3, B4, B5, B6, B13, C2). Four more asked who the people are or where they add them (B9, B12, C13, C20; B4 asked both). Not registered: "Optional, not registered with Claude". Five readers could not tell what gets registered or what it gives (A3, A4, B11, B14, C3). The two earlier wordings failed the other way: readers asked what was registered and where. The row has to say both in a few words: the state first, then what it does.

**Smallest change:** start with the state word and keep the gain of the current wording. For example "On: people can add skills as Claude plugins" and "Off: skills are not offered as Claude plugins". The builder picks the words.

**Acceptance:** of three fresh readers of `closed-ok` and two of `closed-fresh`, none lists the Marketplace status under question 4, and a reader asked what each status says answers "it is on" or "it is off".

### F46. The App registrations status counts without saying what (P1 by the bar's rule, Observed). In the proposal

"1 secret expired, 14 people affected": three of four readers of that picture asked affected how, locked out or one feature lost (A1, A2, B13); the fourth could not judge how serious it is (C1). "3 active": five readers asked three what (B1, B2, B4, B6, C13). "None yet": four could not tell what there is none of, or whether they need one (A3, A4, B14, C3). The open row's own line says it plainly: "none of its 14 people can sign in". The rule this breaks is in the team's heuristics: every number says what it counts. The name of the row is the owner's and stays; the status is where the missing words can go.

**Smallest change:** say what happened to the people, in the open row's words, and say what is counted. For example "1 secret expired, 14 people cannot sign in", "3 agents registered", "No agents registered". Check the first against "Single sign-on: Microsoft, verified" in a fresh read: an earlier wording with "sign-ins fail" was read as a contradiction by one reader.

**Acceptance:** of three fresh readers of `closed` and two of `closed-ok`, none asks what "affected" means or what the number counts, and none reads the row as a problem with single sign-on.

### F47. The quoted description is cut at a word and reads as unfinished (P2, Observed). In the proposal

"What agents are told" shows the start of the description in quotes, cut with "…". Eighteen readers said the preview is cut off and so does not tell them what the row is; each then guessed right, so it is not counted for row 5. On the healthy page the one reader with no errand opened this row first, "the only row whose summary is cut off" (B4). An earlier wording, "Platform message and your description", was not understood either. The fresh state's "No description yet" is understood by everyone.

**Smallest change:** state it the way the fresh state does, and let the quote go: for example "Your description, 114 characters", or "Description set".

**Acceptance:** of three fresh readers of `closed-ok`, none says the status is cut off, and none opens this row first.

### F48. On a fresh deployment two rows say "Optional", so the others read as required (P1 by the bar's rule, Observed). In the proposal

![A fresh deployment, the four statuses marked](annotated/f48-closed-fresh-1440.png)

Single sign-on and Marketplace say "Optional". "What agents are told" says "No description yet" and App registrations says "None yet". All five readers of a fresh deployment opened "What agents are told" first. Two said why in the same words: "the most important unfinished item that is not marked optional" (A3, A4). A third: "the only unfinished row not marked optional" (B11). The description is optional too: its own section says agents get the platform message without it. Four readers asked which rows are required and when setup is finished (A3, A4, B11, B14). Two could not tell whether "Audit log: Kept forever" is the log or a setting they can change (A4, B11).

**Smallest change:** mark all four the same way, or none. For example "Optional, no description yet" and "Optional, no agents registered"; or drop "Optional" from all and keep the plain state.

**Acceptance:** of three fresh readers of `closed-fresh`, none calls a row required, none lists "which rows are required", and they do not all open the same row first for that reason.

### F49. The per-section Save is half drawn (P2, Measured and not demonstrated). In the proposal

![Audit log open: with no edit, and with an edit not saved](annotated/pair-audit-clean-unsaved-1440.png)

![Knowledge, skills & tools opened at 1440 by 900](annotated/f49-kb-1440.png)

Four symptoms of one missing rule: what the section's Save does and shows in each state.

1. **No result is drawn.** Save does nothing in the mock. There is no state for saving, saved, or failed. The existing form answers a save with banners at the top of the form ("Saved. This deployment needs a restart ...", "Not saved. ..."). Where those go when Save sits inside a row, possibly a screen below them, is not drawn.
2. **It looks the same with and without an edit.** Measured: in `audit` and in `audit-unsaved` the button is the same enabled, filled blue. An admin who opens a row only to look meets a filled Save with nothing to save. The product's own rule for Create key and for Register is "off until there is something to do".
3. **In the two long rows it opens below the screen.** Measured at 1440 by 900: with Knowledge, skills & tools open, Save starts at y 920. At 375 by 812 it is at y 1175, and at y 1015 for Single sign-on. One reader said so: "I see no Save button in the screenshot, so I do not know how changes are applied" (C19). It is far nearer than today's (2.8 screens down), and still out of view on open.
4. **It is not said what one Save does to an edit in another row.** Three readers took it to save its own section only (C10, C11, and S4 of the earlier reads). The mock's button is a copy of the shared one.

**Smallest change:** show Save, filled, only once its row has an edit, together with "Unsaved changes" in the head, and keep it in view while its row runs past the screen (stuck to the bottom of the window, or beside the status in the head). Draw three more states for one row, reached by URL: saving, saved (the head says the new value), failed (a line beside Save, the head still says "Unsaved changes").

**Acceptance:** `audit` shows no filled Save and `audit-unsaved` shows one. With the first row open and an edit drawn, a Save for it is inside the window at 1440 by 900 and at 375 by 812 without scrolling. The states for saving, saved and failed open by URL at three widths, and a fresh reader of the saved state says the change is saved and what the value is now.

### F50. "Unsaved changes" hides the saved value (P3, Observed). In the proposal

![An edit not saved](annotated/f49-f50-audit-unsaved-1440.png)

While a row has an edit, its status "Kept 365 days" is replaced by "Unsaved changes". The field shows 90, and nothing on the page says what 90 replaces. "I can't tell what the value was before, so I don't know what the unsaved change is" (C10; S4 of the earlier reads said the same and missed a way to discard). One reader of the current build, so a hint by the team's rule; raised because the earlier reader agrees.

**Smallest change:** keep the saved value in the status: "Kept 365 days, unsaved changes".

**Acceptance:** a fresh reader of `audit-unsaved` asked "what was the value before?" answers 365 days.

### F51. The product's own link into Marketplace lands on a closed row (P2, Observed). In the proposal

![The page after following /deployment#marketplace](annotated/f51-hash-marketplace-1440.png)

External agent access tells admins "Cowork and claude.ai need a marketplace first: set it up in Deployment" and links to `/deployment#marketplace`. Today the page scrolls that section into view. In the mock the same address shows six closed rows and nothing marks the one the link meant (driven: `marketplaceOpen` is false at three widths). The team's rule: a closed group never hides what the page points at.

**Smallest change:** a link that names a section arrives with that row open, and App registrations gets its own anchor the same way.

**Acceptance:** `mock-app-reg.html?s=ok#marketplace` opens with the Marketplace row open and the others closed, at three widths (`check-rows.mjs`, `hashMarketplace`).

### F52. The Register dialog does not say when a redirect URL is needed (P2, Observed). In the proposal

![The Register dialog](annotated/f52-register-form-1440.png)

The label reads "Redirect URL, not needed for Copilot", the placeholder "From the agent's settings". "I don't know when it is needed ... I don't know what Copilot means here: a Microsoft product, or just this company's name for their agent" (B7). "I can't tell whether this app counts as a Copilot one, so I don't know if the field should be filled or left blank" (B8). The section's hint names Microsoft Copilot, but the dialog covers it, and the list behind is full of registrations called "Acme Copilot". This is the label of earlier finding F32, whose check now fails in its new place.

**Smallest change:** say when it is needed and name the product in full. For example the label "Redirect URL (optional)" with the placeholder "Only if the agent's setup shows one. Microsoft Copilot needs none".

**Acceptance:** F32's check, in the dialog: a fresh reader of `register-form` and one of `other` do not list the redirect field.

### F53. "Show setup values" does not say which values (P3, Observed). In the proposal

![The menu](annotated/f53-menu-1440.png)

"I assume it shows the client ID and related details, but I can't tell whether it reveals the secret itself" (A7). "Does not say which values. I guess client ID and endpoints, and perhaps the secret" (A8). Two readers of earlier builds said the same of the same label. It costs one harmless click to find out.

**Smallest change:** name what it shows, for example "Show client ID and URLs", and keep the dialog's title in step.

**Acceptance:** two fresh readers of `menu` do not list the item.

### F54. After a failed extend the line says "Try again" and the button says "Extend 1 year" (P3, Observed). In the proposal

![The failed extend](annotated/f54-extend-failed-1440.png)

"Try again is in the red error text, but it is not clear whether it is a link or whether I should press Extend 1 year again" (B10). The reader did press the right button. The rule: a button says what the text asked for.

**Smallest change:** let the line stop at what happened ("Could not extend the secret, sign-ins still fail."); the button beside it is the way to try again.

**Acceptance:** a fresh reader of `extend-failed` does not ask what to press.

### F55. A list that did not load is the quietest status on the page (P3, Recommendation). In the proposal

![The closed page when the registrations did not load](annotated/f55-closed-error-1440.png)

"Could not load" is drawn in the same grey as "Kept 365 days". On the same page an expired secret is red and an unverified sign-on carries a dot. The one reader of this state found it by its words (B5), so nothing was missed; the tone is what is off. The sibling page does the same.

**Smallest change:** give it the page's failure tone, the red of the expired status.

**Acceptance:** in `closed-error` the status has the colour of the expired status in `closed`.

### F56. At 375 the status sits in two places, and a row changes height when its status changes (P3, Measured). In the proposal

![The closed page at 375 by 812](annotated/f56-closed-375.png)

A status that fits stays beside its title, right aligned, in a row 46px tall. One that does not fit goes under the title, left aligned, in a row 64px tall. On one phone screen three rows read one way and three the other. And because the layout follows the length of the words, a row jumps when its status changes: after "Extend 1 year" the App registrations head goes from 62px to 44px, and with the button that leaves the first registration the list moves up 55px (the earlier check for F19 held 339 against 340 here). The next "Extend 1 year" lands 39px below where the first one was, so a second tap does not hit it. A phone flow was not promised.

**Smallest change:** at phone width put every status under its title.

**Acceptance:** at 375 the six heads have one height and every status starts on x 33.

### F57. At 375 the Register failure line leaves one word alone (P3, Measured). In the proposal

![The Register dialog after a failure, at 375](annotated/f57-register-failed-375.png)

"Could not register Acme Copilot (EU). Try" and then "again." alone on the second line.

**Smallest change:** join "Try again" with a space that does not break, as was done for "is there".

**Acceptance:** `check-apps.mjs`: the last line of the failure banner in `register-failed` at 375 holds more than one word.

### F58. The open row says "14 people" twice in red (P3, Recommendation). In the proposal

![The open App registrations row](annotated/f58-f59-apps-open-1440.png)

The head keeps "1 secret expired, 14 people affected" while the row is open; four lines below, the registration says "none of its 14 people can sign in". The team's rule: do not repeat a number the reader can see; only a closed group needs to say it. The head's status is still useful as the result after an action (it changes to "1 secret expires in 12 days").

**Smallest change:** while the row is open, the head keeps the short state ("1 secret expired") and leaves the people to the registration's own line.

**Acceptance:** in `apps-open` the word "people" shows once.

### F59. A closed row points right, and every reader expected a new page (P3, Observed). In the proposal, in a part shared with the product

All 15 readers of an all-closed page expected a row to open a detail page, a panel or a new screen. Two of the earlier readers said why: "the arrow on the right suggests it goes somewhere, not that it expands in place". The row then opens in place, which costs the reader nothing and needs no way back. The arrow is the product's own closed row, used the same way on External agent access.

**Smallest change:** in the shared row, an arrow that points down when closed and up when open. Or leave it: it fails no row.

**Acceptance:** of three fresh readers of `closed`, at least two expect the row to open in place.

### F60. Inside the five existing sections (existing product, report only)

Not part of the proposal and no row fails on these. An open row now shows them with nothing else around, so they are easier to see.

- **Words.** 212 words of help and nine sentences in Knowledge, skills & tools; 119 to 125 in Single sign-on; 54 to 60 in each of the other three. Each section opens with a paragraph that now sits right under a head that already says the title and the state.
- **Faint help.** The field hints are 11.5px in `#a3a099`: 2.61 to 1 on white and 2.35 to 1 on the sunken panels. The amber "Unverified" status is 2.53 to 1.
- **A dash.** The sign-on status reads "Unverified", a long dash, "sign in once to confirm". The house rule is no long dashes in UI copy.
- **Readers' questions.** "Fills in the versions": which versions (C19). "Keep events for" has no unit beside the field (C10, C11). Whether to test sign-on before or after saving (C12). Whether "Registered" means it works or that someone pressed the button (C14).
- **Shared parts, numbered earlier and unchanged:** F12 (the "⋯" glyph at 2.61 to 1), F15 (the closed row in the secret dialog is 18px tall at 1440 and 700), F26 (a dialog's title moves when its content grows: the Register dialog's top goes from y 316 to 289 when the failure line appears).

## 7. The earlier findings' checks on the carried-over parts

The dialogs for the secret, the setup values and the two confirms, the menu and the list rows are carried over from the first design. These checks were run again by `check-apps.mjs` and in fresh reads.

| ID | Check, as written earlier | Result on this build |
| --- | --- | --- |
| F01, F29 | One thing to copy when the secret dialog opens; focus opens on "Copy client secret" | Holds. 1 to copy in `reveal` and `reveal-other`. Focus on "Copy client secret" in all three secret dialogs at three widths |
| F04 | A reader of the open section says nothing changes in Copilot | Holds. A6, asked: "No". A5, A7, A8, B9, C11, C18 say it unasked, from "Extending keeps the same secret." |
| F05, F20 | Long names: no sideways scroll at 375; the name ends before the button | Holds. 892 against 904 at 1440, 488 against 500 at 700. Two lines at 375, then cut, the whole name in the title |
| F06 | No faint text in the list | Holds. Only the "⋯" glyph (F12) |
| F07 | Register is off until a name is typed | Holds, now in the dialog, at three widths |
| F08 | The menu: three icons on one line, the last item names what it removes, it opens under its button inside the window | Holds. Icons on x 855, 5px under the button, right edges equal, inside the window at three widths |
| F09, F28 | No reader asks what the people count means | Holds in the open row. On the closed row the count is new and readers ask: F46 |
| F11 | Every state opens by URL at three widths | Holds. 153 captures, none failed |
| F17, F36, F43 | The secret dialog says where the secret goes; readers do not ask; one line at 1440 and 700 | Holds. C4 and C5 name the portal; C15 gives the address and the page. One line at 1440 and 700, three phrases at 375. No link in the dialog |
| F18, F19 | After a failed or finished extend the list does not move | Holds at 1440 and 700: registrations at 102, 159, 216 below the row's top, the second button at 173, in `open`, `extending`, `extended` and `extend-failed`. At 375 it moves: F56 |
| F22, F38 | "Show setup values" says where the secret went | Holds. C8 and C17 read it right |
| F23 | The failure line ends in a next step | Holds as written. One reader could not tell what to press: F54 |
| F24 | The section hint: one sentence per line | Holds at 1440 and 700 (two lines); three lines at 375, the last "same secret." |
| F25, F30 | No "·" in the section; "people" throughout | Holds in every state |
| F32 | Labels stay when the fields are filled; readers do not list the redirect field | Labels hold. The readers' half fails in the dialog: F52 |
| F33 | After New secret the dialog holds no "portal"; after Register it names the portal once | Holds: 0 and 1 |
| F34 | A reader says what to do if the secret is lost | Holds. C16 |
| F37 | The closed row in the secret dialog is one line at 1440 and 700, and readers find the values under the menu | Holds. C4, C6, C7 name the menu on the row |
| F41 | After New secret, readers say only the secret is pasted; the row behind shows the new expiry | Holds. C6 and C7: "No". The row behind reads Dec 6, 2027 |
| F42 | "is there." stays together at 375 | Holds |
| F12, F15, F26 | Shared parts | Unchanged, report only (F60) |
| F16, F21 | Five values, one copy button each | The owner's decision. 5 and 6 to copy in the two decided states, not counted |
| F02, F03, F13, F14, F27, F31, F35, F39, F40 | The add form, the switch, the line at the top | No longer apply: the form is a dialog and the line is gone, by the owner's decision |

Also driven: a refused copy says "Your browser did not allow copying. The text is selected: press ⌘C or Ctrl+C." with the secret selected, still there 2.9 seconds later. An allowed copy puts the secret on the clipboard and says "Copied". Tab stays inside every dialog. Escape closes both confirms. The closed row after New secret opens on a click and shows the five values, with "Done" still in view at three widths.

## 8. The look: colour, spacing, type, separation

![The closed page at 1440, blurred](annotated/squint-closed-1440.png)

On the closed page the eye lands on the page title and then on the one red status: the task map's first focus.

![App registrations open at 1440, blurred](annotated/squint-apps-open-1440.png)

With the row open the eye goes to the red status, the red line under the first registration and the two outlined buttons beside the list. No blue. That is the task.

![Audit log and App registrations open together, blurred](annotated/squint-two-open-1440.png)

With two rows open the blue Save leads and the red lines come second (F44). In an open form row on its own the blue Save is the only colour, with or without an edit (F49). In the dialogs the eye goes to the one filled button and the field above it ([Register](annotated/squint-apps-register-form-1440.png), [the secret](annotated/squint-apps-reveal-1440.png)).

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale; under a dialog most of the picture is the scrim):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `today` | 44.0% | 54.8% | 0.0% | none on the first screen |
| `closed` | 13.1% | 86.2% | 0.0% | red 0.02 (one status) |
| `closed-ok`, `closed-fresh` | 13.3% | 86.2% | 0.0% | none |
| `apps-open` | 27.6% | 71.2% | 0.1% | red 0.05, the amber dot |
| `audit` | 23.8% | 75.2% | 0.1% | blue 0.14 (Save) |
| `two-open` | 37.5% | 60.9% | 0.2% | blue 0.14, red 0.05 |
| `apps-register-form` | 7.7% | 1.3% | 0.1% | blue 0.13 (Register, off) |
| `apps-reveal` | 8.5% | 2.8% | 0.4% | blue 0.37 (Done) |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Red `#b3261e` (6.5 to 1) | A secret expired (status and line), an action or a load failed, a destructive menu item and confirm button | One meaning: broken, or a loss. "Could not load" on the closed row should join it (F55) |
| Amber dot | A secret expires soon, sign-on is not verified, an edit is not saved | One meaning: waits for the admin, nothing broken yet. Always beside words in ink |
| Green | "Extended to ..., nothing to change in the agent" | One meaning: it worked |
| Blue | Save in an open form row; Register; Done in the secret dialog | The one main action. Two owners at once only in a stacked state (F44) |
| Ink | Titles, names, the dotted statuses | Text that names a thing or asks for the admin |
| Grey `#73706a` (4.9 to 1) | Calm statuses, hints, field labels | Passes contrast at 11.5px |
| Faint grey `#a3a099` (2.6 to 1) | The row arrows, the "⋯" glyph; the existing sections' field hints | Icons only inside the proposal. The hints are F60 |

What to change: F55. Nothing else in colour.

**Spacing by relationship** (read from the boxes at 1440):

| Relationship | Expected | In use here | On today's page |
| --- | --- | --- | --- |
| Inside one item (title and status in a head; a name and its line) | 4 to 8 | Head: 12 above and below the text. Name to its line: 0 to 2, the lines touch | Label to field about 4 |
| Between related controls (Extend and the menu button) | 8 to 12 | 12 | |
| Padding of an open row | 12 to 16 | 16 | 24 in each section |
| Between rows | the sibling's 12 | 12 | 40 between sections |
| Hint to list; list to Register app; last field to Save | 8 to 16 | 16; 16; 16 under the field's hint | Not measured |
| Page title to the first row | the product's own | 16 | 16 to the outer card, 65 to the first section |

One gap between rows, one padding, one step inside an open row. What to change: nothing.

**Type.** 15 semibold for the page title. 13 semibold for the six row titles, 13 medium for registration names. 12.5 for the hint, buttons and the existing sections' labels. 11.5 for statuses, the line under each name and the existing hints. 14 only for the "⋯" glyph, 13.5 only in the product's failure banner. Today's page sets four section titles at 15, the size of the page title, and the fifth as a small capital label; the rows give all six one style. The smallest text a person must read is a status at 11.5 in `#73706a`, which passes. What to change: nothing.

**Separation.** Closed: six outlined rows on the pale canvas, no shadow, no outer card (6 boxes, 0 shadows; today 8 boxes and 2 shadows). Open App registrations: the row's outline, the list's own outline inside it, and dividers between registrations. A box inside a box, as in the first design; dropping the list's outline would also put the names on the hint's left line (x 377 instead of 390). Optional, no finding.

**Proportion.** The closed page uses 405 of 900px at 1440 and 480 of 812px at 375. The rest is empty canvas under the last row, which is fine: nothing was added to fill it. With App registrations open the row takes 334px and everything is in view at 1440 and 700.

## 9. Craft

- **Lines:** fine. Page title on x 360 with the rows' outer edge; row titles on x 377; statuses end on x 1041; arrows on x 1049. In the open row: hint and Register app on x 377, names on x 390 (inside the list's outline), both Extend buttons on x 904, three menu buttons on x 1022, Save's right edge on x 1063 with the list's.
- **Matching sizes:** fine at 1440 and 700 (six heads 46px tall; Extend 106 by 28; menu buttons 28 by 28; Save 62 by 36). At 375 the heads are 46 and 64: F56.
- **Icons in one place:** fine. One arrow per row, one menu button per registration, three menu icons on x 855.
- **Menus:** fine. Every item has an icon; the destructive one says what it removes.
- **Popovers attach:** fine. The menu opens 5px under its button, right edges equal, inside the window at three widths.
- **Nothing left behind:** both confirms close on Escape. The menu is static, so a highlight left behind was not reached.
- **Hover and focus:** fine. A head tints on hover and shows one 2px ring on keyboard focus; the ring is not drawn on a mouse click.
- **Reachable without scrolling:** every row head, always. Save in the two long rows is not: F49.
- **Words at the edges:** one word alone at 375: F57. Every other dialog line ends with more than one word at every width.

**Measured, no finding:**

- No cut text, no sideways scroll, no page overflow, no console error and no control without a name in 153 captures.
- The closed page fits one screen in seven states at 1440 by 900, 700 by 900 and 375 by 812.
- Tab reaches the six heads in page order and nothing else on the closed page. Enter opens, Space closes, focus stays on the head. With App registrations open, Tab goes on into the row: Extend, menu, Extend, menu, menu, Register app.
- Opening a row does not move its own head.
- Typing 90 into Audit log, closing the row and opening it again keeps 90. A reload brings 365 back, as on today's page.
- With one row open the page is 1.0 screens for Audit log, Marketplace, What agents are told and App registrations at 1440 and 700; 1.26 for Single sign-on and 1.44 for Knowledge, skills & tools (their own length).
- "Register app" sits under the list and a new registration lands first in the list, as in the first design.
- No long dash and no "·" in any head, in the App registrations row or in its dialogs, in any state (scanned).
- In the Register dialog both fields keep their labels when filled, and Tab goes Name, Redirect URL, Cancel, Register, Close.

## 10. What our principles lack

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| A closed row's status is a state, and starts with the state word. A description of what the section does is not a status | The team's UI heuristics, words and states | F45, F47 |
| If one row of a list is marked optional, every optional row is | The team's UI heuristics, words and states | F48 |
| A page made of closed rows puts them in one group. The bar says so; the product's principles page does not, and the shared row makes the group something each page must remember | The product's UX principles; and a default group in the shared row | F44 |
| When a proposal moves or splits a control, it draws that control's result states again in the new place | The audit skill, under capture | F49 |
| A page that turns sections into closed rows keeps every link into a section working | The team's UI heuristics already say it for groups; add "anchors" by name | F51 |

## 11. What to try with real people

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "People say Copilot stopped signing them in this morning. Fix it." (from the app's home) | Do they find Deployment, and the red row? Do they expect a new page? |
| "Keep the audit log for 90 days." | Do they find Save? Do they look for a sign that it was saved? Do they close the row after? |
| "Change the retention, then check single sign-on before you save." | What do they expect to happen to the first edit? Do they notice "Unsaved changes"? |
| "This is a new deployment. Is anything left to do?" | Which row do they open first, and why? |
| "Register a helpdesk agent that is not Copilot." | Do they fill the redirect field? |
| "A colleague sent you the link to set up the marketplace." (follow `/deployment#marketplace`) | Do they find the row the link meant? |
| "Is the test registration still in use?" | Where do they look, now that the count is only in the confirms? |

The audit cannot answer these. It names them.

## 12. Ranked work

**Pass 1, structure:** F44 (one group). The cut list: F58.

**Pass 2, truth:** F49 (Save's states and place), F51 (the link), F54, F55.

**Pass 3, words:** F45, F46, F48 (these three carry row 5), then F47, F52, F53, F50.

**Pass 4, craft:** F56, F57 at 375. F59 in the shared row, or leave.

**Outside the mock, report only:** F60.

**The shortest path to pass, row by row:**

- **Row 4:** one change, F44. Rows are one group.
- **Row 5:** reword the statuses of F45, F46 and F48; these three carry the count. F47 and F52 are one more status and one label for the same round. Then run five fresh reads (`closed`, `closed-ok`, `closed-fresh` twice, `register-form`): no reader may list more than one item of the proposal.
- **Row 6:** F49 (draw saving, saved and failed for one row; Save only when there is an edit, and in view) and F51 (open the row a link names).

None of it needs the owner.

## 13. Decisions for the owner

No decision is needed for the verdict.

**Decided, and not counted against any row:** the shorter page (every section starts as a closed row with a title and one status); no line at the top; the leaner App registrations (one line under each name, "Register app" as one button that opens a dialog); the place (the Deployment page, after "What agents are told", admins only); the five setup values with one copy button each, in the order and with the labels of Microsoft's form; the name "App registrations"; expiry of one year with "Extend 1 year".

**For the record, with the evidence, no action asked:**

- **The name on a closed row.** On the long page the section explained its name in the line under it. On the short page the name stands alone, and 16 readers of a closed page asked which apps it means. The builder can answer that in the status (F46), so the name can stay.
- **"Extend 1 year".** Two readers asked whether the year counts from today or from the old date (A5, A6). The result line answers it after the click ("Extended to Dec 6, 2027").
- **Microsoft's labels.** One reader each asked about "Token endpoint, also the Refresh endpoint" and "Scope" in both value dialogs, as in every earlier recheck.
- **What the leaner section no longer shows.** Who uses a healthy registration, and when it was last used, now shows only in the two confirms. No reader missed it. One asked what happens when a secret expires and whether there is a warning (C20).

**Still open and the owner's, not a finding:** which existing clients the list shows. No reader raised it.

## 14. Limits

- This is an expert inspection of a mock. It is not a user test.
- **The mock, as given.** It renders the real Deployment page on canned data (every `/api/` call is stubbed), mounts the new section through the page's own slot, then rearranges the rendered page in the browser into rows. A product version would build the rows into the page. The rows open and close for real, by click and by keyboard, independently of each other; the fields inside the existing sections are the real form and respond to typing. Everything else is static: the per-section "Save" does nothing; typing does not change a row's status, and the unsaved status is drawn only by `u=audit`; the App registrations buttons do nothing and its states are reached by `s=`; the buttons inside the existing sections call stubs and were not judged. There is no app frame around the page, so how an admin reaches Deployment was not judged. The same form is also the first-run setup screen of a new deployment, where it would stay open and in order; that screen is not drawn. Dates are relative to today.
- **Not reached, and so not passed:** what Save does and shows; the change from a typed edit to "Unsaved changes"; leaving the page with an unsaved edit; two rows with edits; the page's own load failure and loading state inside the row frame; that the App registrations clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…" and "Remove registration…"; the page after a removal; where focus goes when the menu or a dialog closes after a real click; Escape and arrow keys in the menu; Escape in the Register dialog and in "Show setup values" (the mock gives them no close handler); what a row does when the one above it closes.
- **Judgments.** Rows 3 and 8 are passed on what the drawn states show and measure. Row 5's verdict rests on cold reads, a proxy for first-time readers, counted per reader as the earlier rechecks did; which items count as the proposal's, the owner's or the existing product's is a judgment, printed per reader. Row 6 is "not demonstrated" by this reviewer's reading of the bar; section 1 says what the other reading gives. Priorities are judgments.
- **Cold reads.** Readers A1 to A10, B1 to B14 and C1 to C20 were run by this reviewer with fresh models, as described in section 1. Readers saw the page with no app frame, and several took the product for a setup of Claude. The builder's S1 to S8 and T1 to T4 were run before this audit on earlier wording and are evidence only of what readers do with the layout. In Appendix A the readers' long dashes are printed as hyphens and one name of a chat product in T2 is replaced by "[a chat product]", because this repository takes neither; nothing else was changed.
- **The sibling page** was compared from its code and its test, not from a capture: this dev server serves only the mock page.
- The fact behind "Extending keeps the same secret" was not read again; earlier rechecks read it in the sign-in library's code.
- Contrast figures are computed from the page's styles. This is not a full accessibility audit: no screen reader was used, and the mock's row heads are buttons added in the browser, not the product's own row.
- Chromium only. No Firefox, no Safari, no real phone, no zoom, no dark theme.
- The capture script is the skill's, run from a scratch copy with two local changes: it starts Playwright's own browser first, and it waits 150 ms for a box that is not on the page. Pictures are at device scale 1.
- To keep the folder small, captures that add nothing were removed after the check (the tall copies at 700 and 375, the tall copies of sign-on not verified, and the first screens of the all-open and three-rows-open pages; the first screen of the all-open page at 1440 is pixel for pixel the first row's) and two tall marked pictures were reduced to 128 colours. Their measures are kept. The other pictures were recompressed without loss.
- The reviewer changed no code, did not build the screen, did not edit `STATUS.md`, and wrote only inside this folder.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.

## Appendix A. Every cold-read answer, word for word

The questions for all readers: 1. What is this page for? 2. What would you do first? 3. What do you expect to happen after that? 4. What on this page do you not understand, or would you skip? Each reader saw one picture and the questions, nothing else. The readers' long dashes are printed as hyphens and one name of a chat product is replaced; nothing else is changed.

### This audit's readers, A1 to C20 (the current build, `bbe44716`)

#### Reader A1: `closed`, 1440 by 900, the four questions

Picture: [screenshots/closed-1440.png](screenshots/closed-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's Claude setup is configured: knowledge source, sign-on, audit log, marketplace, agent instructions and app registrations. Each row shows a short status and opens a detail page.

2. **What would you do first?** I would click "App registrations". It is the only row in red, and it says "1 secret expired, 14 people affected".

3. **What do you expect to happen after that?** I expect a detail page listing the registered apps, with the expired one flagged. It should let me renew or replace the secret, and perhaps show which 14 people are affected. After the fix, the row's status should turn back to grey.

4. **What do you not understand, or would you skip?**
   - "What agents are told" is unclear. I guess it is a system prompt or standing instructions for the agents, but the cut-off preview does not confirm that.
   - "App registrations" does not say which apps or what the secret is for. I cannot tell what "affected" means for those 14 people: locked out, or only losing one feature.
   - "Marketplace" is vague. "People can add skills as Claude plugins" could be a setting I can change or just a description.
   - I would skip the "Knowledge, skills & tools", "Single sign-on" and "Audit log" rows. They all look healthy and need no action.

#### Reader A2: `closed`, 1440 by 900, the four questions

Picture: [screenshots/closed-1440.png](screenshots/closed-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment" for an organisation's Claude setup. Each of the six rows opens one area of settings and shows its current status on the right.

2. **What would I do first?** I would click "App registrations". It is the only row in red, and it says "1 secret expired, 14 people affected".

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps, with the expired secret marked. It should let me renew or replace that secret, so the 14 people get their access back.

4. **What do I not understand, or would skip?**
   - "App registrations" does not say which apps, or what the 14 people have lost.
   - "What agents are told" is vague. I guess it is the instructions given to agents, but the preview is cut off.
   - "Marketplace" is unclear. I cannot tell whether "People can add skills as Claude plugins" is a setting that is switched on or just a description.
   - I would skip "Knowledge, skills & tools", "Single sign-on" and "Audit log". They look healthy: connected, verified, and kept 365 days.

#### Reader A3: `closed-fresh`, 1440 by 900, the four questions

Picture: [screenshots/closed-fresh-1440.png](screenshots/closed-fresh-1440.png)

1. **What is this page for?** It is a settings page titled "Deployment" for setting up an AI agent deployment for an organisation. It lists six areas, each with its current status: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations.

2. **What would I do first?** I would click "What agents are told", because it says "No description yet". It looks like the most important unfinished item that is not marked optional.

3. **What do I expect to happen after that?** I expect a detail page or panel to open where I can write a description or instructions for the agents. After saving, the row's status should change from "No description yet" to something showing it is set.

4. **What do I not understand, or would skip?**
   - I would skip "Single sign-on" and "Marketplace", since both are marked optional.
   - "Marketplace: not registered with Claude" is unclear. I can't tell what gets registered or what that gives me.
   - "App registrations: None yet" is unclear. I don't know which apps it means or whether I need one.
   - "What agents are told" is a vague name. I'm guessing it means instructions or a system prompt, but "description" suggests it could be something else.
   - "Audit log: Kept forever" looks already done, so I would leave it alone.
   - The page does not show which steps are required or in what order, so my choice of first step is a guess.

#### Reader A4: `closed-fresh`, 1440 by 900, the four questions

Picture: [screenshots/closed-fresh-1440.png](screenshots/closed-fresh-1440.png)

1. **What is this page for?** It is a settings page for setting up a company's deployment of Claude agents. Each of the six rows is one area to configure, with its current status on the right.

2. **What would I do first?** I would click "What agents are told", because it says "No description yet". It looks like the most important unfinished item that is not marked optional.

3. **What do I expect to happen after that?** I expect a detail page or panel to open with a text box where I write the description agents are given. After saving, the row's status should change from "No description yet" to something showing it is set.

4. **What do I not understand, or would skip?**
   - I would skip "Single sign-on" and "Marketplace", since both say "Optional".
   - "App registrations: None yet" is unclear. I can't tell what kind of app gets registered, or whether it is required.
   - "Marketplace: not registered with Claude" is confusing. I don't know what registering gets me.
   - "Audit log: Kept forever" reads as a fact, not a setting. I'm not sure whether clicking it shows the log or changes how long it is kept.
   - "What agents are told" is a vague label. I am guessing it means a system prompt or description, but the page does not say.
   - Nothing on the page shows which steps are required or in what order, or when setup is finished.

#### Reader A5: `apps-open`, 1440 by 900, the four questions

Picture: [screenshots/apps-open-1440.png](screenshots/apps-open-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment" for an organization's AI agent setup. It shows the knowledge source, single sign-on, audit log, marketplace, agent instructions, and the apps that sign in with a client ID and secret.

2. **What would I do first?** I would click "Extend 1 year" next to Acme Copilot. Its secret expired 5 days ago and none of its 14 people can sign in, which is the only red item on the page.

3. **What do I expect to happen after that?** The red warning should clear and the row should show a new expiry date about a year out. The 14 people should be able to sign in again without anyone changing the secret, since the page says extending keeps the same secret. After that I would extend Acme Copilot (test), which expires in 12 days.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear because the preview text is cut off. I assume it is the instructions given to agents.
   - I can't tell what the "…" menus on each row hold. Probably rotate or delete, but nothing says so.
   - "Extend 1 year" does not say whether the year counts from today or from the old expiry date.
   - Reviving an expired secret unchanged seems unusual for security. I would want to know whether I should rotate it instead.
   - I would skip the five collapsed rows at the top and "Register app". They all look healthy and need no action.

#### Reader A6: `apps-open`, 1440 by 900, the four questions and a fifth: "After you do that first thing, do you have to change anything in Microsoft Copilot itself? Say what on the page tells you."

Picture: [screenshots/apps-open-1440.png](screenshots/apps-open-1440.png)

1. **What is this page for?** It is an admin "Deployment" settings page. It shows how the organisation's agent setup is configured: the knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations. The open section, "App registrations", manages the client ID and secret that agents such as Microsoft Copilot use to sign in.

2. **What would I do first?** I would click "Extend 1 year" on the "Acme Copilot" row. Its secret expired 5 days ago and none of its 14 people can sign in, and it is the only thing in red.

3. **What do I expect to happen after that?** The red warning should go away and the row should show a new expiry date about a year out. The 14 people should be able to sign in again. The red "1 secret expired, 14 people affected" summary at the top of the section should clear too.

4. **What do I not understand, or would skip?**
   - I would skip the five collapsed rows above (Knowledge, Single sign-on, Audit log, Marketplace, What agents are told). They all look healthy.
   - I would skip "Helpdesk assistant", since its secret lasts until Sep 2, 2027, and "Register app", since I am not adding a new app.
   - I would come back to "Acme Copilot (test)" afterwards, because its secret expires in 12 days.
   - I do not know what is behind the "…" menus on each row.
   - "What agents are told" is cut off, so I cannot see the full text.
   - It is not clear whether "Extend 1 year" counts from today or from the old expiry date, or whether it asks for confirmation.

5. **Do I have to change anything in Microsoft Copilot itself?** No, as far as the page says. The line under "App registrations" reads "Extending keeps the same secret." Copilot's stored client ID and secret should therefore keep working with nothing to re-enter there.

#### Reader A7: `apps-menu`, 1440 by 900, the four questions

Picture: [screenshots/apps-menu-1440.png](screenshots/apps-menu-1440.png)

1. **What is this page for?** It is an admin settings page for a company's AI agent deployment. It manages things like the knowledge source, single sign-on, audit log, marketplace, and the app registrations that agents use to sign in with a client ID and secret.

2. **What would you do first?** I would close the open menu and click "Extend 1 year" on the Acme Copilot row. Its secret expired 5 days ago and 14 people cannot sign in, which is the only urgent problem on the page.

3. **What do you expect to happen after that?** The red warning should clear and the row should show a new expiry date about a year out. The 14 people should be able to sign in again without anyone changing their setup, since the page says extending keeps the same secret. After that I would extend Acme Copilot (test) too, since it expires in 12 days.

4. **What do you not understand, or would skip?**
   - "What agents are told" is unclear. I assume it is an instruction or description given to the agents, but the label does not say so.
   - I am not sure how "New secret..." differs in consequence from "Extend 1 year". I assume it issues a different secret that would have to be re-entered in the app, so I would avoid it here.
   - "Show setup values" is vague. I assume it shows the client ID and related details, but I can't tell whether it reveals the secret itself.
   - The Helpdesk assistant row is partly covered by the menu, so I can't see whether it has the same buttons.
   - I would skip "Remove registration..." and the five rows above, since they all look healthy.

#### Reader A8: `apps-menu`, 1440 by 900, the four questions and a fifth: "What is the difference between "Extend 1 year" and "New secret…"? Say what on the page tells you."

Picture: [screenshots/apps-menu-1440.png](screenshots/apps-menu-1440.png)

1. **What is this page for?**
It is an admin settings page called "Deployment". It shows how an organisation's agent setup is configured: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations. The open section, "App registrations", manages the client secrets that apps like Microsoft Copilot use to sign in.

2. **What would I do first?**
I would click "Extend 1 year" on the "Acme Copilot" row. That row is in red and says "Secret expired 5d ago, none of its 14 people can sign in", so it is the one thing that is broken now.

3. **What do I expect to happen after that?**
The same secret becomes valid again for a year. The red text on that row and the red "1 secret expired, 14 people affected" in the header should go away, and the 14 people should be able to sign in again without anyone changing settings in Copilot. I would then extend "Acme Copilot (test)", which expires in 12 days.

4. **What do I not understand, or would skip?**
- "What agents are told" is vague. The quoted preview suggests it is an instruction text for agents, but the label does not say so.
- "Show setup values" does not say which values. I guess client ID and endpoints, and perhaps the secret.
- It is unclear whether an expired secret can really be extended, or only one that is still valid. The page offers the button on the expired row, so I assume it works.
- I would skip the five collapsed rows at the top, since they show no problems. I would also leave "Remove registration…" alone, since it is red and destructive.

5. **Difference between "Extend 1 year" and "New secret…"?**
- "Extend 1 year" keeps the existing secret and moves its expiry date a year out. The page says this directly: "Extending keeps the same secret." So nothing needs to change in the app that uses it.
- "New secret…" creates a different secret that replaces the old one. The page does not explain this in words; I infer it from the name and from the contrast with that sentence. The new secret would then have to be entered in the app, such as Copilot, before sign-in works.
- The "…" at the end of "New secret…" suggests a further step or dialog opens first, while "Extend 1 year" has no "…" and looks like it acts at once.
- "Extend" is a visible button on the row, while "New secret…" is tucked into the "⋯" menu, which suggests extending is the normal action and a new secret is the rarer one, for example if the secret has leaked.

#### Reader A9: `apps-confirm-secret`, 1440 by 900, the four questions

Picture: [screenshots/apps-confirm-secret-1440.png](screenshots/apps-confirm-secret-1440.png)

1. **What is this page for?** It is an admin "Deployment" settings page for a company's Claude setup. The open section manages app registrations and their secrets. A dialog is asking me to confirm issuing a new secret for "Acme Copilot (test)".

2. **What would I do first?** I would click Cancel. The test app's secret still has 12 days left, and a new secret would cut off its 2 users right away. Then I would click "Extend 1 year" on "Acme Copilot", whose secret expired 5 days ago.

3. **What do I expect to happen after that?** The dialog closes and nothing changes. After extending, I expect the red "Secret expired" line to become a new expiry date and the "people affected" warning to shrink or go away. I expect the people who sign in through that app to be able to sign in again.

4. **What do I not understand, or would skip?**
   - The dialog covers part of the page, so I cannot read the full explanation under "App registrations" or the full "people affected" count.
   - I am not sure how "Extend 1 year" differs from "New secret", or whether extending works on a secret that has already expired.
   - "Until the new one is in Microsoft Copilot" does not tell me where to paste the secret or who does that.
   - "What agents are told" is a vague label; I guess it is the instructions given to the agents.
   - I would skip the rows above (Knowledge, Single sign-on, Audit log, Marketplace) and the "..." menus, since they look fine and are not related to the secret problem.

#### Reader A10: `apps-confirm-secret`, 1440 by 900, the four questions

Picture: [screenshots/apps-confirm-secret-1440.png](screenshots/apps-confirm-secret-1440.png)

1. **What is this page for?**
It is an admin "Deployment" settings page. The open part manages app registrations and their sign-in secrets. A dialog is asking me to confirm issuing a new secret for "Acme Copilot (test)".

2. **What would I do first?**
I would click Cancel. The test app's secret still has 12 days left, and a new secret would break sign-in for 2 people right now. The more urgent problem is behind the dialog: "Acme Copilot" has a secret that expired 5 days ago. I would deal with that one first, probably with its "Extend 1 year" button.

3. **What do I expect to happen after that?**
The dialog closes and nothing changes. If I then extend the expired app's secret, I expect its red "Secret expired" warning to go away and the "4 people affected" count to drop. If I had clicked "New secret" instead, I expect the old secret would stop working at once and a new one would be shown for me to paste into Microsoft Copilot.

4. **What do I not understand, or would skip?**
- I am not sure if "Extend 1 year" works on a secret that has already expired, or if that one needs a new secret. The dialog covers part of that row.
- "4 people affected" is unclear. I can't tell if it means people locked out now or people who will be soon, or which apps it counts.
- The text under "App registrations" is cut off by the dialog, so I can't read the explanation of what extending does.
- "What agents are told" is a vague label. I guess it is a system prompt or instructions.
- I don't know what the "…" menus offer.
- I would skip the top rows (Knowledge, Single sign-on, Audit log, Marketplace). They look healthy and are unrelated to the secret problem.

#### Reader B1: `closed-unsaved`, 1440 by 900, the four questions

Picture: [screenshots/closed-unsaved-1440.png](screenshots/closed-unsaved-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas for setting up Claude in a company (Acme): knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click the "Audit log" row. It is the only one with a yellow dot, and it says "Unsaved changes".

3. **What do I expect to happen after that?** I expect the row to open a detail page or panel with the audit log settings. There I should see the edits that are not saved yet, with a way to save or discard them. After saving, the yellow dot should go away and the row should show a normal status.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instructions given to the agents, but the cut-off quote does not say enough.
   - "App registrations: 3 active" does not say which apps, or what they are registered with.
   - "Marketplace" is vague. I can't tell if "People can add skills as Claude plugins" is a setting that is on or just a description.
   - I would skip "Knowledge, skills & tools" and "Single sign-on". Both look finished ("Connected", "verified").
   - There is no Save button or other navigation on the page, so I can't tell how changes get saved or how to go back.

#### Reader B2: `closed-unsaved`, 1440 by 900, the four questions and a fifth: "One row says "Unsaved changes". What does that mean, and what would you do about it? Say what on the page tells you."

Picture: [screenshots/closed-unsaved-1440.png](screenshots/closed-unsaved-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas of a company's Claude setup, each with a short status on the right: knowledge source, sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would you do first?** I would click the "Audit log" row. It is the only row with a yellow dot and a warning-style status, so it looks like the one thing that needs attention.

3. **What do you expect to happen after that?** I expect a detail page or panel for the audit log to open, because every row has a ">" arrow on the right. There I expect to see the settings that were edited, with a way to save or discard them.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instruction text given to agents, since the preview is a quote that starts "Acme Engineering: processes, runbooks and…", but it is cut off.
   - "App registrations - 3 active" does not say what the apps are or what they are registered for.
   - "Marketplace - People can add skills as Claude plugins" does not say whether this is a setting that is switched on or just a description.
   - I would skip "Single sign-on" and "Knowledge, skills & tools". They read "Microsoft, verified" and "Connected to git.acme.com/acme/knowledge", so they look fine.

5. **"Unsaved changes"**
   - **What it means:** Someone edited the audit log settings and the edits have not been saved, so they are probably not in effect yet.
   - **What I would do:** Open the Audit log row, check what was changed, then save the changes or discard them.
   - **What on the page tells me:** The yellow dot next to "Unsaved changes" and its darker text set that row apart from the others, which show calm grey statuses. The ">" arrow tells me the row opens. There is no Save button on this page itself, so the saving must happen inside that row.

#### Reader B3: `closed-soon`, 1440 by 900, the four questions

Picture: [screenshots/closed-soon-1440.png](screenshots/closed-soon-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows six areas of an organisation's Claude setup, each with a one-line status: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations.

2. **What would I do first?** I would click "App registrations". It is the only row with a yellow warning dot, and it says 1 secret expires in 12 days.

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps and their secrets. The one expiring soon should be marked, with a way to renew or replace it.

4. **What do I not understand, or would skip?**
   - **"What agents are told"** is unclear. I guess it is a shared instruction or system prompt for agents, but the preview text is cut off, so I can't tell.
   - **"Marketplace"** is vague. "People can add skills as Claude plugins" does not say whether this is a permission switch or a catalogue to browse.
   - **"App registrations"** does not say which apps or what the secret is for.
   - **Single sign-on, Audit log and Knowledge, skills & tools** I would skip, because they look healthy ("verified", "Kept 365 days", "Connected").

#### Reader B4: `closed-ok`, 1440 by 900, the four questions

Picture: [screenshots/closed-ok-1440.png](screenshots/closed-ok-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organization's Claude agents are set up: their knowledge source, sign-in, audit log, marketplace, instructions, and registered apps. Each row shows its current status on the right.

2. **What would I do first?** I would click "What agents are told". It is the only row whose summary is cut off, and it seems to control what the agents are instructed to do.

3. **What do I expect to happen after that?** I expect a detail page or panel to open, showing the full instruction text that starts "Acme Engineering: processes, runbooks and…". I expect to be able to edit it there.

4. **What do I not understand, or would skip?**
   - "App registrations - 3 active" is unclear. I can't tell which apps, or what they are registered with.
   - "Marketplace - People can add skills as Claude plugins" is vague. I don't know who "people" are or whether this is a setting that is on or just a description.
   - The page title "Deployment" does not say what is being deployed.
   - I would skip "Single sign-on" and "Audit log". Both look already set up (Microsoft verified, kept 365 days) and need no action.

#### Reader B5: `closed-error`, 1440 by 900, the four questions

Picture: [screenshots/closed-error-1440.png](screenshots/closed-error-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's Claude setup is configured: knowledge source, sign-in, audit log, marketplace, agent instructions and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click "App registrations". It is the only row with a problem: it says "Could not load".

3. **What do I expect to happen after that?** I expect a detail page for app registrations to open. It should either load the list properly or show an error with a reason and a way to retry.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear at first. I guess it is the instructions given to agents, but the preview text is cut off.
   - "App registrations" does not say which apps, or why they are registered.
   - "Marketplace" says "People can add skills as Claude plugins". I can't tell if that is a setting that is turned on or just a description.
   - I would skip "Single sign-on" and "Audit log". They look healthy ("Microsoft, verified" and "Kept 365 days") and need no action.

#### Reader B6: `closed-unverified`, 1440 by 900, the four questions

Picture: [screenshots/closed-unverified-1440.png](screenshots/closed-unverified-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It lists six areas an organisation sets up for its Claude agents: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations. Each row shows its current status on the right.

2. **What would I do first?** I would click the "Single sign-on" row. It is the only one with a yellow dot, and it says "Microsoft, unverified", so it looks unfinished.

3. **What do I expect to happen after that?** I expect a detail page for single sign-on to open. It should show the Microsoft setup and a way to verify it, such as a "Verify" button or a step to confirm a domain. After that, the yellow dot should turn green or the row should say "verified".

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is a system prompt or standing instructions, but the label does not say so and the preview is cut off.
   - "App registrations: 3 active" does not say which apps or what they are registered with.
   - "Knowledge, skills & tools" shows only a git address, so I cannot tell where the skills and tools come in.
   - "Marketplace" is vague. "People can add skills as Claude plugins" does not say whether this is a switch that is on or just a description.
   - I would skip "Audit log". "Kept 365 days" looks like a setting that is already fine.
   - The page has no explanation text, so I cannot tell whether "unverified" means sign-on is broken or just not yet confirmed.

#### Reader B7: `apps-register-form`, 1440 by 900, the four questions

Picture: [screenshots/apps-register-form-1440.png](screenshots/apps-register-form-1440.png)

1. **What is this page for?** It is an admin "Deployment" settings page for an AI agent product. The open dialog is for registering a new app, so an agent can sign people in. Behind it is a list of existing app registrations and their secret expiry dates.

2. **What would I do first?** I would type a name for the app in the "Name" field, which is already focused. But honestly, the more urgent thing is behind the dialog: "Acme Copilot" has a secret that expired 5 days ago and people are affected. If I had not meant to register a new app, I would press Cancel and click "Extend 1 year" on that row instead.

3. **What do I expect to happen after that?** After typing a name, the "Register" button should become active. Clicking it should close the dialog and add a new row to the App registrations list. I would expect to be shown a new secret or ID to copy, probably just once. If I extended the expired secret instead, I would expect the red warning to go away.

4. **What do I not understand, or would skip?**
   - "Redirect URL, not needed for Copilot": I would skip this. I don't know when it *is* needed, and "From the agent's settings" does not tell me where to find it.
   - I don't know what "Copilot" means here: a Microsoft product, or just this company's name for their agent.
   - The dialog covers the text I need: the explanation under "App registrations", the "…people affected" warning, and the expiry details are all cut off.
   - It is not clear if registering a new app fixes the expired one, or if those are separate things.
   - "What agents are to…" is cut off, so I can't tell what that row is.
   - I would ignore the other rows (Knowledge, Single sign-on, Audit log, Marketplace); they look already set up.

#### Reader B8: `apps-other`, 1440 by 900, the four questions

Picture: [screenshots/apps-other-1440.png](screenshots/apps-other-1440.png)

1. **What is this page for?**
   It is an admin "Deployment" settings page for a company's AI agents. The open dialog is for registering a new app, here named "Helpdesk assistant (EU)", so it can sign in.

2. **What would you do first?**
   I would check that the name and the redirect URL (`https://helpdesk.acme.com/callback`) are right, then click **Register**. Both fields are already filled in.

3. **What do you expect to happen after that?**
   The dialog should close and "Helpdesk assistant (EU)" should appear as a new row in the App registrations list, with a secret expiry date. I would also expect to be shown a client ID or secret to copy, probably only once.

4. **What do you not understand, or would you skip?**
   - "Redirect URL, not needed for Copilot" is unclear. I can't tell whether this app counts as a Copilot one, so I don't know if the field should be filled or left blank.
   - A "Helpdesk assistant" already exists in the list, and the EU one uses what looks like the same helpdesk URL. I'm not sure if that is intended or a duplicate.
   - The dialog covers the more urgent problem: "Acme Copilot" has a secret that expired 5 days ago, with "4 people affected" in red. I would want to deal with that first, probably with the "Extend 1 year" button, which is partly hidden.
   - The dialog hides part of the explanatory text ("For agents that sign…", "Extending keeps the…"), so I can't read what registering or extending actually does.
   - I would skip the rows above (Knowledge, Single sign-on, Audit log, Marketplace, "What agents are to…"). They look already set up and unrelated to this task.

#### Reader B9: `apps-extended`, 1440 by 900, the four questions

Picture: [screenshots/apps-extended-1440.png](screenshots/apps-extended-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how a company's AI agent setup is configured: knowledge source, single sign-on, audit log, marketplace, agent instructions, and app registrations. The open section manages the secrets that apps like Microsoft Copilot use to sign in.

2. **What would I do first?** I would click "Extend 1 year" next to "Acme Copilot (test)". Its secret expires in 12 days, and it is the only item flagged with a warning.

3. **What do I expect to happen after that?** The row should turn green and show a new expiry date about a year out, like the "Acme Copilot" row above it. The "1 secret expires in 12 days" warning in the section header should go away. The page says extending keeps the same secret, so nothing should need changing in the agent itself.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is a system prompt or instructions, but the preview text is cut off.
   - I can't tell what the "..." menus hide. Probably actions like rotate or delete, but that is a guess.
   - It is not clear why only one row has an "Extend 1 year" button. Presumably it only shows when expiry is near.
   - "Marketplace: People can add skills as Claude plugins" is vague about who "people" are.
   - I would skip the top five rows and "Register app". They all look healthy and need no action.

#### Reader B10: `apps-extend-failed`, 1440 by 900, the four questions

Picture: [screenshots/apps-extend-failed-1440.png](screenshots/apps-extend-failed-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's AI agents are set up: knowledge source, single sign-on, audit log, marketplace, agent instructions and app registrations. The open section manages the client secrets that apps like Acme Copilot use to sign in.

2. **What would you do first?** I would click "Extend 1 year" on the Acme Copilot row. Its secret has expired, the last attempt to extend it failed, and 14 people are affected.

3. **What do you expect to happen after that?** The red error should go away and the row should show a new expiry date about a year out. The red "1 secret expired, 14 people affected" note in the header should clear, and sign-ins should work again. Then I would extend "Acme Copilot (test)", which expires in 12 days.

4. **What do you not understand, or would you skip?**
   - "Try again" is in the red error text, but it is not clear whether it is a link or whether I should press "Extend 1 year" again.
   - The error does not say why the extension failed, so I do not know whether retrying will help.
   - "Extending keeps the same secret" is reassuring, but I am not sure whether anything must be updated on the Microsoft Copilot side.
   - I do not know what is behind the "…" menus; I would guess options like rotate or delete.
   - "What agents are told" is a vague label; I assume it means the instructions given to the agents.
   - Helpdesk assistant has no "Extend" button, presumably because it does not expire until Sep 2, 2027.
   - I would skip the five collapsed rows at the top and "Register app", since they all look healthy and are not related to the problem.

#### Reader B11: `apps-fresh-empty`, 1440 by 900, the four questions

Picture: [screenshots/apps-fresh-empty-1440.png](screenshots/apps-fresh-empty-1440.png)

1. **What is this page for?** It is a settings page called "Deployment" for setting up how AI agents connect to a company's knowledge, skills and tools. Each row is one part of the setup, with its current status on the right.

2. **What would I do first?** I would click "What agents are told", because it says "No description yet" and is the only unfinished row not marked optional. The knowledge source is already connected, so that row needs nothing.

3. **What do I expect to happen after that?** I expect the row to expand, like "App registrations" does, and show a text box where I write a description for agents. After saving, the status on the right should change from "No description yet" to the description or a "set" label.

4. **What do I not understand, or would skip?**
   - I would skip "Single sign-on" and "Marketplace", since both say "Optional".
   - I would skip "Register app" unless I use an agent like Microsoft Copilot that signs in with a client ID and secret.
   - "Marketplace - not registered with Claude" is unclear: I can't tell what gets registered or what that gives me.
   - "What agents are told" is vague: I can't tell whether it is a description of the deployment, or instructions to the agents.
   - "Audit log - Kept forever" doesn't say what is logged, or whether "forever" is a choice I can change.
   - The page has no explanation at the top and no sign of which steps are required or whether the setup is complete.

#### Reader B12: `apps-error`, 1440 by 900, the four questions

Picture: [screenshots/apps-error-1440.png](screenshots/apps-error-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's agent setup is configured: the knowledge source, single sign-on, audit log, marketplace, the instructions agents get, and app registrations.

2. **What would I do first?** I would click "Retry" in the red box. The "App registrations" section says "Could not load the app registrations", and it is the only thing on the page that is broken.

3. **What do I expect to happen after that?** I expect the error to go away and a list of registered apps to appear, or an empty list if there are none. If it fails again, I expect the same red message to stay.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instruction text given to agents, but the preview is cut off, so I can't tell.
   - "Knowledge, skills & tools" covers three things, but the status only mentions one git repository. I can't tell what the skills and tools are.
   - "Marketplace" says "People can add skills as Claude plugins". I don't know which people, or where they add them.
   - I would not click "Register app" while the list is failing to load. I can't see what is already registered, and I don't know if registering would work.
   - I would skip the four rows that look fine: single sign-on, audit log, marketplace, and knowledge.

#### Reader B13: `closed`, 1440 by 900, the four questions and a fifth: "For each of the six rows, say in a few words what the grey or coloured text on its right tells you, and whether it asks you to do something."

Picture: [screenshots/closed-1440.png](screenshots/closed-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It shows how an organisation's Claude setup is configured, with one row per area and a short status on each.

2. **What would I do first?** I would click the "App registrations" row. It is the only one in red, and it says a secret has expired and 14 people are affected.

3. **What do I expect to happen after that?** I expect a detail page to open that shows which app registration has the expired secret. It should let me enter or generate a new secret, and perhaps show who the 14 people are. After I fix it, the row should turn grey again.

4. **What do I not understand, or would skip?**
   - "What agents are told" is cut off, so I can't read the full text. I assume it is the instructions given to agents, but I'd have to open it to be sure.
   - "App registrations" does not say which apps, or what "affected" means for those people (locked out? a tool not working?).
   - "Marketplace" is a little unclear: I can't tell whether "People can add skills" is a setting that is switched on or just a description.
   - I would skip the first three rows, since they look healthy.

5. **The six rows:**

| Row | What the text on the right tells me | Asks me to act? |
|---|---|---|
| Knowledge, skills & tools | It is connected to a git repository at git.acme.com/acme/knowledge. | No. |
| Single sign-on | Sign-in goes through Microsoft and is verified. | No. |
| Audit log | Logs are kept for 365 days. | No. |
| Marketplace | People are allowed to add skills as Claude plugins. | No. |
| What agents are told | A preview of the instruction text, starting "Acme Engineering: processes, runbooks and…". | No. |
| App registrations | In red: one secret has expired and 14 people are affected. | Yes, this is a problem to fix. |

#### Reader B14: `closed-fresh`, 1440 by 900, the four questions and a fifth: "For each of the six rows, say in a few words what the grey or coloured text on its right tells you, and whether it asks you to do something."

Picture: [screenshots/closed-fresh-1440.png](screenshots/closed-fresh-1440.png)

1. **What is this page for?** It is a "Deployment" settings page. It lists six areas an admin sets up for an organisation's AI agent deployment, and each row shows its current status.

2. **What would I do first?** I would click "What agents are told", because it says "No description yet" and sounds like the thing that most affects how the agents behave.

3. **What do I expect to happen?** I expect a detail page or panel to open with a text box where I write a description for the agents. After saving, the row's status should change from "No description yet" to something showing it is set.

4. **What do I not understand, or would skip?**
   - I would skip "Single sign-on" and "Marketplace", because both say "Optional".
   - I am not sure what "App registrations" means here: which apps, and registered with what.
   - "Marketplace … not registered with Claude" is unclear: I can't tell what registering does or why I would want it.
   - "What agents are told" is vague: the status calls it a "description", but I can't tell what it is a description of.
   - Nothing on the page says which rows are required or whether the setup is complete.

5. **The status text on the right of each row** (all of it is grey; I see no coloured text):
   - **Knowledge, skills & tools** - "Connected to git.acme.com/acme/knowledge": it is already linked to a git repository. It does not ask me to do anything.
   - **Single sign-on** - "Optional, not set up": it is not configured, and it doesn't have to be. It does not ask for action.
   - **Audit log** - "Kept forever": logs are never deleted. It is information only and does not ask for action.
   - **Marketplace** - "Optional, not registered with Claude": it is not registered, and it doesn't have to be. It does not ask for action.
   - **What agents are told** - "No description yet": something is missing. The "yet" hints that I should add one, but it does not say so directly.
   - **App registrations** - "None yet": no apps are registered. The "yet" hints faintly that I might add some, but it does not say whether I need to.

#### Reader C1: `closed`, 375 by 812, the four questions

Picture: [screenshots/closed-h812-375.png](screenshots/closed-h812-375.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It lets an administrator manage how Claude is set up for an organization (Acme): the knowledge source, sign-in, audit log, plugin marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would tap "App registrations". It is the only row in red, and it says 1 secret expired and 14 people are affected.

3. **What do I expect to happen after that?** I expect a detail screen that shows which app's secret expired and who is affected. I expect it to offer a way to renew or replace the secret, so those 14 people can work again.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is the instruction text given to agents, but the preview is cut off and the label is vague.
   - "App registrations" does not say which apps or what the secret is for, so I cannot judge how serious the problem is until I open it.
   - "Knowledge, skills & tools" bundles three things, but the subtitle only mentions one git repository.
   - I would skip "Single sign-on", "Audit log" and "Marketplace" for now. They look healthy and need no action.

#### Reader C2: `closed-soon`, 375 by 812, the four questions

Picture: [screenshots/closed-soon-h812-375.png](screenshots/closed-soon-h812-375.png)

1. **What is this page for?** It is an admin settings page called "Deployment" for an organisation's Claude setup. It lists six areas to manage: knowledge sources, single sign-on, audit log, marketplace, agent instructions, and app registrations.

2. **What would I do first?** I would tap "App registrations". It is the only row with a warning: a yellow dot and "1 secret expires in 12 days".

3. **What do I expect to happen after that?** I expect a detail page listing the registered apps and their secrets. The expiring one should be flagged, with a way to renew or rotate it.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is a system prompt or instructions given to agents, but the truncated preview doesn't confirm that.
   - "Marketplace: People can add skills as Claude plugins" does not say whether this is a setting that is switched on or just a description.
   - "App registrations" does not say which apps or what the secret is used for.
   - I would skip "Single sign-on" and "Audit log". Both look healthy ("Microsoft, verified" and "Kept 365 days") and need no action.

#### Reader C3: `closed-fresh`, 375 by 812, the four questions

Picture: [screenshots/closed-fresh-h812-375.png](screenshots/closed-fresh-h812-375.png)

1. **What is this page for?** It is a "Deployment" settings page for an organisation's Claude agent setup. It lists six areas to configure: knowledge, skills and tools; single sign-on; audit log; marketplace; what agents are told; and app registrations. Each row shows its current status.

2. **What would I do first?** I would tap "What agents are told". It says "No description yet", and it looks like the one unfinished item that directly affects how the agents behave.

3. **What do I expect to happen after that?** I expect a new screen to open with a text box where I can write a description or instructions for the agents, and a way to save it. After saving, the row should show the description or a "set" status instead of "No description yet".

4. **What do I not understand, or would skip?**
   - "Marketplace - Optional, not registered with Claude" is unclear. I can't tell what the marketplace offers or what "registered with Claude" means. I would skip it since it is marked optional.
   - "App registrations - None yet" is vague. I don't know what kind of app would be registered or whether I need one.
   - "What agents are told" is also a little ambiguous: it could be a description of the organisation or the agents' actual instructions.
   - "Audit log - Kept forever" is clear, but I would not touch it.
   - "Single sign-on" is marked optional and not set up, so I would skip it for now.
   - The knowledge row already shows a connected repository (git.acme.com/acme/knowledge), so I would leave it alone.

#### Reader C4: `apps-reveal`, 1440 by 900, the four questions

Picture: [screenshots/apps-reveal-1440.png](screenshots/apps-reveal-1440.png)

1. **What is this page for?**
   It is a Deployment settings page for an admin. A pop-up on top is showing a new client secret for the app "Acme Copilot (EU)". The secret is shown only this once, and it is meant to be pasted into the Teams Developer Portal's OAuth client registration.

2. **What would you do first?**
   I would click the copy button next to the secret and paste it straight into the Teams Developer Portal (or a password manager). Only then would I click "Done: I've saved it".

3. **What do you expect to happen after that?**
   The pop-up closes and the secret can never be viewed again. I am back on the app registrations list, where the Acme Copilot (EU) row should now show a fresh expiry date instead of a warning.

4. **What do I not understand, or would skip?**
   - The line "Paste these too: Base URL, Client ID, endpoints, Scope" is collapsed. I can't tell whether I need those values right now, but it says they are also under the ··· menu on the row, so I would skip it for now.
   - The pop-up hides most of the list behind it. I can't read the red text on the second row or the red word ending in "…fected" at the top right, so I don't know which apps have a problem or how serious it is.
   - It doesn't say whether the old secret stopped working the moment this one was made, or keeps working for a while.
   - The other rows (Knowledge, Single sign-on, Audit log, Marketplace) have nothing to do with this task, so I would ignore them.

#### Reader C5: `apps-reveal-values`, 1440 by 900, the four questions

Picture: [screenshots/apps-reveal-values-1440.png](screenshots/apps-reveal-values-1440.png)

1. **What is this page for?** It is a dialog that shows a newly created client secret for an app called "Acme Copilot (EU)". It wants me to copy the secret now, because it is shown only once. The secret and the other values are meant to be pasted into the Teams Developer Portal's OAuth client registration.

2. **What would I do first?** I would click the copy button next to the client secret and paste it somewhere safe, such as a password manager or straight into the Teams Developer Portal. Then I would copy the Base URL, Client ID, the two endpoints and the Scope into the same place.

3. **What do I expect to happen after that?** After I click "Done: I've saved it", the dialog closes and the secret can never be viewed again. I would be back on the Deployment page, with the app listed under "App registrations". If I lost the secret, I would have to make a new one with "New secret" in the "···" menu on the app's row.

4. **What do I not understand, or would skip?**
   - I can't tell from the dialog where exactly each value goes in the Teams Developer Portal.
   - "Token endpoint, also the Refresh endpoint" is a little confusing. I assume it means I paste the same URL in two fields.
   - The scope "mcp" is not explained. I would just paste it as given.
   - I would not rush to copy the five lower values, since the page says they are also available later under the "···" menu.
   - The page behind the dialog is mostly hidden. I can see red text on some rows ("Secret e…", "…fected") that looks like warnings, but I can't read them.

#### Reader C6: `apps-reveal-other`, 1440 by 900, the four questions and a fifth: "Besides the client secret, do you need to paste anything else into the agent now? Why or why not, going only by what this page says?"

Picture: [screenshots/apps-reveal-other-1440.png](screenshots/apps-reveal-other-1440.png)

1. **What is this page for?** It is a Deployment settings page, and the open dialog shows a newly created client secret for the "Helpdesk assistant" app. The secret is shown only this once, so the dialog exists to make you save it.

2. **What would I do first?** I would click the copy button next to the secret and paste it into the agent's OAuth settings (or a password manager). Only then would I click "Done: I've saved it".

3. **What do I expect to happen after that?** The dialog closes and the secret can never be viewed again. The Helpdesk assistant row stays in the list, showing "Secret expires Dec 6, 2027". Sign-ins should work once the secret is in the agent's OAuth settings; until then they fail.

4. **What do I not understand, or would skip?**
   - I would skip the collapsed "Not changed: Base URL, Client ID, endpoints, Scope" line, since it says nothing there changed.
   - I would skip the rows behind the dialog (Knowledge, Single sign-on, Audit log, Marketplace), which are unrelated to this task.
   - The two other app rows are partly hidden. One has red "Secret e…" text and one has a yellow dot, and there is a red word ending in "…fected" at the top right. I can't read what they say, though they look like warnings about other apps' secrets.

5. **Anything else to paste besides the client secret?** No. The page says Base URL, Client ID, endpoints and Scope are "Not changed", so the values already in the agent are still correct. Only the secret is new. This assumes the agent was already set up with those values; if it wasn't, the page says they are available under the ··· menu on the app's row.

#### Reader C7: `apps-reveal-other`, 1440 by 900, one question: "Besides the client secret, do you need to paste anything else into the agent now? Why or why not, going only by what this page says?"

Picture: [screenshots/apps-reveal-other-1440.png](screenshots/apps-reveal-other-1440.png)

No. Only the client secret needs to go into the agent's OAuth settings.

The page says the Base URL, Client ID, endpoints, and Scope are "Not changed", so whatever the agent already has for those still works. Those values can also be found later under the ⋯ menu on the Helpdesk assistant row.

The secret is the only urgent item: it is "shown only now", and sign-ins fail until it is in place.

#### Reader C8: `apps-values`, 1440 by 900, the four questions

Picture: [screenshots/apps-values-1440.png](screenshots/apps-values-1440.png)

1. **What is this page for?** It is a pop-up that shows the setup values for an app called "Acme Copilot (test)". You copy these values into the Teams Developer Portal, under OAuth client registration, to connect the app.

2. **What would I do first?** I would open the Teams Developer Portal link, then copy each value across with the copy buttons, starting with the Base URL and Client ID.

3. **What do I expect to happen after that?** Each click on a copy button should put that value on my clipboard. Once all the values are pasted into Teams, I would press Done, the pop-up would close, and I would be back on the Deployment page.

4. **What do I not understand, or would skip?**
   - The client secret has no value to copy. It says it was shown only once, so if I did not save it, I must close this and use "New secret" in the ⋯ menu on the app's row. I would be unsure whether making a new secret breaks anything that already uses the old one.
   - "Token endpoint, also the Refresh endpoint" is a little unclear. I assume it means I paste the same URL into two fields in Teams.
   - The scope "mcp" is not explained. I would just copy it as it is.
   - The page behind the pop-up is mostly hidden. I can see red text on the app rows (it looks like "Secret e…" and "…fected"), which suggests a problem with a secret, but I cannot read it in full.

#### Reader C9: `apps-confirm-remove`, 1440 by 900, the four questions

Picture: [screenshots/apps-confirm-remove-1440.png](screenshots/apps-confirm-remove-1440.png)

1. **What is this page for?** It is an admin "Deployment" settings page for an organisation's AI agent setup. The open section, "App registrations", lists the apps that agents sign in with and when their secrets expire. A dialog on top is asking me to confirm removing the "Acme Copilot (test)" registration.

2. **What would I do first?** I would click Cancel. The dialog says 2 people will lose access, it cannot be undone, and the app was used 2 hours ago, so it is still in use. I would then deal with the more urgent problem behind it: "Acme Copilot" has a secret that expired 5 days ago, so I would click its "Extend 1 year" button.

3. **What do I expect to happen after that?** The dialog closes and nothing is removed. After extending, the red "Secret expired" warning on Acme Copilot should be replaced by a new expiry date about a year out. The red "4 people affected" notice in the header should shrink or go away.

4. **What do I not understand, or would skip?**
   - The dialog covers part of the page, so I cannot read the full explanation under "App registrations" or the full "4 people affected" message.
   - I cannot tell what "4 people affected" counts: the expired secret alone, or the expired one plus the one expiring in 12 days.
   - "What agents are told" is a vague label; I am guessing it is the instructions given to the agents.
   - Helpdesk assistant has no "Extend 1 year" button, presumably because its secret lasts until Sep 2, 2027, but that is not stated.
   - I would skip the other rows (Knowledge, Single sign-on, Audit log, Marketplace); they look healthy and need nothing from me.

#### Reader C10: `audit-unsaved`, 1440 by 900, the four questions and a fifth: "What does the "Save" button save? Say what on the page tells you."

Picture: [screenshots/audit-unsaved-1440.png](screenshots/audit-unsaved-1440.png)

1. **What is this page for?** It is a "Deployment" settings page for an organization's AI agent setup. It has six sections: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; and App registrations. The Audit log section is open.

2. **What would I do first?** I would check that 90 is the number of days I want in "Keep events for", then click Save. The section shows "Unsaved changes", so something there is pending.

3. **What do I expect to happen after that?** The "Unsaved changes" marker should go away. Audit log records older than 90 days would then be removed. The helper text says it "Applies without a restart", so it should take effect right away.

4. **What do I not understand, or would skip?**
   - The field has no unit next to it. Only the small grey text below says the number is days.
   - I can't tell what the value was before, so I don't know what the unsaved change is.
   - I don't know if saving deletes existing records older than 90 days immediately, and there is no warning about that.
   - "What agents are told" and "App registrations - 3 active" are vague without opening them.
   - I would skip the other five sections, since they are collapsed and look already set up.

5. **What does the "Save" button save?** It saves the Audit log retention setting, meaning the "Keep events for" value of 90 days. Three things on the page tell me this:
   - The button sits inside the expanded Audit log card, directly under that field.
   - The "Unsaved changes" marker is in that card's header only.
   - That field is the only editable field visible on the page.

#### Reader C11: `two-open`, 1440 by 900, the four questions and a fifth: "What does the "Save" button save? Say what on the page tells you."

Picture: [screenshots/two-open-1440.png](screenshots/two-open-1440.png)

1. **What is this page for?** It is a "Deployment" settings page for an organisation's AI agent setup. An admin uses it to manage the knowledge source, single sign-on, the audit log, the marketplace, what agents are told, and app registrations.

2. **What would I do first?** I would click "Extend 1 year" next to Acme Copilot. Its secret expired 5 days ago and the page says in red that none of its 14 people can sign in.

3. **What do I expect to happen after that?** The red warning should go away and the row should show a new expiry date about a year out. The 14 people should be able to sign in again without anyone changing a secret, because the page says "Extending keeps the same secret." I would then extend Acme Copilot (test) as well, since it expires in 12 days.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. It looks like a shared instruction text for agents, but the preview is cut off.
   - I can't tell what the "…" menus on each app row contain.
   - The "Keep events for" box has no unit beside it. You only learn it means days from the small grey text below.
   - I would skip Knowledge, Single sign-on and Marketplace. They look healthy ("Connected", "Microsoft, verified") and need no action.

5. **What does the "Save" button save?** It saves the audit log retention period, meaning the number in "Keep events for" (currently 365 days). The page tells me this because the button sits inside the Audit log card, directly under that one field, and it is the only input in the card. The helper text "Applies without a restart" also suggests the change takes effect as soon as you save. The button does not look like it saves the other sections, which each have their own row or their own buttons.

#### Reader C12: `sso-unverified`, 1440 by 900, the four questions

Picture: [screenshots/sso-unverified-1440.png](screenshots/sso-unverified-1440.png)

1. **What is this page for?**
   It is a deployment settings page. The open section sets up single sign-on, so people can log in with their existing Microsoft account instead of a password.

2. **What would I do first?**
   I would click "Test sign-in configuration". The fields are already filled in and the status says "Unverified - sign in once to confirm".

3. **What do I expect to happen after that?**
   I expect it to check the provider address, then the application ID and secret. It will probably send me to a Microsoft login to sign in once. If that works, the status should change from "Unverified" to verified, and the yellow dot at the top should change too. Then I would click Save.

4. **What do I not understand, or would skip?**
   - I would skip "Advanced", since it says the defaults are sensible.
   - I would leave "Application secret" alone, since it is already saved.
   - The Redirect URI points to `127.0.0.1`, a local address. I am not sure whether that is right for a real deployment or whether I need to copy it into Microsoft's side.
   - It is unclear whether I should test before saving or save before testing.
   - "Sign in once to confirm" and the test button may be the same step or two separate steps; the page does not say.
   - The section at the bottom is cut off, so I cannot tell what it is.

#### Reader C13: `told`, 1440 by 900, the four questions

Picture: [screenshots/told-1440.png](screenshots/told-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment" for an organization's Claude agent setup. It shows how agents are connected to company knowledge, sign-on, audit logging, a plugin marketplace, and app registrations. The open section, "What agents are told", sets the description every agent receives at the start of each session.

2. **What would I do first?** I would click the "Platform message (fixed, sent first)" disclosure to read what agents are told before my own description. Then I would click "Edit description", because the current text is only 114 of 6,000 characters and quite vague.

3. **What do I expect to happen after that?** The platform message should expand in place and show read-only text. "Edit description" should turn the grey box into an editable text field with Save and Cancel buttons and a live character count. After saving, new agent sessions should get the new description; sessions already running probably would not.

4. **What do I not understand, or would skip?**
   - "App registrations - 3 active" is unclear. I can't tell which apps these are or why they are registered.
   - "Whatever it may read in the repository" is ambiguous. I think it means the description is sent regardless of the repository's contents, but it could be read as overriding them.
   - "Marketplace - People can add skills as Claude plugins" does not say who "people" are (everyone, or only admins).
   - I can't tell whether the description box is greyed out because it is read-only until I click Edit, or because it is disabled.
   - I would skip Single sign-on and Audit log. They look already configured ("Microsoft, verified", "Kept 365 days") and need no action.

#### Reader C14: `marketplace`, 1440 by 900, the four questions

Picture: [screenshots/marketplace-1440.png](screenshots/marketplace-1440.png)

1. **What is this page for?**
   It is an admin settings page for a "Deployment". It shows six setup areas: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. The Marketplace section is open, and it is about letting people add the deployment's skills as Claude plugins in Cowork and on claude.ai.

2. **What would you do first?**
   I would click "Register this deployment with Claude" to expand it and read the steps. The page already says "Registered", so I would only be checking that the registration was really done, not changing anything.

3. **What do you expect to happen after that?**
   I expect the row to unfold in place and show instructions, perhaps a URL or a code to copy into my Claude organization settings. I do not expect it to change anything by itself. The status line and the "Mark as not registered" button should stay as they are.

4. **What do you not understand, or would you skip?**
   - "External agent access" is named twice, but it is not on this page. I do not know where it is.
   - "Mark it registered below" suggests the page cannot check the registration itself. I am not sure whether "Registered" means it really works or only that someone clicked the button.
   - "Claude Code and Codex need none of this" is unclear. I cannot tell whether they already work or are just not covered here.
   - The difference between "Marketplace" and "App registrations" is not obvious.
   - "What agents are told" is vague. I guess it is an instruction text given to agents.
   - I would not click "Mark as not registered". It looks like it would bring back an "ask an admin" message for everyone, and there is no hint of whether it asks for confirmation.
   - I would skip Single sign-on, Audit log and Knowledge, since they already look set up.

#### Reader C15: `apps-reveal`, 1440 by 900, one question: "Where would you paste the secret shown in the pop-up, and how would you get there, going only by what this page says?"

Picture: [screenshots/apps-reveal-1440.png](screenshots/apps-reveal-1440.png)

The secret goes into the Teams Developer Portal, in the OAuth client registration.

To get there, going only by the page:

- Copy the secret with the copy button next to it in the pop-up. It is shown only now.
- Go to dev.teams.microsoft.com, the address the pop-up gives for the Teams Developer Portal.
- Open the OAuth client registration there and paste the secret.

The page does not say which menu or field inside the portal to use. It only names the portal and "OAuth client registration".

The pop-up also says to paste the Base URL, Client ID, endpoints and Scope in the same place. Those are in the expandable line under the secret, and also under the ⋯ menu on the Acme Copilot (EU) row.

If you lose the secret, the page says to use "New secret" in that row's ⋯ menu.

#### Reader C16: `apps-reveal`, 1440 by 900, one question: "If you lose the secret shown in the pop-up after closing it, what would you do, going only by what this page says?"

Picture: [screenshots/apps-reveal-1440.png](screenshots/apps-reveal-1440.png)

You would make a new secret. The pop-up says: "Lost it? Use New secret in the ⋯ menu on its row."

So you would find the Acme Copilot (EU) row in the app list, open its ⋯ menu, and choose **New secret**. The old secret cannot be shown again, because the page says it is "shown only now."

#### Reader C17: `apps-values`, 1440 by 900, one question: "You need the client secret for this registration. Where is it, and how would you get one, going only by what this page says?"

Picture: [screenshots/apps-values-1440.png](screenshots/apps-values-1440.png)

The client secret is not on this page. The dialog says it was shown only once, when it was made.

To get one, close this dialog. Then open the ··· menu on the row for this registration (Acme Copilot (test)) and choose **New secret**.

#### Reader C18: `apps-open`, 375 by 812, the four questions

Picture: [screenshots/apps-open-h812-375.png](screenshots/apps-open-h812-375.png)

1. **What is this page for?** It is an admin settings page for a company's deployment of Claude. It shows how knowledge, sign-on, audit logs, the marketplace and app registrations are set up.

2. **What would I do first?** I would click "Extend 1 year" under Acme Copilot. Its secret expired 5 days ago and 14 people cannot sign in, which is the only thing in red.

3. **What do I expect to happen after that?** The red warning should go away and the 14 people should be able to sign in again. The page says extending keeps the same secret, so nothing should need to be reconfigured in Copilot. The row should show a new expiry date about a year out.

4. **What do I not understand, or would skip?**
   - I am not sure how extending an already expired secret works, or whether it takes effect immediately or asks for confirmation first.
   - I do not know what the "..." menus hold; probably options like rotating or deleting the secret.
   - "What agents are told" is vague. It looks like an instruction or description given to agents, but the text is cut off.
   - I would leave Acme Copilot (test) for after the urgent fix; it has 12 days left.
   - I would skip the top rows (Knowledge, Single sign-on, Audit log, Marketplace) and Helpdesk assistant. They all look healthy.

#### Reader C19: `kb`, 1440 by 900, the four questions

Picture: [screenshots/kb-1440.png](screenshots/kb-1440.png)

1. **What is this page for?** It is a deployment settings page. It connects the deployment to one git repository that stores its knowledge, skills and tools. It is already connected to `git.acme.com/acme/knowledge`.

2. **What would I do first?** I would click "Test connection". The address and token are already filled in and saved, so there is nothing to type first.

3. **What do I expect to happen after that?** The page checks the address and token against the git host. It then looks for the three folders (KnowledgeBase, Skills, Plugins) and fills in "the versions". I expect a success or failure message near the button.

4. **What do I not understand, or would skip?**
   - "Fills in the versions" is unclear. No version fields are visible, so I do not know what gets filled in or where.
   - The intro says "tools" but the third folder is called "Plugins". I assume they are the same thing, but the page does not say so.
   - "Open change requests will stop working" is vague. I guess it means pull requests, but I am not sure.
   - I would leave the repository address alone, because the warning says changing it carries nothing over.
   - I would leave the three folder names alone, since they are only for repositories laid out by someone else.
   - I would skip the "Advanced" section, as it says to open it only if needed.
   - I see no Save button in the screenshot, so I do not know how changes are applied. It may be below the visible area.

#### Reader C20: `apps-ok`, 1440 by 900, the four questions

Picture: [screenshots/apps-ok-1440.png](screenshots/apps-ok-1440.png)

1. **What is this page for?** It is an admin settings page called "Deployment". It controls how AI agents are set up for a company (Acme): where their knowledge comes from, how people sign in, how long logs are kept, and which apps may connect.

2. **What would I do first?** Everything already looks set up, so I would check the open "App registrations" section. If I needed to connect a new agent, I would click "Register app".

3. **What do I expect to happen after that?** A form should ask for the app's name. Then it should give me a client ID and a secret to paste into the other app, such as Microsoft Copilot. The new app would appear in the list with an expiry date, and the count would go from 3 to 4 active.

4. **What do I not understand, or would skip?**
   - "What agents are told" is unclear. I guess it is an instruction text given to the agents, but the preview is cut off.
   - "Marketplace" is vague. "People can add skills as Claude plugins" does not tell me who the people are or where the skills go.
   - The "..." menus on each app do not show what they offer. I guess rename, renew secret, or delete.
   - I cannot tell what happens when a secret expires, or whether I will be warned.
   - I would skip Single sign-on and Audit log, since they look finished ("Microsoft, verified", "Kept 365 days").

### The builder's readers, S1 to S8 and T1 to T4 (earlier wording, not counted for the verdict)

Given to this reviewer with the pictures each reader saw. Printed as they came, with each file's own note on what its readers saw.

#### Fresh reads of the shorter page, first round (build 3764be05, two steps before the current one)

**The wording these readers saw has changed since.** In what they saw: Knowledge said "Connected, git.acme.com/acme/knowledge"; Marketplace said "Registered with Claude" (fresh: "Not registered"); What agents are told said "Platform message and your description" (fresh: "Platform message only"); Single sign-on on a fresh deployment said "Not set up"; App registrations said "1 secret expired" or "1 secret expires soon"; the menu opened with a grey line on who uses the registration; the Register dialog's fields were "Name" (placeholder "e.g. Acme Copilot") and "Redirect URL" (placeholder "Not needed for Microsoft Copilot"). The second round is in the second round below, with what changed after it.

Eight models, each given one picture and the questions below and nothing else. They had never seen the product. Answers are word for word. Pictures are the builder's captures, cut to the page's one column (dialogs keep the window).

Questions for all: 1. What is this page for? 2. What would you do first? 3. What do you expect to happen after that? 4. What on this page do you not understand, or would you skip? Some had a fifth, given with the answer.

##### S1. `s1.png`: all rows closed, a secret expired (`?s=open`), 1440

1. This looks like an admin settings page for how the product is set up in a company. It lists six areas (knowledge source, sign-in, audit log, marketplace, agent instructions, app registrations), each with a one-line status on the right.

2. I would click "App registrations" first, because "1 secret expired" is the only thing in red and looks like the one problem on the page.

3. I expect a detail page to open that lists the registered apps, shows which secret expired and when, and gives me a way to renew or replace it. I expect the red status on this page to clear once that is done.

4. Things I do not understand or would skip:
- "Deployment" as a title: I am not sure if it means "this installation's settings" or something about releasing software. Nothing on the page says who it is for or what it covers.
- "Marketplace, Registered with Claude": I do not know what marketplace this is or what being registered means for me.
- "What agents are told, Platform message and your description": I can guess it is the instructions given to AI agents, but "platform message" and "your description" are unclear, and I do not remember writing a description.
- "App registrations": I do not know which apps, or what breaks while the secret is expired. The page does not say how urgent it is.
- "Knowledge, skills & tools": the status only mentions a git address for knowledge, so I cannot tell if skills and tools are also fine.
- I would skip Single sign-on and Audit log, since they read as healthy ("Microsoft, verified", "Kept 365 days").
- Every row looks the same and only the arrow hints that it is clickable. There is no intro line, no navigation and no way back visible, so I do not know where this page sits in the product.

##### S2. `s2.png`: all rows closed, a fresh deployment (`?d=fresh&s=empty`), 1440

1. It is a settings page for an administrator of one installation of the product, titled "Deployment". It lists six areas with the current state of each: Knowledge, skills & tools (Connected, git.acme.com/acme/knowledge), Single sign-on (Not set up), Audit log (Kept forever), Marketplace (Not registered), What agents are told (Platform message only), App registrations (None yet). It reads as a status overview with a way into each area.

2. I would click "Single sign-on", because "Not set up" is the clearest gap and it is the one I recognise as something a company needs before letting people in. If I were only looking around, I would click the first row, "Knowledge, skills & tools", since it is the only one already connected and probably the core of the product.

3. I expect the row to open a detail page or panel for that one area (the arrow on the right suggests it goes somewhere, not that it expands in place). For Single sign-on I expect a form asking for an identity provider and its details, and that the row would read something like "Set up" or the provider name when I come back.

4. Things I do not understand or would skip:
- "What agents are told" and its value "Platform message only". I guess it is a message or instructions given to AI agents, and that I could add my own on top of a built-in one, but the wording does not say that, and I do not know what "platform message" contains.
- "Marketplace: Not registered". I cannot tell if this means my deployment is listed in some marketplace, or that I can get things from one, or whether registering costs money or makes something public. I would skip it.
- "App registrations: None yet". I do not know what kind of app (a chat app, an OAuth client, my own software), nor how it differs from "Marketplace" or from "tools" in the first row.
- "Knowledge, skills & tools" groups three things under one git address. I understand knowledge lives in a repository, but I do not know what "skills" and "tools" are here or why they share that connection.
- "Audit log: Kept forever" I understand, and would leave alone.
- The page has no line of explanation under the title, and nothing says which rows are required and which are optional, or in what order to do them. "Not set up", "Not registered" and "None yet" all look alike, so I cannot tell which of them is a problem.

##### S3. `s3.png`: App registrations open, a secret expired (`?s=open&o=apps`), 1440

Fifth question: After you do that first thing, do you have to change anything in Microsoft Copilot itself? Say what on the page tells you.

1. This is an admin settings page called "Deployment". It shows the setup of the product in rows: where the knowledge, skills and tools come from (a git repo, connected), single sign-on (Microsoft, verified), the audit log (kept 365 days), a marketplace listing, and what agents are told. The open section, "App registrations", lists agents that sign in with a client ID and secret, such as Microsoft Copilot, and when each secret expires.

2. I would click "Extend 1 year" on the "Acme Copilot" row. It is the only red item: "Secret expired 5d ago, sign-ins fail for 14 people", and the section header says "1 secret expired". Right after that I would do the same for "Acme Copilot (test)", which expires in 12 days.

3. I expect the red line to be replaced by a new expiry date about a year away, the "1 secret expired" label in the header to go away, and the 14 people to be able to sign in again. I might get a confirm step first. I cannot tell whether the year counts from today or from the old expiry date.

4. Things I do not understand or would skip:
- "Marketplace: Registered with Claude". I do not know what marketplace this is or what being registered does.
- "What agents are told: Platform message and your description". I can guess it is the instruction text agents get, but the summary does not tell me much.
- The "..." menus on each row. I do not know what is in them (maybe a new secret, or delete).
- "Helpdesk assistant" has no Extend button. I guess that is because its secret lasts until Sep 2, 2027, but the page does not say.
- "14 people": I cannot tell if that is people who tried and failed, or everyone who uses that app.
- I would skip the five rows at the top, since they all look healthy, and "Register app", since I am not adding anything.

5. No, I do not think so. The line under the section title says "Extending keeps the same secret." So the client ID and secret already stored in Copilot should keep working and nothing needs to be pasted there again. The page does not say this in so many words ("nothing to change in Copilot"), so it is my reading of that one sentence. It also does not say whether the 14 people have to retry or sign in again themselves.

##### S4. `s4.png`: Audit log open with an edit not saved (`?s=ok&o=audit&u=audit`), 1440

Fifth question: What does the "Save" button save? Say what on the page tells you.

1. It is a settings page called "Deployment" for a product that connects AI agents to a company's knowledge, skills and tools. Each row is one area of setup with its current status on the right: the knowledge source, single sign-on, the audit log, a marketplace, what agents are told, and app registrations. The open row sets how long audit log records are kept.

2. I would look at the open Audit log card, because it says "Unsaved changes". I would check that 90 is the number of days I want, then click Save.

3. I expect the "Unsaved changes" marker to go away and the row to show a settled status, something like "90 days". I expect the setting to take effect at once, since the help text says "Applies without a restart". I expect agent records older than 90 days to be removed from then on.

4. Things I do not understand or would skip:
- The field shows only "90" with no unit beside it. I learn it means days only from the small grey text underneath.
- I cannot see what the saved value was before, so I do not know what I am changing from. There is no Cancel or Discard button either.
- It does not say whether saving deletes existing records older than 90 days right away. That feels like something I should be warned about.
- The same thing is called "events", "records" and "recorded calls". I assume they are one thing but I am not sure.
- "Unset", "blank" and "0" all mean keep forever. That is three ways to say one thing.
- "Applies without a restart": a restart of what? I would skip it. It makes me wonder whether other settings do need one.
- "Marketplace, Registered with Claude": I do not know which marketplace or what is registered. I would skip it.
- "What agents are told, Platform message and your description": I guess this is the instruction text agents get, but the status line does not tell me much.
- "App registrations, 3 active": I do not know which apps. I would skip it.
- There is no link to see the audit log itself from here.

5. It saves the audit log retention setting only, the "Keep events for" number (90 days). What tells me: the Save button sits inside the Audit log card, right under that one field. The "Unsaved changes" marker is on the Audit log header and nowhere else. The other cards are closed and show settled statuses (Connected, verified, Registered, 3 active). The button itself only says "Save", so I am inferring this from where it sits, not from its label.

##### S5. `s5.png`: App registrations open with the menu on the second registration (`?s=menu&o=apps`), 1440

1. This is an admin settings page for one deployment of a product that gives AI agents a company's knowledge, skills and tools. Each row shows the state of one part of the setup: the knowledge source, single sign-on, the audit log, a marketplace listing, and what agents are told. The open section, "App registrations", manages the client ID and secret that agents such as Microsoft Copilot sign in with. It is flagging a problem: one secret has expired.

2. I would close the open menu, because it belongs to "Acme Copilot (test)", which is not the broken one. Then I would click "Extend 1 year" on the first row, "Acme Copilot", because its secret expired 5 days ago and sign-ins fail for 14 people.

3. I expect the red line under "Acme Copilot" to turn into a normal "Secret expires" date about a year out. I expect the 14 people to be able to sign in again without anyone changing anything in Copilot, since the page says extending keeps the same secret. I expect the red "1 secret expired" in the section header to go away, maybe replaced by a warning about the test app that expires in 12 days. The button has no "..." after its label, so I expect it to act at once, with no confirm step. I am not sure of that.

4. Things I do not understand or would skip:
- "Extending keeps the same secret" leaves me unsure why secrets expire at all if one click revives an expired one, and whether that is safe to do.
- I cannot tell when to pick "New secret..." over "Extend 1 year". I guess a new secret gives a new value that I must paste into Copilot, but nothing says whether the old one stops working right away.
- "Show setup values" is vague. I guess it shows the client ID and URLs. I do not know if it shows the secret too.
- "Marketplace, Registered with Claude" means nothing to me. I do not know which marketplace or what being registered does.
- "What agents are told, Platform message and your description" is unclear. I guess it is the instruction text agents receive.
- The grey line at the top of the menu, "2 people sign in with it, last used 2h ago", looks like a menu item at first. I take it as a warning about who is affected before I remove or change the registration.
- The test app has a yellow dot, the expired one has red text and no dot, and the healthy one has neither. The marking is not consistent.
- The menu covers the right side of the "Helpdesk assistant" row, so I cannot see whether it has an "Extend 1 year" button too.
- The title "Deployment" does not say what product or which deployment this is.
- I would skip the five rows above "App registrations", since they all look healthy, and I would skip "Register app" unless I had a new agent to add.

##### S6. `s6.png`: all rows closed, a secret expires soon (`?s=extended`), 375

1. It is an admin settings overview called "Deployment". It lists six setup areas for the organisation's installation, each with a one-line status: where the knowledge comes from (a git address), sign-in (Microsoft), audit log retention (365 days), a marketplace registration, what AI agents are told, and app registrations. It looks like a status page for someone who runs the product, not for an everyday user.

2. I would tap "App registrations". It is the only row with a warning: a yellow dot and "1 secret expires soon". Everything else reads as fine (connected, verified, kept, registered).

3. I expect a detail page listing the registered apps and their secrets, showing which secret is about to expire and on what date, with a way to renew or replace it. I would also expect a way back to this list.

4. Things I do not understand or would skip:
- "Marketplace: Registered with Claude". I do not know which marketplace this is, what was registered, or what I would do there.
- "What agents are told: Platform message and your description". I guess it is the instructions AI agents receive, but "your description" is unclear. Description of what, the company or the knowledge base? This row also shows no status, unlike the others.
- "Knowledge, skills & tools" puts three things under one git address. I understand "knowledge" as a repository, but not what "skills" and "tools" are or why they share one connection.
- "App registrations" and "secret" are technical terms. I can tell something needs attention, but not what breaks if the secret expires or how soon "soon" is.
- The title "Deployment" does not say what is deployed, and there is no product name, back button or menu, so I cannot tell where I am in the app.
- I would skip Single sign-on and Audit log. Both look finished and nothing asks me to act on them.

##### S7. `s7.png`: the Register dialog, empty (`?s=register-form&o=apps`), 1440

1. This is an admin settings page called "Deployment" for an organisation's setup of some agent or knowledge product. It lists the knowledge source, single sign-on, audit log, marketplace and app registrations. The open dialog, "Register an app", is for adding a new app to the "App registrations" list, which seems to be for outside agents that sign in to this system with a secret.

2. I would type a name for the app in the Name field, which is already focused. I would leave Redirect URL empty if the app is Microsoft Copilot, as the placeholder says it is not needed. Then I would click Register.

3. I expect the dialog to close and the new app to appear in the App registrations list with a secret expiry date, like the three already there. I also expect to be shown a client ID and secret once, to copy into the other app, but nothing in the picture confirms that. The Register button looks pale, so I think it is disabled until I type a name.

4. Things I do not understand or would skip:
   - I do not know what "app" means here or what registering gives me. The explanation under "App registrations" is hidden behind the dialog; I can only read "For agents that sign..." and "Extending keeps the...".
   - Redirect URL is unclear. The placeholder tells me when I do not need it, but not what to enter when I do, or which apps need it.
   - There is already an "Acme Copilot" and an "Acme Copilot (tes..." in the list, and the Name placeholder suggests "Acme Copilot" again. I would not know if I should register a new app or fix the old one.
   - The red "1 secret expired" and "Secret expired 5d a..." look more urgent than registering a new app. I would be tempted to close the dialog and press the "...nd 1 year" button (I guess "Extend 1 year") on that row instead.
   - Helpdesk assistant has no extend button and I do not know why. I would not touch the "..." menus.
   - I would skip the rows above (Knowledge, skills & tools, Single sign-on, Audit log, Marketplace, and "What agents are to...", which is cut off). They look already set up.

##### S8. `s8.png`: all rows closed, sign-on not verified (`?d=unverified&s=ok`), 1440

1. It is an admin settings page called "Deployment". It lists six areas an administrator sets up for the whole installation: where the knowledge, skills and tools come from, single sign-on, the audit log, a marketplace listing, what agents are told, and app registrations. Each row shows its current state on the right and has an arrow to open it.

2. I would click "Single sign-on". It is the only row with a yellow dot, and it says "Microsoft, unverified", so it looks like the one thing that is not finished.

3. I expect a detail page or panel for single sign-on to open. It should show the Microsoft connection and tell me what is missing to verify it, likely a domain check or a test login, with a button to verify. After that I expect the dot to turn green or go away and the row to say "verified".

4. Things I do not understand or would skip:
- "Marketplace: Registered with Claude". I do not know what marketplace this is, what was registered, or whether I need to do anything. I would skip it.
- "What agents are told: Platform message and your description". I can guess it is the text given to AI agents, but I cannot tell which "description" is mine or where I wrote it.
- "App registrations: 3 active". I do not know which apps these are or how they differ from single sign-on or the marketplace entry.
- "Knowledge, skills & tools" shows "Connected" and a git address. I get that it points at a repository, but not why three things sit under one address.
- "Audit log: Kept 365 days" is clear and looks fine, so I would leave it alone.
- The yellow dot has no legend. I assume it means "needs attention", but nothing says so, and no other row shows a dot to compare it with.
- The page has no intro line, so nothing tells me which rows are required and which are optional.

#### Fresh reads, second round

Four models, each given one picture and four questions and nothing else. Answers are word for word.

**These saw a build one step before the current one.** In what they saw: the Marketplace row said "Skills as Claude plugins, registered" (fresh: "Skills as Claude plugins, not registered"); the App registrations row said "1 secret expired, sign-ins fail"; the registration's line said "sign-ins fail for 14 people"; the menu opened with a grey line "2 people sign in with it, last used 2h ago" above a divider. What changed after them is listed at the end.

Questions: 1. What is this page for? 2. What would you do first? 3. What do you expect to happen after that? 4. What on this page do you not understand, or would you skip?

##### T1. `t1.png`: all rows closed, a secret expired, 1440

1. It is an admin settings overview for one installation of the product, titled "Deployment". It has six rows, each a setup area with its current state on the right and an arrow to open it: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations.

2. I would click "App registrations". It is the only row in red, and it says "1 secret expired, sign-ins fail", which reads as something broken right now.

3. I expect a detail page that lists the app registrations, shows which secret expired, and lets me enter or generate a new one. After that I expect the row to stop being red and sign-ins to work again.

4. Things I do not understand or would skip:
- "Single sign-on" says "Microsoft, verified" while "App registrations" says "sign-ins fail". These seem to contradict each other, and I cannot tell how the two rows relate or whose sign-ins are failing.
- "Marketplace: Skills as Claude plugins, registered". I do not know what was registered, or where.
- "What agents are told". I guess it is the instruction text given to AI agents, shown as a cut-off quote, but I am not sure which agents or where they see it.
- "Knowledge, skills & tools". I understand it is connected to a git repository, but not what "skills" and "tools" mean here.
- The word "Deployment" is not explained, and the picture shows no menu or way back.
- I would skip Audit log, Single sign-on and Knowledge, skills & tools, since they look fine.

##### T2. `t2.png`: all rows closed, a fresh deployment, 1440

1. What is this page for?
It is a settings page called "Deployment" for whoever administers this installation of the product. It lists six areas, each with a one-line status on the right: where the knowledge, skills and tools come from (connected to a git repository at git.acme.com/acme/knowledge), single sign-on (optional, not set up), the audit log (kept forever), a marketplace (skills as Claude plugins, not registered), "What agents are told" (no description yet), and app registrations (none yet). It reads as an overview of what is set up and what is not.

2. What would you do first?
I would click "What agents are told", because it says "No description yet". It sounds like the one thing that is plainly missing and that I could fill in myself by writing text. If I were only checking that the product works, I would click "Knowledge, skills & tools" first, since it is the top row and the only one that shows a real connection.

3. What do you expect to happen after that?
I expect the row to open a detail page or panel (the arrow on the right suggests it goes somewhere, not that it expands in place). There I expect a text box where I write a description of this organisation or knowledge base that AI agents get to read, with a save button. After saving, I expect to come back here and see the status change from "No description yet" to something like the first words of my text.

4. What on this page do you not understand, or would you skip?
- "Deployment" as a title: I am not sure if it means "this installation and its settings" or "the act of rolling something out". Nothing on the page explains it.
- "Marketplace: Skills as Claude plugins, not registered": I do not know which marketplace, who registers what with whom, or whether "not registered" is a problem or just an unused option.
- "App registrations: None yet": I do not know what kind of app this means (chat apps like [a chat product] or Teams, OAuth clients, something else) or whether I need one.
- "What agents are told": I can guess, but it is not clear which agents, or whether the "description" describes the company, the knowledge base, or rules for the agents.
- Nothing tells me which rows are required and which are optional. Only single sign-on says "Optional". The statuses all look the same grey, so I cannot tell "fine as is" from "you still need to do this".
- I would skip Single sign-on (it says optional), Audit log (it says kept forever, which sounds settled), and Marketplace and App registrations until I know what they are for.
- There is no intro line, no navigation and no way back visible in the picture, so I do not know where this page sits in the product.

##### T3. `t3.png`: all rows closed, a secret expires soon, 375

1. It is an admin settings page called "Deployment". It lists six parts of how the product is set up for one organisation: where its knowledge, skills and tools come from, sign-in, the audit log, a marketplace, what agents are told, and app registrations. Each row shows a one-line status and looks like it opens a detail page.

2. I would tap "App registrations". It is the only row with a yellow dot, and it says 1 secret expires in 12 days, so it is the only thing that seems to need me.

3. I expect a page listing the registered apps and their secrets with expiry dates, with the expiring one marked and a way to renew or replace it.

4. Things I do not understand or would skip:
- "Marketplace: Skills as Claude plugins, registered" is the least clear. I cannot tell what is registered, where, or whether this is a place I get things from or publish to.
- "What agents are told" I can only guess at. It is probably the instruction text given to AI agents, but the cut-off quote does not say which agents or what changing it would do.
- "Knowledge, skills & tools" puts three things in one row, and the status only mentions a git connection. I do not know what "skills" and "tools" mean here.
- "App registrations" does not say which apps or whose secret. I cannot tell if it relates to the Microsoft sign-in or to something else.
- The title "Deployment" made me expect releasing software, but the page reads like organisation setup.
- There is no back button, menu or intro line, so I do not know where I am in the product or whether I can change these or only view them.
- I would skip "Single sign-on" and "Audit log". They read as done ("Microsoft, verified", "Kept 365 days").

##### T4. `t4.png`: App registrations open with the menu on the second registration, 1440

1. It is an admin settings page called "Deployment" for a knowledge product that agents connect to. It lists how the deployment is set up: the knowledge source (a git repo), single sign-on, audit log, marketplace, what agents are told, and app registrations. The open section, App registrations, manages the client ID and secret that outside agents such as Microsoft Copilot sign in with. It shows three registered apps and when each secret expires.

2. I would close the open menu, because it belongs to the "Acme Copilot (test)" row, which is not the broken one. Then I would click "Extend 1 year" on the first row, "Acme Copilot", because its secret expired 5 days ago and sign-ins fail for 14 people. After that I would also extend the test one, which expires in 12 days.

3. I expect the red text on that row to go away and be replaced by a new expiry date about a year from now. I expect the red "1 secret expired, sign-ins fail" in the section header to clear. I expect the 14 people to be able to sign in again with nothing to change on the Copilot side, because the page says "Extending keeps the same secret". I do not know if it will ask me to confirm first or just do it.

4. Things I do not understand or would skip:
- "New secret..." versus "Extend 1 year". I guess a new secret replaces the old one and breaks sign-ins until someone pastes it into the other app, but the page does not say that. I would stay away from it.
- "Show setup values". I cannot tell which values these are (client ID, URLs, or the secret itself).
- The first line of the menu, "2 people sign in with it, last used 2h ago", is information, not an action, but it sits where a menu item would be. I first read it as something to click.
- I am not sure extending works on a secret that has already expired, or only on one that is about to. The button looks the same on both rows.
- Why one year is the only choice.
- "Sign-ins fail for 14 people": I cannot tell if that means 14 people tried and failed, or 14 people normally use it.
- The yellow dot shows only on the test row. The expired row has red text but no dot, so I am not sure what the dot means on its own.
- The menu covers the right side of the "Helpdesk assistant" row, so I cannot see if it has the same buttons.
- "Marketplace: Skills as Claude plugins, registered" and "What agents are told" are unclear to me. I guess the second is a description or instruction text given to agents.
- I would skip the five rows above App registrations. They all look healthy and nothing asks for attention there.

##### What the builder changed after these reads (no fresh reader has seen it yet)

- Marketplace row: "People can add skills as Claude plugins"; on a fresh deployment "Optional, not registered with Claude".
- App registrations row with an expired secret: "1 secret expired, 14 people affected".
- The registration's own line: "Secret expired 5d ago, none of its 14 people can sign in".
- The menu holds its three actions only. Who uses a registration is said in the two confirms instead.

