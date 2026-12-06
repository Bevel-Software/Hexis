# Status of audit-2026-12-04

After the recheck of 4 December 2026 by a fresh reviewer. The recheck is in `recheck/` (`AUDIT.md`, `index.html`). The first audit (`AUDIT.md` in this folder) is kept as it was.

**Verdict of the recheck:** Not done, 6 of 8 (first audit: 3 of 8). Row 4 fails on F16. Row 5 fails on F04, F09 and F17, and on two of the owner's open questions.

Status words: fixed and verified, fixed but unverified, fixed but the fix broke something, deferred with the reason, out of scope. "Open" is used where a change was made, its check was run and the check failed.

| ID | Priority | Status | Acceptance check and its result |
| --- | --- | --- | --- |
| F01 | P1 | Fixed and verified | `area.toCopy` is 1 when the secret dialog opens, at 1440, 700 and 375. Focus opens on "Copy client secret". Two readers answered "all but the secret". Before and after: `recheck/annotated/pair-f01-reveal-1440.png`. With the closed row opened the count is 5: see F16 |
| F02 | P2 | Fixed and verified | The list starts at y 400, 12px under the hint, above the name field at y 657. The blurred picture leads with the list. In `error` the banner is first under the hint. `recheck/annotated/pair-f02-open-1440.png` |
| F03 | P2 | Fixed and verified | In the final cold read the reader said the switch chooses "what kind of agent the new registration is for". No reader of the final build said it filters the list |
| F04 | P2 | Partly fixed. After the click: fixed and verified. Before the click: open | Check 1 passed: two readers of `extended` answered "no" to "do you have to change anything in Copilot now?". Check 2 failed: the readers of `open` still list the question. The new line's claim was confirmed in the server library's code. `recheck/annotated/pair-f04-extended-1440.png` |
| F05 | P2 | Fixed and verified. The fix has a side effect, F20 | The first audit's sample at three widths: no sideways scroll at 375. The name ends at x 892 and the button starts at 904 at 1440. At 700: 488 and 500. `recheck/annotated/pair-f05-long-1440.png`, `pair-f05-long-375.png` |
| F06 | P2 | Fixed and verified | `lowContrast` holds no "Secret expires…" and no "1 secret expires soon" in `open` and `extended` at three widths |
| F07 | P3 | Fixed and verified | Register is disabled in `open` and enabled once a name is typed. For "Another agent" it stays off until the redirect address is typed too |
| F08 | P3 | Fixed and verified | By looking at `menu`: three icons in one line, "Remove registration…". `recheck/annotated/pair-f08-menu-1440.png` |
| F09 | P3 | Open. The words changed, the check failed | "In the next cold read of `open`, no reader asks what the count means." Failed: both readers of the final build ask what "Used by 14 people" counts |
| F10 | P3 | Fixed and verified | The sibling row shows "Oct 25, 2026" and the new row "Sep 2, 2027", from the page's one formatter. `recheck/annotated/pair-keys-open-1440.png` |
| F11 | P2 | Fixed and verified for six of seven lines. One line open | Confirm for "New secret…", confirm for "Remove registration…", "Show setup values", waiting and failed for Register and for Extend, where a new registration lands, and the closed row when loading failed all open by URL at three widths and were judged. Not drawn: the secret dialog for a registration that is not Copilot |
| F12 | P3 | Out of scope: the product's shared more-button | Still measured: "⋯" at 2.61 to 1 |
| F13 | P3 | Out of scope: the product's shared segmented control | Still measured: the unselected option at 4.45 to 1 |
| F14 | P2 | Out of scope: the existing page | Not run. All four readers of the final build said it again |
| F15 | P3 | Out of scope: the product's shared closed row | Still measured: 542 by 18. It now also shows in the new secret dialog, since F01's fix reuses that row |
| F16 | P1 by the bar's rule | New. Deferred: needs the owner's decision | `area.toCopy` is 4 in `values` and 5 in `reveal-values`. The budget fails at 3. Foreseen by F01, made visible by F11's fix. `recheck/annotated/f16-values-1440.png` |
| F17 | P3 | New, caused by the wording fixes for F01 and F11. Open | The dialog's hint is 23 words on two lines (38px) at 1440 and names "Copilot" where the first build named "Copilot's OAuth settings". A reader could not tell where in Copilot the secret goes |
| F18 | P3 | New. Open | In `extend-failed` the failure is a banner above the list (list at y 454, in `open` at y 400), and the row has 5 text sizes |
| F19 | P3 | New, caused by F04's fix. Open | In `extended` at 1440 the repaired row is 74px tall (57 before) and the next "Extend 1 year" moves from y 472 to y 489 |
| F20 | P3 | New, caused by F05's fix. Open | In `long` at 375 both long names are cut after about 30 characters. Names with spaces wrapped before |

