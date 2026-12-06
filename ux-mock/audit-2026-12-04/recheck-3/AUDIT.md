# UX audit, third recheck: Hexis, Deployment page, proposed "App registrations" section (mock)

**tl;dr:** The section works on its new page, and most earlier repairs hold, but it is not ready for approval. Three rows fail. Row 5 fails on two short wordings readers still trip on (the agent switch, the sign-in count). Row 7 fails because the secret dialog now opens with focus on the new portal link instead of the secret's copy button, a side effect of an earlier fix. The builder can repair both in the mock in minutes. Row 4 fails only because of where the owner put the section: it starts 3.2 screens below where the Deployment page opens, and nothing above it says a secret expired. That one is the owner's to settle.

**Verdict:** Not done, 5 of 8. Rows 1, 2, 3, 6 and 8 pass. Row 4 (one focus) fails only on the owner's place decision. Row 5 (little to read) and row 7 (the edges hold) fail on things the builder can repair. The second recheck scored 7 of 8 on the old page.

**The one thing:** An admin sees which outside agents sign in with a client ID and secret, sees when a secret runs out, and repairs or replaces it without database access.

**The aim:** "A proper interface ... where an admin can set these registrations up, see when a secret expires, extend it or issue a new one", now as a section on the Deployment page next to "What agents are told", for admins only (the owner's decision of 6 December 2026). **Met?** Yes inside the section. All four jobs are drawn with their confirm, waiting, failure and result states. The setup values match Microsoft's own form. What the place costs is in section 12.

**Keep:**
- The list first, the add form last. The expired registration and its "Extend 1 year" lead the section.
- "Extending keeps the same secret." Readers U and V used it to say nothing changes in Copilot.
- "Extended to Dec 6, 2027, nothing to change in the agent" on the repaired registration.
- The two confirms. Each names the registration and says what stops working.
- The five setup values in the order and with the labels of Microsoft's form, with the portal named and linked. Readers X and Y both knew where the values go.
- The secret dialog: one line of hint, the secret alone, the rest in one closed row.
- The section is built like the form's own cards above it: same card, 15px title, same blurb width.
- External agent access is back to its base: no difference in its file (checked with git).

**Cut list:** Nothing.

**Move list:** Nothing inside the section. Where the section sits is the owner's (section 12).

**Fix list:**
1. F29: make the secret's copy button the first thing focus reaches in the secret dialog again.
2. F27: say what the "Microsoft Copilot / Another agent" switch changes, by changing the control, not by adding a sentence. Four of five readers asked.
3. F28: say what the count counts in the confirm's own words ("people who sign in with it").
4. F22, the rest: in "Show setup values", say which menu makes a new secret and when it can be reached.
5. F30: keep each "·" with the fact after it, so a wrap never ends a line on a separator. At 1440 this also stops the next "Extend 1 year" from moving 17px after a click (F19).

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | Readers U, V, X and Y name the section's purpose (sign-in credentials for agents like Copilot, with expiry and Extend) and the task map's first action: "Extend 1 year" on the expired one, then the expiring one; copy the secret; follow the portal link and copy each value. Reader W, shown a confirm it had not opened, would press Cancel and then extend the expired one. The page's first screen shows none of the section; that is counted once, under row 4. |
| 2 | Aim met | Pass | Set up, see expiry, extend and new secret are drawn on the Deployment page with confirm, waiting, failure and result, at three widths ([the section](screenshots/open-1440.png)). The five setup values follow Microsoft's form (checked against Microsoft's page). External agent access is unchanged from its base (git diff empty). |
| 3 | One reader, one job | Pass | The page renders the section only for admins (read in `DeploymentPage.tsx`: the slot sits after the admin check). Inside the section one job leads (keep registrations working); adding one waits last under its small label. |
| 4 | One focus | **Fail, held only by the owner's place decision** | Inside the section the budgets hold: 1 choice, 0 things to copy, 0 filled actions, 2 kinds of outlined action. But the lead action, the first "Extend 1 year", sits 2970px below where the page opens at 1440 (3.30 screens), 3003px at 700 (3.34), 3686px at 375 (4.10). The budget fails above 1.5. And in the view where the section shows, at 1440 and 700, the only filled action is the form's blue "Save and continue", which leads the blurred picture ([blurred](annotated/squint-open-1440.png), [the place](annotated/place-tall-open-1440.png)). Nothing on the first screen mentions the section at any width (read from the page). The builder cannot change this. The things to copy in "Show setup values" (5) and in the secret dialog with its row opened (6) are the owner's decided design and are not counted. |
| 5 | Little to read | **Fail, the builder can repair it** | Help text is inside the budget (22 words in the section, one hint line per dialog at 1440). But reader V lists two things inside the section that it does not understand and that the builder owns: how "Another agent" differs from "Microsoft Copilot" (F27) and "signed in to what" (F28). More than one per reader fails the row. Four of five readers ask about the switch. |
| 6 | Actions tell the truth | Pass, on drawn states | Register is off until its fields are filled (read from the page). Both costly menu actions have a named confirm that says what stops working. "Extending keeps the same secret" and "nothing to change in the agent" are true at the token endpoint (checked again in the sign-in library's code). "Lost? Use New secret in the ⋯ menu" is true. The Extend failure now ends in "Try again". A refused copy keeps its message and selects the secret. Clicks could not be driven (static mock). |
| 7 | The edges hold | **Fail, the builder can repair it** | Keyboard: in the secret dialog for a Copilot registration, focus now opens on the "Teams Developer Portal" link, not on "Copy client secret", at 1440, 700 and 375 (F29, measured). It was right in the second recheck; the link added for F17 took first place. Empty, load failure, long names, 700 and 375 otherwise hold: no sideways scroll and no cut text in any state at any width. At 700 and 375 the facts line leaves a "·" at the end of a line (F30, polish). |
| 8 | Craft and consistency | Pass, polish only | Same card, title size, blurb width and type as the form's cards on this page ([side by side](annotated/pair-sibling-cards-1440.png)). Both Extend buttons on x 801 and all more-buttons on x 919 at 1440. Dates from the product's formatter. Polish: F30 (the next Extend moves 17px at 1440 after a click), and the status sits at the right end of the title line where the form's "Optional" sits next to its title (on purpose, it is a state). |

This is a review rubric, not a usability score or a customer verdict.

| Budget (worst state named per line) | Here | Sibling card on this page: Audit log | "What agents are told" | Pass at |
| --- | --- | --- | --- | --- |
| Reading load, words of help (`open`; `values`) | 22 in the section (the hint's 20 and "New registration"; 83 counted, the rest list data and state lines); 27 counted in the secret dialog; 46 counted in "Show setup values", most of them the labels of the decided values | 60 counted (blurb 25, field help 29, label 3) | 58 counted | 40 |
| Sentences of help per group (`open`, `values`) | 2 in the section, one per line at 1440 and 700, three lines at 375; one hint line per dialog at 1440 and 700; the secret's own line in "Show setup values" holds 2 short sentences | 2 in the blurb, 3 under the field | 2 | 1 |
| Choices before the action (`open`) | 1, the agent switch | 0 | 0 | 1 |
| Things to copy in view (`reveal`; `values`, `reveal-values`) | 1 when the secret dialog opens. 5 and 6 in the two decided states, not counted | 0 | 0 | 1 (fails at 3) |
| Kinds of filled action (`reveal`; the view around `open`) | 0 in the section; 1 in the secret dialog. The page's "Save and continue" is in view above the section at 1440 and 700 (outside the task area, a place consequence) | 0 (the form's one button sits after the cards) | 0 | 1 |
| Outlined actions competing (`open`, `error`) | 2 kinds (Extend 1 year, Register; Retry and Register in `error`) | 0 | 0 | 2 |
| Text sizes (`register-failed`) | 4 in every list state, plus the 14px "⋯" icon glyph; 5 with the Register failure banner (13.5) | 3 | 2 | 4 |
| Screenfuls for the lead job (`open`) | The section itself is 0.49 of a screen at 1440, 0.51 at 700, at most 0.81 at 375 (`registered`). To reach it: 3.16 screens at 1440, 3.19 at 700, 3.86 at 375. The page is 3.70, 3.75 and 4.64 screens (3.17, 3.20 and 3.87 without the section) | part of the same page | same | 1 (fails above 1.5) |

Between pass and fail the auditor decides. Two sentences of help, one per line, hold: the form's own cards on this page carry two- and three-sentence blurbs at the same width. Five text sizes with the Register failure banner hold: the fifth is the product's own banner, and the "⋯" is an icon drawn as a character, as the earlier rechecks counted it. The secret's line in "Show setup values" stands in the place of a value and says where it went; it is not help about a control. The screenfuls fail, and only because of where the section sits.

**What fails, and who can repair it.**

- **Row 4** holds only the owner's place decision. Nothing the builder can do inside the slot changes how far down it sits or what the top of the page says. Evidence and options are in section 12.
- **Row 5** holds two builder's items, F27 and F28. Reader V's third item (how the section relates to "What agents are told") is the place. With F27 and F28 repaired, no reader lists more than one item, and the row would pass.
- **Row 7** holds one builder's item, F29, plus polish (F30).

**Cold reads.** Fresh models with no context read the current build before this recheck, one picture each at 1440 copied to a neutral path, and the bar's four questions. For a state without a dialog the picture is the section with "What agents are told" above it; for a dialog, the whole window. This reviewer had no tool to start another reader, so the page's first screen and the other states had no reader. The pictures on disk match this recheck's captures in copy and layout (looked at side by side). Reader W saw the remove confirm one build earlier, with the line "Its 2 users can no longer sign in"; W's answer does not turn on that line. Their answers, as they came:

**Reader U: the section, one secret expired, one expiring (`open`)**

1. This is a settings page for agents that connect to a company knowledge base. The top part sets the text every agent gets at the start of a session. The bottom part manages the sign-in credentials (client ID and secret) for agents like Microsoft Copilot.

2. I would click "Extend 1 year" on "Acme Copilot". The red text says its secret expired and sign-ins fail, so it is the most urgent thing on the page.

3. I expect the expiry date to move a year out, the red warnings to go away, and the 14 people to be able to sign in again. The page says extending keeps the same secret, so I expect not to have to change anything in Copilot.

4. I would skip the collapsed "Platform message" because it is fixed and I cannot change it. The "Your description" box looks greyed out, so I can't tell if I can edit it or how to save it. I don't know what the "..." menus hold, probably rotate, delete or show the client ID. I don't know what changes between "Microsoft Copilot" and "Another agent" when registering. "Repository" in the intro is unclear to someone who isn't technical. I would also extend "Acme Copilot (test)" soon, but it is less urgent.

**Reader V: after "Extend 1 year", the success state (`extended`)**

1. This is an admin settings page for a system that AI agents connect to. The top part sets the text every agent gets at the start of a session: a fixed platform message, then my own description. The bottom part manages sign-in credentials (a client ID and secret) for agents such as Microsoft Copilot. For each one it shows when the secret expires, how many people have signed in, and when it was last used.

2. I would click "Extend 1 year" on "Acme Copilot (test)". It is the only row with a yellow warning, its secret expires in 12 days, and the yellow note at the top of the box points to it too.

3. I expect that row to change to look like the first one: green text like "Extended to Dec 6, 2027, nothing to change in the agent". The yellow warning should go away, and I would not need to change anything in Copilot because the secret stays the same.

4. Things I don't understand or would skip:
- I would skip "Platform message (fixed, sent first)" because I can't change it anyway.
- I can't tell if the description box can be edited. It has a grey background like read-only text, and I see no Save button.
- "Whatever it may read in the repository" uses a technical word. I don't know what repository it means.
- I don't know what is behind the "..." menus. Maybe delete, rotate the secret, or show the client ID?
- I don't know how "Another agent" differs from "Microsoft Copilot" under New registration.
- I don't know where the client ID and secret appear after I click Register. The Register button also looks greyed out until I type a name.
- "People have signed in" is unclear. Signed in to what: the agent, or this system through the agent?
- I don't know how the top section (what agents are told) relates to the bottom one (app registrations). They read like two separate settings put on one page.

**Reader W: the confirm for "Remove registration..." (`confirm-remove`)**

1. It is a settings page for outside AI agents that connect to a shared knowledge store. You write a short description that every agent receives when it starts. You also manage "app registrations", which are the sign-ins agents like Microsoft Copilot use. Each one has a secret that expires. A pop-up is open asking me to confirm removing the "Acme Copilot (test)" registration.

2. First I would click Cancel. Removing it cuts off 2 people and cannot be undone, and I don't know why the pop-up was opened. Then I would click "Extend 1 year" on "Acme Copilot". Its secret expired 5 days ago and sign-ins are failing for 14 people, so that is the urgent problem.

3. Cancel closes the pop-up and nothing changes. After "Extend 1 year", I expect the red "Secret expired, sign-ins fail" line to change to a new expiry date about a year from now. I expect the 14 people to sign in again without changing anything on their side. If I had clicked Remove, the test entry would disappear and its 2 people would lose access for good.

4. These parts are unclear to me or I would skip them:
- The pop-up covers the explanation under "App registrations" ("For agents that sign in with...", "Extending keeps the same...") and a red word at the top right. I can't read the rules it gives.
- I don't know what the "secret" is. I can't tell if extending an expired one means I also have to change something in Copilot.
- I can't tell what "Save and continue" saves. Is it only the description, or do the changes below need it too?
- I would skip "Platform message (fixed, sent first)" because I can't change it.
- I don't know what "Another agent" means next to "Microsoft Copilot". I would skip it.
- I would guess the "..." menus hold Remove and other actions. I'm not sure why "Helpdesk assistant" has no Extend button. Probably its expiry is far away.
- I would leave the test registration alone for now, since it still has 12 days.

**Reader X: the secret dialog after Register (`reveal`)**

1. This is an admin settings page for connecting AI agents, such as Microsoft Copilot, to the product. I seem to have just registered an app called "Acme Copilot (EU)", and a popup is showing its client secret one time only. Behind the popup are the instructions agents receive and a list of existing app registrations with their secret expiry dates.

2. I would click the copy icon next to the secret and paste it somewhere safe, or straight into the Teams Developer Portal. I would also open "Also needed now..." because the text says I need the base URL, client ID, endpoints and scope now as well.

3. I expect that clicking "Done: I've saved it" closes the popup, the secret is hidden for good, and "Acme Copilot (EU)" shows in the list with a fresh expiry date. After that I would go to the Teams Developer Portal and enter these values to finish the OAuth setup.

4. These parts confused me or I would skip them:
   - "Also needed now" is collapsed. If I need it now, I don't see why it's hidden, and I could easily miss it.
   - "Lost? Use New secret in the ··· menu" makes sense only once I have closed the popup and found that menu.
   - The popup doesn't say what to do in the Teams Developer Portal. I would have to work that out myself.
   - I can't tell if the new "Acme Copilot (EU)" replaces the "Acme Copilot" row whose secret expired, or if I should fix that one instead.
   - I don't know if the "Save and continue" button at the top has anything to do with this popup.
   - I would skip "What agents are told", the "Platform message" and "Your description". They don't seem related to the job I'm doing.
   - I am not sure what the "Microsoft Copilot" and "Another agent" choice changes.

**Reader Y: "Show setup values" (`values`)**

1. This page sets up an AI agent so it can connect to this product. The pop-up shows the sign-in values for one agent, "Acme Copilot (test)", that I need to copy into Microsoft's Teams Developer Portal. Behind the pop-up is a settings page that lists the agents already registered.

2. I would click the "Teams Developer Portal" link and open its OAuth client registration form. Then I would use the copy buttons to copy each value into the matching field there, one at a time.

3. I expect Teams or Copilot to be able to sign people in and reach this product through the agent. Then I would click Done, and I expect the agent's row in the list to show it as working or recently used.

4. The client secret is the part I don't understand. It isn't shown, and the page says it was "shown only once". If I didn't save it, I don't know what to paste, and I can't see the "..." menu because the pop-up covers it. I'm not sure which Teams field "Base URL" goes into, or what "Token endpoint, also the Refresh endpoint" means in practice. I don't know what the scope "mcp" means, so I would just paste it. In the background, one "Acme Copilot" says "Secret expired" in red and another says its secret expires soon, and I can't tell which one this test one is or whether I should fix those first. I would skip the "Save and continue" button at the top and the "What agents are..." section, because they don't seem to relate to this step.

**How the answers compare with the task map.** Purpose and first action match in all five, so row 1 passes. For row 5, counting only what is inside the task area (the section, or the open dialog) and only what was not understood. Not counted: a closed menu the reader would skip (the menu doing its job); the page behind a dialog; context the admin has from their own click; what a button shows when it is pressed; the existing page outside the section. Kept apart: what follows from a decision the owner made (the labels of Microsoft's form, the closed row of values in the secret dialog) and what follows from the place.

| Reader | State | Not understood, the builder can repair | Not understood, the owner's decided design or place | Hints and items outside the area, not counted |
| --- | --- | --- | --- | --- |
| U | `open` | 1: what changes between the two options (F27) | 0 | "..." menus (skip). Outside: Platform message, the description box (it has no Edit button in the mock, see Limits), "repository" |
| V | `extended` | **2**: the switch (F27); "people have signed in", signed in to what (F28) | 1, place: how the section relates to "What agents are told" | Where the values appear after Register (shown on the click). Register greyed until a name is typed (a right reading). Outside: Platform message, description, "repository" |
| W | `confirm-remove` | 0 | 0 inside the dialog. Behind it, place: what "Save and continue" saves | The hint covered by the dialog; the switch behind it; "..." menus (right guess) |
| X | `reveal` | 0 | 1, decided: why the values that are "needed now" sit in a closed row (the owner's F16 decision keeps them there) | "Lost? Use New secret in the ··· menu" read right. What to do in the portal: X names the portal and says to enter the values there. Whether the new one replaces the expired one (own click). Behind: Save and continue (place), the switch |
| Y | `values` | 1: what to do about the secret, since "the ⋯ menu" it names is under the dialog (F22) | 2, decided: which field "Base URL" goes into; "Token endpoint, also the Refresh endpoint" (Microsoft's labels, the owner's F21 decision) | "Scope mcp" (would paste it). Behind: which registration is which; Save and continue (place) |

Reader V lists two builder's items, so row 5 fails on the builder's side. The item that comes back most is the switch: U, V, W and X, four of five. What got better since the second recheck: no reader asks where the values go (X and Y both name the portal), no reader asks for a server address, no reader of `open` or `extended` asks whether extending keeps the secret, and no reader confuses the section with "Connect another agent" or "API keys", which are no longer on the page. It is a proxy for a first-time reader, not a user test.

**The best version.** Repairs, not a redesign. The section's shape is right and built.

- **Every list state:** as drawn, with the switch's options saying what they change (F27), the count in the confirm's words (F28), and the facts line wrapping between facts, never after a "·" (F30).
- **The secret dialog:** as drawn, with focus on the secret's copy button again (F29).
- **Show setup values:** as the owner decided (five values, one copy button each), with the secret's line saying which menu makes a new one and when (F22).
- **The page around it:** the owner's choice (section 12). The section cannot fix from inside its slot that the page opens 3.2 screens above it.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `ef07b83c`, on version 0.44.0. The mock page `mock-app-reg.html?s=<state>` on the dev server that was already running. The page is the product's real Deployment page on a stubbed `fetch`; the section is mounted through the page's own `deploymentPanel` slot, after "What agents are told", in the form's column.
- **States, all 20:** `today`, `open`, `open-no-expiry`, `long`, `other`, `menu`, `extending`, `extend-failed`, `extended`, `confirm-secret`, `confirm-remove`, `values`, `registering`, `register-failed`, `reveal`, `reveal-values`, `reveal-other`, `registered`, `empty`, `error`. Also the page as it opens (`page-first-open`), the whole page tall (`tall-open`, `tall-today`), the form's own cards as siblings, the first audit's long-name sample, a browser that refuses the clipboard, and keyboard walks.
- **Widths:** 1440, 700 and 375, device scale 1, viewport height 900.
- **Task area for the budgets:** `[data-testid="app-registrations-row"]`; with a dialog open, the dialog. Page-level numbers come from `plan-page.json` with the whole page as the area.
- **Where each capture looks:** each state is scrolled to the bottom of the page's own scroll container, which brings the section into view with "What agents are told" above it, as the cold readers saw it. `page-first-open` is the page as it opens, not scrolled.
- **What is real and what is not:** the section is static. Each `?s=` value is one state and its buttons do nothing. Checked: after "Extend 1 year" the row was unchanged, after Register the list was unchanged, after Retry the failure stayed, and the menu stays open on Escape. The switch and the fields respond. The two confirms close on Escape. A refused copy was simulated by withholding the clipboard permission.
- **Who audited:** a fresh reviewer who did not build the screen and did not write the earlier audits. Read: the first audit, both rechecks, `STATUS.md`, the cold-read answers, the code of the section, the mock entry and the Deployment page, Microsoft's page on OAuth client registration, and the sign-in library's client check. Every capture in this folder was taken by this reviewer. One earlier capture is used as a "before": the second recheck's `closed-1440.png`, in the place comparison.
- **Files:** `plan.json` retakes every state. `plan-page.json` takes the page-level numbers and the tall pictures. `plan-acceptance.json` runs the first audit's long-name sample for F05. `plan-refused.json` takes the refused copy. `measures/` holds one file per state and width. `annotate-spec.json` redraws the marked pictures. Run them with the capture script from the skill and `NODE_PATH` pointing at a Playwright install.

## 3. Status per finding

Status words: fixed and verified; fixed but unverified; fixed but the fix broke something (the new finding named); partly fixed; open; deferred with the reason; decided by the owner; out of scope; no longer applies (the row it was about is gone with the move).

| ID | Priority | Status now | Acceptance check, as written | Result |
| --- | --- | --- | --- | --- |
| F01 | P1 | One to copy: fixed and verified. Focus: broken again by F17's fix (F29) | `area.toCopy` is 1 when the secret dialog opens; focus opens on "Copy client secret"; a reader asked what can be got again answers "all but the secret" | 1 to copy at 1440, 700 and 375. Focus fails in `reveal` and `reveal-values` at all three widths: it opens on "Teams Developer Portal". It passes in `reveal-other`, which has no link. Reader X was not asked what can be got again; the closed row's own label now says "shown again later" |
| F02 | P2 | Fixed and verified | First registration above the name field and within 16px of the hint; the list leads the blurred picture; in `error` the banner is first under the hint | List 17px under the hint (the card's 16px gap and the list's border), name field 274px lower. The blurred section leads with the red line. In `error` the banner is 17px under the hint |
| F03 | P2 | Fixed and verified. A different question about the same switch is F27 | No reader answers that the switch changes the list | Passed. U: "when registering"; V: "under New registration". None reads it as a filter |
| F04 | P2 | Fixed and verified | A reader of `extended` answers "no" to changing anything in Copilot; a reader of `open` no longer asks | Passed. U (`open`): "I expect not to have to change anything in Copilot". V (`extended`): "I would not need to change anything in Copilot because the secret stays the same". The fact was checked again in the library's code |
| F05 | P2 | Fixed and verified | The first audit's sample: no sideways scroll at 375; the name ends before the Extend button at 1440 and 700 | Passed. Name ends at x 789, button at 801 (1440); 463 and 475 (700); no overflow at 375 |
| F06 | P2 | Fixed and verified | `lowContrast` holds no "Secret expires…" and no "secret(s) expire(s) soon" | Passed in every list state at three widths |
| F07 | P3 | Fixed and verified | Register disabled in `open`, enabled once a name is typed | Passed. For "Another agent" it stays off until the redirect address is typed too |
| F08 | P3 | Fixed and verified | Three icons in one line; the last item names what it removes | Passed by looking at `menu` |
| F09 | P3 | Fixed and verified as written. The words changed again since, see F28 | In the next cold read of `open`, no reader asks what the count means | Passed: U does not ask. V, on `extended`, asks about the new words |
| F10 | P3 | No longer applies as written | The sibling row and the new row show dates in one style | The sibling row was on External agent access. The dates still come from the product's one formatter (read in code): "5d ago", "Sep 2, 2027" |
| F11 | P2 | Fixed and verified | Each state opens by URL at three widths; row 6 judged from pictures | All 19 section states open at three widths. The closed states are gone by the owner's decision |
| F12 | P3 | Out of scope: the product's shared more-button | `lowContrast` lists no "⋯" | Still 2.61 to 1 |
| F13 | P3 | Out of scope: the product's shared segmented control | `lowContrast` lists no segmented option | Still 4.45 to 1 |
| F14 | P2 | No longer applies: it was about the rows of External agent access | A cold read of that page in its own audit | No reader of this round mentions "API keys", "Your agent" or "Connect another agent" |
| F15 | P3 | Out of scope: the product's shared closed row | `smallTargets` empty in the dialog | Still 542 by 18 in `reveal`, `reveal-values` and `reveal-other` at 1440 and 700 |
| F16 | P1 when raised | Decided by the owner, and widened on 6 December 2026 by the F21 decision | `STATUS.md` records the answer | Recorded. Measured: 5 to copy in `values`, 6 in `reveal-values`. Not counted against row 4 |
| F17 | P1 by row 5 when raised | Fixed and verified. The fix broke one thing: F29 | The hint is one line at 1440; a reader of `reveal` does not ask where the secret goes and still answers "all but the secret" | One line at 1440 and 700 (19px), two at 375. X and Y both name the portal. The portal is a link to `https://dev.teams.microsoft.com`, new tab (read from the page) |
| F18 | P3 | Fixed and verified | In `extend-failed` the list starts where it does in `open`, 4 text sizes, the failure inside the first registration | List 106px below the section top in both. 4 text sizes plus the "⋯" glyph. The failure is on the first registration |
| F19 | P3 | 700: fixed and verified. 1440: open again, the other way round (F30) | In `extended` at 1440 the second Extend sits where it does in `open` | Fails at 1440: in `open` the first registration is 74px (its facts wrap), in `extending` and `extended` 57px, so the second Extend moves up 17px (195 to 178 below the section top). At 700: 202 in both ([pair](annotated/pair-f19-f30-open-extended-1440.png)) |
| F20 | P3 | Fixed and verified | In `long` at 375 both names show at least two lines, no sideways scroll | Passed. Two lines, then cut, whole name in the title |
| F21 | P2 when raised | Decided by the owner and built as decided | The setup values list every field of the form that Hexis supplies; a reader of `values` does not ask for a server address | Base URL, Client ID, (Client secret), Authorization endpoint, Token endpoint (also the Refresh endpoint), Scope: the order and labels of Microsoft's form (checked on Microsoft's page). Reader Y does not ask for a server address |
| F22 | P1 by row 5 when raised | Partly fixed. `reveal`: fixed and verified. `values`: open | A reader of `values` does not ask where the secret is; a reader of `reveal` says what to do if it is lost; both hints one line at 1440 | X: "Lost? Use New secret ... makes sense". Both hints 19px at 1440. Y knows the secret was shown once but still lists it: "I can't see the '...' menu because the pop-up covers it" ([picture](annotated/f22-values-1440.png)) |
| F23 | P2 | Fixed but unverified by a reader | The failure line ends in a next step; the list still starts where it does in `open`; a reader says to press Extend again | Words: "Could not extend the secret, sign-ins still fail. Try again". List position: passed. No reader saw `extend-failed` |
| F24 | P3 | Partly fixed. No word alone on a line now; the hint is two lines at every width | In `open` at 700 the hint is 19px tall | Fails as written: 36px at 1440 and 700, one whole sentence per line; three lines at 375. The form's own card blurbs on this page wrap the same way at the same width; judged to hold |
| F25 | P3 | Fixed and verified. The new words raised F28 | No ". ·" in any text; one of "users" and "people" | Passed: no ". ·", "people" everywhere, no "users" in any text |
| F26 | P3 | Out of scope: the product's shared dialog | The dialog's title sits at one y with the closed row shut and open | Now 177px: title at y 336 in `reveal`, 159 in `reveal-values` (1440) |
| F27 | P1 by row 5 | New. Open | See F27 | |
| F28 | P1 by row 5 | New, caused by F25's fix. Open | See F28 | |
| F29 | P2 | New, caused by F17's fix. Open | See F29 | |
| F30 | P3 | New, caused by the move to the form's narrower column and by F25's longer words. Open | See F30 | |

**F04 and F21, the facts behind the words.** The sign-in library the product uses (`@modelcontextprotocol/sdk` 1.30.0, `dist/esm/server/auth/middleware/clientAuth.js`) compares the stored secret with the one sent and refuses it only while `client_secret_expires_at` lies before the moment of the request. Moving the date forward makes the same secret valid again, so "Extending keeps the same secret" and "nothing to change in the agent" are true at the token endpoint. Microsoft's page on OAuth for API based message extensions lists the form's fields as Registration name, Base URL, (two "Restrict usage" choices), Client ID, Client secret, Authorization endpoint, Token endpoint, Refresh endpoint, Scope, and says the refresh endpoint may be the same as the token endpoint. Both read by this reviewer, not run against a live server or a live form.

## 4. The three most important conclusions

### 4.1 The section works where it is; the page does not lead anyone to it

Measured: the section starts 2841px below where the Deployment page opens at 1440 (3.16 screens), 2874px at 700, 3474px at 375 (3.86). Nothing on the first screen mentions it at any width. Before the move, the first screen of External agent access carried "App registrations · 1 secret expired" ([before and now](annotated/pair-place-first-screen-1440.png)). Once the admin is there, the section does its job: every reader found the expired registration and pressed the right button first. The rule this meets is the owner's own decision, so it is the owner's to weigh (section 12).

### 4.2 Two words in the section still stop readers, and both are the builder's

Four of five readers could not say what "Microsoft Copilot / Another agent" changes. The only difference is a redirect address field that appears after the click. And the count has now had four wordings in four rounds; the latest, "14 people have signed in", raised "signed in to what?". The confirm on the same section already has words that answer it: "the 2 people who sign in with it". The rule broken is the team's own: when two things sound alike, the control says how they differ, and every number says what it counts (F27, F28).

### 4.3 Two of the four new findings were caused by earlier fixes

The portal link that fixed F17 now takes the secret dialog's first focus, which F01 had put on the secret's copy button (F29). The longer count words from F25, in the form's narrower column, wrap the first registration's facts at 1440 and leave a "·" at line ends at 700 and 375 (F30). That in turn moves the next "Extend 1 year" by 17px after a click, which F19 had fixed. A focus check and a wrap check at three widths after each word change would catch both.

## 5. Task map, on the new page

The earlier task maps stand for the section's own states. These rows change with the move.

| Surface / state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Deployment as it opens (`page-first-open`) | Admin | Learn that a secret expired | "Knowledge, skills & tools" | Scroll 3.2 screens | None | The whole setup form | Nothing says a secret expired. The owner's place (section 12) |
| The view around the section (`open`, 1440 and 700) | Admin | Get sign-ins working again | The form's blue "Save and continue", then the red line | "Extend 1 year" | `extended` | What agents are told | The page's filled button leads the view. The owner's place |
| Section, open (`open`) | Admin | Get sign-ins working again | The expired registration, first under the hint | "Extend 1 year" | `extended` | The add form, last | The switch (F27). The facts wrap at 1440 (F30) |
| Done (`extended`) | Admin | Know it worked | The green line | "Extend 1 year" on the next | Drawn | The add form | The count's words (F28). The next button moved 17px up (F30) |
| Secret dialog (`reveal`) | Admin | Save the secret | The secret | Copy, then "Done: I've saved it" | `registered` | The closed row of values | Focus starts on the portal link (F29) |
| Show setup values (`values`) | Admin | Carry the five values to the portal | The five values, as decided | Copy each, then Done | None | The hint | The secret's line points to a covered menu (F22) |

## 6. New findings

Numbered after the last ID, F26. Scope is marked on each.

### F27. Readers cannot tell what the "Microsoft Copilot / Another agent" switch changes (P1 by the bar's rule for row 5, Observed in four cold reads)

*Scope: in the section. Every state with the add form, all widths.*

![The open section at 1440 with the switch marked](annotated/f27-switch-open-1440.png)

Reader U: "I don't know what changes between 'Microsoft Copilot' and 'Another agent' when registering." V: "I don't know how 'Another agent' differs from 'Microsoft Copilot' under New registration." W: "I don't know what 'Another agent' means next to 'Microsoft Copilot'. I would skip it." X: "I am not sure what the 'Microsoft Copilot' and 'Another agent' choice changes." No one reads it as a filter any more (F03 holds). The only difference is that "Another agent" adds a redirect address field after the click, and the secret dialog names the agent's own settings instead of the portal. An admin who registers a second kind of agent cannot tell from the screen which to pick. The second recheck noted one reader's question as a hint; with four readers it is a finding. It is P1 only because a failed row 5 makes its findings P1.

**Smallest change:** change the control, not the text around it. Either name the second option by what it asks for (for example "Another agent, with its redirect address"), or drop the switch and show the redirect address field with a placeholder that says Copilot does not need it, which also takes the one choice off the screen. No new sentence.

**Acceptance:** a fresh reader of `open`, asked "what changes between the two options?", answers that the other agent needs its redirect address, and no reader lists the switch under question 4.

### F28. "14 people have signed in": signed in to what? (P1 by the bar's rule for row 5, Observed in one cold read, caused by F25's fix)

*Scope: in the section. Every list state, all widths.*

![After Extend at 1440, the count marked](annotated/f28-count-extended-1440.png)

Reader V: "'People have signed in' is unclear. Signed in to what: the agent, or this system through the agent?" This count has had four wordings: "14 people signed in" (first audit: ever or now?), "Used by 14 people" (what does it count?), "14 users so far" (read right, but "users" clashed with "people" in a confirm, F25), and now "14 people have signed in". The remove confirm already says it plainly: "The 2 people who sign in with it lose access". One reader only, but it is the second builder's item on V's list, which is what fails row 5.

**Smallest change:** use the confirm's words in the list: "14 people sign in with it". One name and one phrase for one thing across the section and its dialogs.

**Acceptance:** no fresh reader of `open` or `extended` lists the count under question 4, and the list and the remove confirm use the same phrase.

### F29. The secret dialog now opens with focus on the portal link, not on the secret's copy button (P2, Measured, caused by F17's fix)

*Scope: in the section's secret dialog. States `reveal` and `reveal-values`, all three widths.*

![The secret dialog at 1440: focus on the link, the copy button one Tab later](annotated/f29-reveal-focus-1440.png)

The product's dialog puts focus on its first focusable control. F01's fix made that the secret's copy button. F17's fix added a link to "Teams Developer Portal" in the hint above it, so the link is now first. Measured: focus opens on "Teams Developer Portal" in `reveal` and `reveal-values` at 1440, 700 and 375, and on "Copy client secret" only in `reveal-other`, which has no link. A keyboard user who presses Enter opens Microsoft's portal in a new tab instead of copying the one value shown only once; a screen reader announces the link before the secret. Whether a ring shows for a mouse user depends on the browser; in this capture it does.

**Smallest change:** make the copy button first again without losing the link where it helps most. Either name the place as plain text in the secret dialog and keep the link in "Show setup values" and in the values row, or put the hint line under the secret. If the shared dialog takes a starting-focus option, that is a change to a shared part and needs its own check.

**Acceptance:** focus at open reads "Copy client secret" in `reveal` and `reveal-values` at 1440, 700 and 375 (the plan's `focusAtOpen`).

### F30. The facts line wraps at 1440 and leaves a "·" at the end of lines (P3, Measured, caused by the move to the form's narrower column and by F25's longer words)

*Scope: in the section. Every list state; at 1440 on the first registration, at 700 on two of three, at 375 on all.*

![At 375 every registration ends a line on a separator](annotated/f30-dots-375.png)

![At 1440 the first registration's facts take two lines](annotated/f30-open-1440.png)

The facts are joined by " · ", and the separator is kept with the fact before it. When the line wraps, the "·" ends the line: at 1440 "Secret expired 5d ago, sign-ins fail · 14 people have signed in ·" then "Last used 1w ago"; at 375 "14 people have signed in ·" on every registration; in `extend-failed` "Try again ·". The team's rule is that a line which can wrap separates its parts with space, not dots, because a wrap strands the dot. The same wrap makes the first registration 74px in `open` and 57px once its button changes, so after "Extend 1 year" the next "Extend 1 year" moves up 17px at 1440 (F19, fixed in the second recheck, now back the other way). Nothing is lost; it looks unfinished, and the button the admin clicks next moves.

**Smallest change:** keep each separator with the fact after it (or separate facts by space), and let F28's shorter words bring the first registration back to one line at 1440.

**Acceptance:** in `open`, `extended`, `extend-failed` and `registered` at 1440, 700 and 375, no line of a registration starts or ends with "·" (the line check used for this recheck), and at 1440 the second "Extend 1 year" sits at the same distance below the section's top in `open`, `extending` and `extended`.

## 7. The look: colour, spacing, type, separation

![The view around the section at 1440, blurred](annotated/squint-open-1440.png)

In the view where the section is, at 1440, the eye lands first on the blue "Save and continue" of the form above, then on the section's title and its red line. Inside the section that is the task map's focus: the expired registration first. The blue pill is the page's own and outside the task area; it leads because of where the section sits (row 4, section 12). At 375 the view holds only the section and the red line leads.

![After Extend, blurred](annotated/squint-extended-1440.png)

![The secret dialog, blurred](annotated/squint-reveal-1440.png)

![Show setup values, blurred](annotated/squint-values-1440.png)

![Deployment as it opens, blurred](annotated/squint-page-first-open-1440.png)

The secret dialog leads with its blue "Done" and the secret's block, as before. "Show setup values" is five equal bands, the owner's decided design. The page as it opens leads with the repository form; the section is not on it.

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale; with a dialog open most of the picture is the scrim):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `today` (scrolled to the bottom) | 48.9% | 49.2% | 0.3% | blue 0.34 (Save and continue) |
| `open` | 48.8% | 49.4% | 0.4% | blue 0.34, red 0.03, amber dot |
| `extended` | 48.5% | 49.5% | 0.4% | blue 0.37, amber dot |
| `extend-failed` | 48.7% | 49.4% | 0.4% | blue 0.34, red 0.03 |
| `reveal` | 7.8% | 2.5% | 0.7% | blue 0.65 |
| `values` | 15.3% | 9.7% | 0.3% | blue 0.29 (the scrimmed Save and continue) |
| `page-first-open` | 44.0% | 54.8% | 0.0% | none |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Green | "Extended to ..., nothing to change in the agent" | One meaning: it worked |
| Red | A secret expired, a load or an action failed, a destructive item | One meaning: a problem or a loss |
| Amber | A dot before "expires soon" | One meaning, not a text colour |
| Blue | The form's "Save and continue"; the secret dialog's "Done" | One meaning (the main action), but two owners in one view: the form's button sits above the section (place) |
| Grey `#73706a` | Hints, meta, the unselected option | 4.45 to 1 on the sunken ground (F13, shared control) |
| Faint grey `#a3a099` | The more-button; also the page's "WHAT AGENTS ARE TOLD" label | 2.61 to 1 (F12, shared; the label is the existing page) |

What to change in the section: nothing.

**Spacing by relationship** (read from the boxes at 1440):

| Relationship | Expected | In use in the section | On the form's cards |
| --- | --- | --- | --- |
| Inside one item (name and its facts line; label and field) | 4 to 8 | 0 to 2, the lines touch | About 4, label to field and field to its help |
| Between related controls (field and button; switch and field) | 8 to 12 | 8; 12 | No pair of controls in the Audit log card |
| Hint to list; list to the "New registration" label; label to switch | 8 to 16; 24 between jobs | 17; 16; 6 | Blurb to first field 24 |
| Padding of the card | 24 | 24 | 24 |
| Between cards | the page's own | 40 under "What agents are told" (the slot's margin) | 40 between each of the form's cards (measured) |

One rhythm of 16 inside the section where the form's cards use 24 between groups; the 40px between cards matches the page. The small "New registration" label does the separating, and no reader took the switch for part of the list. No change asked.

**Type:** 15 semibold (title, as the form's cards), 13 medium (names, Register), 12.5 (hint, switch, small buttons, dialog values and confirm text), 11.5 (facts lines, status, "New registration", dialog field labels), 14 (only the "⋯" glyph), 13.5 (only the Register failure banner). Four text sizes plus the glyph; five with that banner. The form's cards use 15, 12.5 and 11.5. The smallest text a reader must read is the 11.5 facts line, in the normal text colour at medium weight when it carries a state. No change asked.

**Separation.** The section is one card with an outlined list inside, dividers between registrations, a sunken switch and outlined controls: 5 bordered boxes, the same count as on the old page. The form's cards use a card, outlined fields and a sunken panel. One shadow in the section, on the switch's selected option.

**Proportion.** Scrolled to it at 1440, the section takes 22.8% of the screen, "What agents are told" 9.6%, and the form's last card and Save button the band above. On the page as a whole the section is the last 13% of its height.

## 8. Craft

- **Lines:** fine. Card content on x 338, list content on 351, both Extend buttons on x 801, all more-buttons on x 919 at 1440. The section's left and right edges match "What agents are told" and the form's cards (313 to 985).
- **Matching sizes:** fine. Field 36 and Register 36; Extend 28 and more-button 28. The first registration is 74px in `open` where the others are 57 (F30).
- **Icons in one place:** fine. Three menu icons in one column.
- **Menus:** fine. Every item has an icon; the destructive one names what it removes; the menu opens under its button and stays in the window at three widths.
- **Nothing left behind:** not reached for the menu and "Show setup values" (they do not close in the mock). The confirms close on Escape; focus then goes to the page body, since in the mock nothing opened them.
- **Same kind, same style:** fine against the form's cards. "What agents are told", directly above, is an uppercase label section without a card; the section follows the cards, not its neighbour. Both are the page's own patterns.
- **Built like its siblings:** fine. The status sits at the right end of the title line, where Single sign-on puts "Optional" right after its title; it is a state, so on purpose.
- **Hover and focus:** fine in the section. Every Tab stop drew one ring. In the secret dialog the first ring is on the link (F29).
- **Words at the edges:** F30. The long-name sample at 700 leaves "line" alone on a name's second line; that is the sample's data, noted only.
- **Reachable without scrolling:** inside the section, yes at every width. From where the page opens, no (row 4, the owner's place).

**Measured, no finding:**

- No sideways scroll and no cut text in any state at any width; the long-name sample's two-line clamp at 375 keeps the whole name in the title.
- No em dash or en dash in any text of the section or its dialogs (scanned), and none in the mock's strings.
- No control without an accessible name. No control under 24px in the section; in the dialog the closed row is 18px tall (F15).
- Tab order in `open` follows the picture: per registration the fix and the menu, then the switch (one stop), then the name; Register is skipped while off; after the section, Tab goes back to the top of the page.
- The secret dialog keeps Tab inside and stays open on Escape, as the one-time dialog does by design. The confirms keep Tab inside and close on Escape.
- A refused copy says "Your browser did not allow copying. The text is selected: press ⌘C or Ctrl+C." with the secret selected, and the message is still there 2.5 seconds later ([picture](screenshots/x-reveal-copy-refused-1440.png)).
- The name field takes at most 200 characters.
- The "Teams Developer Portal" link opens `https://dev.teams.microsoft.com` in a new tab.
- The confirm for "New secret…" says sign-ins fail "until the new one is in Microsoft Copilot" while the dialogs name the Teams Developer Portal. Two names for two things (the agent, and where its values go); no reader stumbled on it.
- External agent access has no difference from its base in this commit (git diff of its file is empty), and no product file outside the mock changed.

## 9. What our principles lack

The earlier tables stand. Lines to add:

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| A dialog says where focus opens, and that is checked again after any word change that adds a link or a control above it | The product's UX principles page, dialogs | F29 |
| After moving a component to a narrower column, run the wrap check at three widths; a line of facts keeps each separator with the fact after it | The design skill's own loop (the rule on dots is already in the team's heuristics) | F30 |
| A choice between two kinds says in the control what each one asks for | The team's heuristics, under "the control fits the choice" | F27 |
| A count reuses the words the confirm uses for the same people | The product's UX principles page, words | F28 |
| A section whose state can need the reader (an expired secret) says so where the reader starts, not only where the section sits | The product's UX principles page, placement; a question for the owner first | Place (section 12) |

Each is a proposal for its own change, after asking the owner.

## 10. What to try with real people

The earlier tasks stand. Three to add:

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "People say Copilot stopped signing them in this morning. Fix it." (starting from the app's home) | Do they go to Deployment at all? How far do they scroll before they find the section? |
| "Register a helpdesk agent that is not Copilot." | Which option do they pick, and do they know before clicking that it will ask for a redirect address? |
| "You are on the secret dialog with the keyboard only. Save the secret." | Where does focus start, and what do they press first? |

The audit cannot answer these. It names them.

## 11. Ranked work

**Pass 1, structure:** none in the section. The place is the owner's (section 12).

**Pass 2, truth and the keyboard:** F29 (focus on the secret's copy button), F22's open part (which menu, and when).

**Pass 3, words that fail row 5:** F27 (the switch), F28 (the count).

**Pass 4, craft:** F30 (separators at line ends; the next Extend moving at 1440).

**Outside the mock, report only:** F12, F13, F15, F26.

After the repairs: retake `plan.json`, check `focusAtOpen` in `reveal` and `reveal-values`, run the line check at three widths, then a quick check with three fresh readers (`open`, `extended`, `values`). A full recheck after that will still fail row 4 until the owner answers on the place.

## 12. Decisions for the owner

**Decided, and not counted against any row:** the place (the Deployment page, next to "What agents are told", admins only); the five setup values with one copy button each, in the order and with the labels of Microsoft's form (F16, F21); the name "App registrations"; expiry with "Extend 1 year"; sections on this page always open.

**What the place costs, measured. This is what fails row 4, and only the owner can change it.**

![Before the move and now: the first screen of each page at 1440](annotated/pair-place-first-screen-1440.png)

![The whole Deployment page at 1440, with one-screen marks and the section](annotated/place-tall-open-1440.png)

![The view around the section at 1440](annotated/place-open-view-1440.png)

- **How far down it sits.** Section top at 2841px (1440), 2874px (700), 3474px (375): 3.16, 3.19 and 3.86 screens below where the page opens. The first "Extend 1 year" at 3.30, 3.34 and 4.10 screens. The page grows from 3.17 to 3.70 screens at 1440 (3.87 to 4.64 at 375).
- **Nothing at the top says a secret expired.** The first screen at every width holds the repository form and no word of the section. Before the move, the first screen of External agent access carried "App registrations · 1 secret expired" in red, and a cold reader went there first. External agent access is now back to its base, with no pointer to the section.
- **What sits around it.** The form's blue "Save and continue" is the only filled action in the view where the section shows at 1440 and 700, 271px above the section's top at 1440, and leads the blurred picture. Readers W and X asked whether it applies to the section; reader Y skipped it as unrelated. Reader V: "I don't know how the top section (what agents are told) relates to the bottom one (app registrations). They read like two separate settings put on one page."
- **What the move bought.** No reader of this round confuses the section with "Connect another agent", "API keys" or "Your agent", which three readers of the second recheck did. A member never sees it.

Options, for the owner to choose:

1. Accept it as it is. An admin then learns of an expired secret from the people whose sign-ins fail, must know to open Deployment, and scrolls 3.2 screens. Row 4 stays failed by the bar, on the owner's decision.
2. Keep the section where it is and let its worst state reach where the admin starts: one line at the top of the Deployment page, or a mark on the Deployment item of the admin menu, only while a secret has expired or expires soon, leading to the section. This adds one element the owner would have to want.
3. Put the section higher on the page. The slot is defined as last on the page, so this changes the page, not the mock.

Recommendation: option 2, if the owner wants the expiry to be seen; option 1 if registrations are rare and admins are told another way.

**Evidence on the other decided designs, for the record (not counted):**

- **Microsoft's labels (F21).** Reader Y: "I'm not sure which Teams field 'Base URL' goes into, or what 'Token endpoint, also the Refresh endpoint' means in practice." Both are the form's own field names, which a reader with the form open would see. No reader asks for a server address any more.
- **The closed row of values in the secret dialog (F16).** Reader X: "'Also needed now' is collapsed. If I need it now, I don't see why it's hidden, and I could easily miss it." X would open it.
- **The name "App registrations".** No reader of this round said they did not understand it. W: "'app registrations', which are the sign-ins agents like Microsoft Copilot use".
- **Expiry.** U, V and W each understood "Extend 1 year" and what it does to the secret.

**Still open and the owner's, not a finding:** which existing clients the list shows. No reader of this round raised it.

## 13. Limits

- This is an expert inspection of a mock. It is not a user test.
- The mock is static. Not reached, and so not passed: that the clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…", "Remove registration…" and Retry; the page after a removal; whether the green line stays for the session; Undo; where focus goes when the menu or a dialog closes after a real click; Escape and arrow keys in the menu; Escape in "Show setup values"; a highlight left behind after the menu closes.
- Rows 6 and 8 are passed on what the drawn states say and measure, a judgment from pictures.
- The cold reads were run before this recheck by fresh models, not by this reviewer. This reviewer had no tool to start another reader, so the page's first screen, `reveal-values`, `extend-failed` and the other states had no reader in this build. F23's reader check was not run.
- In the mock "What agents are told" shows no Edit button: the page offers it only with a workspace context, which the mock does not provide (read in `AgentInstructionsCard.tsx`). Readers U and V took the description for read-only. It is outside the task area and not a finding.
- Whether a focus ring shows on the portal link for a mouse user after a real Register click depends on the browser's focus rules; the focus itself was measured.
- The facts behind "Extending keeps the same secret" and the setup values were read in the library's code and on Microsoft's page, not run against a server or a live Teams form.
- The mock page has no app top bar and no sidebar, so how an admin reaches Deployment was not judged.
- Contrast figures are computed from the page's styles.
- Chromium only. No Firefox, no Safari, no real phone, no screen reader, no zoom, no dark theme.
- The capture script is the skill's, with the earlier reviewers' small local changes: the browser is launched with no options, and the wait for a box that is not on the page is a plan setting (`rectTimeout`, 150 ms). Nothing else changed.
- Captures identical to another state (the page-level runs, the click checks on a static mock, the keyboard walks) were removed; their measures are kept. The pictures were recompressed without loss to keep the folder near 10 MB.
- The reviewer changed no code, did not build the screen, and saw none of the builder's notes or pictures.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.