**Decisions made:**

- 6 December 2026, the owner, on F16: keep four. The setup values stay four values with a copy button each, in "Show setup values" and in the secret dialog's closed row, because the agent's form takes each value in its own field. This is a decided design: a later audit does not count it against row 4.

**Decisions waiting for the owner:** the four that were open before the first audit (expiry, place, the name "App registrations", which existing clients the list shows), and a fifth: accept four setup values to copy at once, or ask for one block with one copy button (F16). The evidence for each is in `recheck/AUDIT.md`, section 12.

**Next:** the builder can still repair F04 (before the click), F09, F17, F18, F19, F20 and the last state of F11 in the mock, then retake `recheck/plan.json` and run a quick check with three new cold reads (`open`, `extended`, `reveal`). A full recheck is worth running only after the owner has answered F16.

## After the recheck: the builder's repairs (quick check, not a verdict)

The verdict above stands until a fresh reviewer rechecks. What the builder changed afterwards, and what three fresh readers said, is in `quick-check.md`.

| ID | Status after the repairs | What the quick check showed |
| --- | --- | --- |
| F04 | Fixed but unverified by a reviewer | The reader of `open` answered that nothing changes in Copilot, from "Extending keeps the same secret." |
| F09 | Fixed but unverified by a reviewer | "14 users so far" was read as a running total of people who signed in through the registration. The reader could not tell if they are unique people |
| F11 | Fixed but unverified by a reviewer | The last state, `reveal-other`, is drawn. No reader saw it |
| F17 | Fixed but unverified by a reviewer | The hint is one line at 1440 and 700. The reader said where the secret goes and which values can be shown again. Still not said: where in Copilot that screen is |
| F18 | Fixed but unverified by a reviewer | The failure is on the registration's own line and the list does not move. The reader named what happened and to which item. Not said: why it failed |
| F19 | Partly fixed, unverified | One line at 1440. At 700 and 375 the sentence takes a line of its own |
| F20 | Fixed but unverified by a reviewer | Both long names show two lines at 375, the unbroken one too, with no sideways scroll |
| F16 | Decided by the owner on 6 December 2026: keep four | Not changed, on purpose |

**More decisions, 6 December 2026, the owner, after the recheck in `recheck-2/`:**

- F21: add the Base URL. The setup values are now five, in the order and with the labels of Microsoft's own form (Teams Developer Portal, OAuth client registration): Base URL, Client ID, Authorization endpoint, Token endpoint (also the Refresh endpoint), Scope. Same rule as F16: one copy button per field the form asks for.
- Place: the section moves to the Deployment page, next to "What agents are told". External agent access is back to how it is in 0.44.0.
- Name: keep "App registrations".
- Expiry: keep a year, with "Extend 1 year".

The move makes the mock a new layout, so `recheck-2/` judged a page the section is no longer on. Its findings on words still apply (F17, F22 to F25); its findings on placement do not.

**After the recheck in `recheck-3/` (5 of 8):**

- The owner, 6 December 2026, on row 4 (the section sits about 3.3 screens down the Deployment page and nothing on the first screen said a secret expired): one line at the top of the Deployment page, only while a secret has expired or expires soon, with one action that goes to the section. Nothing shows when all is well. Drawn in `first` and `first-soon`.
- The builder repaired F27 (the agent switch is gone: the redirect URL is one optional field, "Redirect URL, empty for Copilot"), F28 (the count reads "14 people sign in with it", the words of the remove confirm), F29 (the place is plain text in the secret dialog, so focus opens on "Copy client secret"; measured at three widths), F30 (each registration is two lines below its name: the secret's state, then a plain sentence of facts with no "·"), and words that later fresh readers stumbled on (the top line names the registration; the dialogs say "⋯ on its row"; the closed row says the values are for the portal). Unverified by a reviewer.

**After the recheck in `recheck-4/` (7 of 8, row 7 only):**

- F31 fixed: "Go to it" moves focus to the section's title (no scroll animation under reduced motion). The reviewer's own check (`recheck-4/check-behaviour.mjs`, with the name field found by its new visible label) gives Tab, Enter, Tab on "Extend 1 year" at 1440, 700 and 375, with the page staying where the jump left it. Measured by the builder; unverified by a reviewer.
- F32: visible labels above both fields ("Name"; "Redirect URL, not for Copilot", with the placeholder "From the agent's settings").
- F33, F34: no "portal" in the dialog for another agent; verbs back in the dialogs ("Lost it? Use New secret in the ⋯ menu on its row."); the closed row names its values ("Paste these too: Base URL, Client ID, endpoints, Scope. Shown again later").
- F35: "12 days" never splits.

**After the recheck in `recheck-5/` (7 of 8, row 5 only):**

- F36: the secret dialog names the page again ("For Teams Developer Portal, OAuth client registration."), one sentence per line; "OAuth client registration" never splits. The reviewer's `check-words.mjs` gives 2 lines at 1440 and 700, no word alone on a line.
- F37: the closed row ends "Also under ⋯ on its row" (one line at 1440 and 700). A fresh reader, asked the reviewer's question, answered "now" and named the ⋯ menu on the row.
- F38: "Show setup values" says "in the ⋯ menu on its row"; the last line holds three words.
- F39: "New registration" is a group label (medium, ink), the field labels stay small and muted.
- F40: the amber line ends "then sign-ins fail".
- F32: the redirect label reads "Redirect URL, leave empty for Copilot".
- From later fresh reads: the list behind the Register dialog shows the new registration at the top; the dialog after New secret says "Sign-ins fail until it is there."

All unverified by a reviewer.

**The recheck in `recheck-6/`: Ready to show, 8 of 8** (build `3c59ae4b`). Four findings left open, none failing a row, none needing the owner.

**After it, the builder closed those four:**

- F41: after New secret the closed row reads "Not changed: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row", and the row behind shows its new expiry. Two fresh readers asked the reviewer's question both answered "only the secret".
- F42: "is there." stays together at 375 (the reviewer's `check-lines.mjs`: no word alone on a line anywhere).
- F43: the secret dialog gives the portal's address as plain text, "Teams Developer Portal (dev.teams.microsoft.com), OAuth client registration"; one line at 1440 and 700; focus still opens on "Copy client secret" at three widths.
- F32: the redirect label reads "Redirect URL, not needed for Copilot", the placeholder "From the agent's settings".

**The confirming recheck in `recheck-7/`: Ready to show, 8 of 8** on build `11f89063`, the build in `UX-Mock.md`. F32, F41, F42 and F43 fixed and verified; no new findings; nothing needs the owner.

**The owner's review, 6 December 2026.** The pictures are better, but the Deployment page is very long, and the App registrations section has more small lines than other pages. Measured: 3.8 screens at 1440 by 900, 5.3 on a phone; half of it is the first two sections. The measurements are in `../UX-Mock.md`, under "Why shorter".

**The owner's decision, 6 December 2026: the shorter page.** Every section of the Deployment page starts as a closed row, a title and one status, so the page fits one screen. App registrations is one of those rows, in its leaner form (one line under each name, "Register app" opens a dialog). This replaces two earlier decisions for this design:

- The line at the top of the page is dropped: the closed row shows an expired or expiring secret on the first screen.
- The add form is no longer always open under the list.

Everything above this line is about the long page. The findings F01 to F43 and the "Ready to show" verdicts in `recheck-6/` and `recheck-7/` belong to that design, not to the shorter page.

**The shorter page** is the mock's default now (`?v=short`), with pictures in `../shots-round-5/`. Built by the builder and checked by the builder only: no cut text, no sideways scroll and no console error in 35 states at 1440, 700 and 375; rows reached by Tab in page order, opened and closed by Enter and Space with focus staying on the row. Not yet judged by a reviewer.

**The full audit of the shorter page, in `short-page/`: Not done, 5 of 8** (build `bbe44716`). Rows 4, 5 and 6 fail. Nothing needs the owner. The App registrations section and its dialogs passed their checks and their reads; the earlier findings' checks on the carried-over dialogs hold (listed in that report).

**After it, the builder's repairs.** All unverified by a reviewer.

- F44 (rows pile up): one row open at a time. Opening a row closes the other, and the clicked row stays in view. Driven at 1440 and 375: clicking the six heads in order leaves one open each time.
- F45, F46, F47, F48 (the row statuses): every status starts with its state. Marketplace "On: your people can add skills as Claude plugins"; What agents are told "Includes your description of the knowledge base"; Audit log "Records kept 365 days". The closed App registrations row names the app: "Secret expired: Acme Copilot fails for 14 people", "Acme Copilot (test): secret expires in 12 days", "Acme Copilot and 2 more". On a fresh deployment all four rows that can wait start with "Optional". Twelve fresh readers saw two steps of this wording; the last step has not been read.
- F49 (Save): Save is filled only while its row has an edit, and stays in the window while its row runs past it. Three states are drawn by address: `save=saving`, `save=saved` (a "Saved" note, and the row's status shows the new value), `save=failed` ("Could not save. Your change is still here."). A fresh reader of the saved state said it worked and named the three signs.
- F50: an edit that is not saved reads "Records kept 365 days, unsaved changes".
- F51: a link ending `#marketplace` or `#app-registrations` opens that row.
- F52: the field reads "Redirect URL, only if the agent's setup shows one", with the placeholder "Microsoft Copilot needs none".
- F53: the menu item is "Show client ID and URLs", and the dialog's title follows.
- F54: the failed line ends at what happened; the button is the next step.
- F55: "Could not load" is red on the closed row.
- F56: on a phone every status sits under its title; the six rows are one height in every closed state (a very long app name still takes more lines).
- F57: "Try again." stays together.
- F58: open, the row's head only counts ("1 secret expired"); the list below names the people once.
- F59 (a closed row points right, readers expect a new page): left as it is. The arrow is the one the product's own closed rows use; changing it belongs to that shared part.
- F60: existing product, report only.
- From fresh reads after the audit: the row's menu holds actions only (who uses a registration is said in the two confirms); the broken registration's line reads "none of its 14 people can sign in".

**The recheck in `short-page-recheck/`: Not done, 7 of 8** (build `97b21e8e`). Only row 5 fails, narrowly, on the wording of row statuses. Rows 4 and 6 pass. Nothing needs the owner. Of F44 to F60: F44, F47, F50, F51, F53 to F58 fixed and verified; F45, F46, F48, F49, F52 fixed in part; F59 left on purpose (the reviewer agrees: leave it); F60 existing product.

**After it, the builder's repairs.** All unverified by a reviewer.

- F45: the Marketplace row says "On" (not set: "Optional, off").
- F61 (caused by F50's fix): an edit that is not saved reads "Unsaved changes, records still kept 365 days". Two fresh readers asked which value is in force both answered 365.
- F62: the Save bar stays in the window while it says "Saved". Driven: the note is inside the window in the Knowledge row at 1440 by 900, 700 by 900 and 375 by 812.
- F63: one more state is drawn, a save that needs a restart (`o=kb&u=kb&save=restart`): "Saved. It applies after this deployment restarts."
- F65: Save's bar is one box in every state, and a failure is said beside the button. Driven: the button's top is the same in the five Audit log states at each width.
- F66: "still fail" stays together.
- F67: on a fresh deployment the Audit log reads "Default, records kept forever". (The reviewer's "Optional, records kept forever" made a fresh reader ask whether the log was on.)
- F68: a field reached by keyboard is not left under the Save bar. Driven: 35 stops in the Knowledge row at three sizes, none under the bar.
- F69: "Microsoft, sign in once to verify".
- F70: the broken registration's line reads "the 14 people who sign in with it cannot", the confirms' words.
- F64 (which field holds the edit): left as it is.

**The recheck in `short-page-recheck-2/`: Not done, 7 of 8** (build `a6764969`). Only row 5 fails, narrowly, in a new place: the open Knowledge row with an edit, whose head said "Unsaved changes, still connected" beside the arrow (F76). F45 is fixed and verified, on the reviewer's judgment that what readers cannot place in "Marketplace: On" is the existing title. F62, F63, F65, F66, F68, F69, F70 fixed and verified. Nothing needs the owner.

**After it, the builder's repairs.** All unverified by a reviewer.

- F76, F72, F64: while a row is open its head is the title and the arrow, with no status beside it. What is not saved is said in the Save bar, with the field's name: Not saved: "Access token". Closed, a row with an edit still says so: "Unsaved changes, records kept 365 days for now". Three fresh readers of the open Knowledge row with an edit: none asks which values are in use; one says the arrow "probably collapses the section".
- F71: "Saved. Restart this deployment to apply it."
- F73 ("On" outside, "Registered" inside): tried "Registered" on the closed row, as the finding asked. Every fresh reader of it asked what is registered and where, so the row says "On" again. Left open: the two words still differ, and matching them means changing the section's own words, which is the existing product.
- F74: "the 14 people who use it cannot sign in".
- F75: "First setup needs these too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row".
- F52: the field is "Redirect URL (optional)", with one line under it: "From the agent's own setup page, if it shows one. Microsoft Copilot shows none." Two fresh readers still list it (when is it needed); both leave it empty for the right reason.
- Also: the Save bar casts a soft shadow while it sits over the row, so content under it does not read as cut.

**The recheck in `short-page-recheck-3/`: Ready to show, 8 of 8** (build `f9e6fe66`). No row fails. Row 5 passes narrowly, counted per reader as every recheck counted it: none of 85 fresh readers lists more than one of the proposal's items. F64, F71, F72, F74, F76 fixed and verified. Left on purpose, and the reviewer agrees: F59 and F73. Five small findings open, none failing a row, none needing the owner: F77 to F81. The reviewer: a quick check will do for them, not another full recheck.

**After it, the builder closed those five**, and checked them with twelve fresh readers: `short-page-quick-check.md`. Not judged by a reviewer.

- F77: a closed row with an edit says "Unsaved changes. Saved: records kept 365 days" (Knowledge: "Unsaved changes. Saved: connected"). This last wording was written after the quick check and no reader has seen it.
- F78: beside Save, the Audit log says "Not saved, still 365 days". Asked, a fresh reader answers 365.
- F79: the secret dialog's closed row starts "Needed too:", one line at 1440 and 700.
- F80: the Save bar has no shadow.
- F81: "Extending adds a year from today and keeps the same secret." None of three fresh readers asks from when.

**The owner approved the pictures on 6 December 2026.** The tickets are drafted in `../TICKETS.md` and posted nowhere.

**Next:** the owner reads the draft and answers what it leaves open.

