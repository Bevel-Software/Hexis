# UX audit: Hexis, External agent access, proposed "App registrations" row (mock)

**tl;dr:** The mock does the four jobs that were asked for, on the page as it is, and a member sees no change. It is not ready to show yet. The dialog that hands over a new secret shows five values to copy at one weight, nothing says what "Extend 1 year" did, and a long name breaks the row. All of this can be repaired inside the mock. No redesign is needed.

**Verdict:** Not done, 3 of 8. Rows 1 to 3 pass. Rows 4 (one focus), 5 (little to read), 6 (actions tell the truth), 7 (the edges hold) and 8 (craft and consistency) do not. Row 8 fails on polish only.

**The one thing:** An admin sees which outside agents sign in with a client ID and secret, sees when a secret runs out, and repairs or replaces it without database access.

**The aim:** "A proper interface, built on top of the External agent access page as it is in 0.44.0, where an admin can set these registrations up, see when a secret expires, extend it or issue a new one." **Met?** Mostly. All four jobs are drawn. Two of them do not yet say what they did (extend) or what matters (the secret among five values).

**Keep:**
- The closed row: a title and one status. "1 secret expired" in red was the first thing a cold reader acted on.
- The page above the new row is pixel for pixel the page of today, at all three widths.
- A member's page is identical to today's (same picture hash at 1440, 700 and 375).
- One fix button only where a secret has run out or runs out soon. Everything else in the menu.
- "Secret expired 29 Nov, sign-ins fail": the state in words, with its consequence.
- Rows close each other. Opening "API keys" shuts the new row.
- At 375 each fact stays whole and the fix drops under the text.
- The error state: a named failure with Retry where the list would be.

**Cut list:** Nothing to remove outright.

**Move list:**
- In the dialog: Client ID, Authorization URL, Token URL and Scope move behind one closed row. The secret stays alone on top.
- In the open row: the form that adds a registration (switch, name, Register) moves below the list.

**Fix list:**
1. F01: the secret alone in the dialog, the four other values in one closed row.
2. F04 and F11: say what "Extend 1 year" did, and draw the confirm, waiting and failed states that are missing.
3. F02 and F03: the list first, the add form under it. One move repairs both.
4. F05: guard the name against long text, as the API keys row does.
5. F06: carry "expires soon" in words and a dot, not in amber text.

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | Four cold readers named the same purpose. Each named the first action the task map expects: open the row with the red status, "Extend 1 year" on the expired one, then on the expiring one, copy the secret. |
| 2 | Aim met | Pass | Set up, see expiry, extend and issue a new secret are each drawn and reachable ([closed against today](annotated/pair-today-closed-1440.png)). Outside the new row the page did not move by one pixel (measured by image difference). |
| 3 | One reader, one job | Pass | The row is for admins only and closed by default. The member capture is hash-identical to today's at three widths. |
| 4 | One focus | Fail | The dialog shows 5 things to copy at once. The budget fails at 3 (F01, measured). With a secret expired, the form to add a registration sits above the one to repair (F02). |
| 5 | Little to read | Fail | Reading load is inside the budget (14 words of help in the open row, 28 in the dialog). But every cold reader of an opened state listed more than one thing in the task area they did not understand (F01, F03, F04, F09). |
| 6 | Actions tell the truth | Not demonstrated | Two readers could not tell if "Extend 1 year" keeps the same secret (F04). The confirm for "New secret…" and "Remove…", and the waiting and failed states, are not drawn (F11). Register looks ready with an empty name (F07). |
| 7 | The edges hold | Fail | Empty, error, 700, 375 and the Tab order hold. A long name without spaces runs over the action and off the page at 375 (F05). The "expires soon" text measures 2.81 to 1 (F06). |
| 8 | Craft and consistency | Fail, polish only | Same card, hint, field, list and dialog as the sibling row. Three small differences nobody decided: Register enabled (F07), menu items without icons (F08), dates in another order (F10). |

This is a review rubric, not a usability score or a customer verdict.

| Budget (worst state named per line) | Here | Reference: today's page | Sibling: API keys open, and its key dialog | Pass at |
| --- | --- | --- | --- | --- |
| Reading load, words (`open`; `reveal`) | 14 in the row (68 counted, 54 of them list data); 28 in the dialog | 13 | 17 in the row (28 counted, 11 data); 18 in the dialog | 40 |
| Sentences of help per group (`reveal`) | 1 in the row; 2 on one line in the dialog | 0 | 2 in the row; 2 in the dialog | 1 |
| Choices before the action (`open`) | 1 | 0 | 0 | 1 |
| Things to copy in view (`reveal`) | **5** | 0 | 1 | 1 (fails at 3) |
| Kinds of filled action (`reveal`) | 0 in the row; 1 in the dialog | 0 | 0; 1 | 1 |
| Outlined actions competing (`open`) | 2 in the row; 3 on the page | 1 | 2 in the row; 3 on the page | 2 |
| Text sizes (`open`) | 4 in the row; 5 on the page | 4 | 3 in the row; 4 on the page | 4 |
| Screenfuls (`other` at 375) | 1.02 | 1 | 1 | 1 |

Between pass and fail the auditor decides. Three outlined kinds on the page and five text sizes on the page hold: the sibling row gives the same count of actions, and the fifth size is the 14px "⋯" glyph of the product's own more-button. Two sentences on the dialog's one hint line hold: the sibling dialog does the same and the owner's rule is one hint line. Five things to copy does not hold.

**Cold reads.** Four fresh models, run before this audit started and not by the auditor. Each saw one screenshot at 1440, cropped to the page column and copied to a neutral path, and the four questions. Their answers, as they came:

**Reader A: the page as an admin opens it, new row closed (`closed`)**

1. What is this page for?
It is a settings page for letting outside AI agents (such as Claude) reach this product's knowledge base. It shows whether an agent is connected and holds the credentials behind that: API keys, optional skill plugins, and app registrations.

2. What would you do first?
I would read the green line, which says Claude is connected and reached the knowledge base 2 hours ago, so nothing seems to need setup. Then I would click the "App registrations" row, because "1 secret expired" in red is the only thing on the page that looks wrong.

3. What do you expect to happen after that?
I expect the row to open, either expanding in place or going to a detail page, and list the registered apps with the expired secret marked. I expect a button there to renew or replace that secret.

4. What on this page do you not understand, or would you skip?
- "App registrations" is unclear. I cannot tell what an app is here, how it differs from an API key or from "Your agent", or whether the expired secret breaks anything. The top of the page says everything is connected, so the red warning and the green check seem to disagree.
- "Install skills as native plugins" means little to me. I do not know what skills are, or what "native" refers to. It is marked Optional, so I would skip it.
- "API keys, 1 active": I cannot tell if that key is the one my connected agent uses, or something separate. I would leave it alone.
- "Your agent" with "Connect another agent": it is not clear whether a second agent replaces the first or is added beside it. There is also no visible way to disconnect or see which agent is connected, other than the word "Claude" in the status line.
- "External" in the title implies there is also an internal agent, but nothing on the page explains the difference.

**Reader B: the new row open, one secret expired, one expiring (`open`)**

1. What is this page for?
It is a settings page for letting outside AI agents (Claude, Microsoft Copilot, others) reach this knowledge base. It shows whether my own agent is connected, and it lists the app registrations (client ID and secret) that other agents sign in with, with each secret's expiry date, how many people signed in, and when it was last used.

2. What would you do first?
I would click "Extend 1 year" on the "Acme Copilot" row. It is the only thing in red: the secret expired on 29 Nov and the row says sign-ins fail, and 14 people use it. After that I would do the same for "Acme Copilot (test)", which expires in 12 days.

3. What do you expect to happen after that?
I expect the red text to turn into a grey "Secret expires <date about a year from now>", the "1 secret expired" warning in the section header to go away, and the 14 people to be able to sign in again. I am not sure whether it keeps the same secret (nothing to do on the Copilot side) or issues a new one I would have to copy into Copilot. The button says "Extend", so I would guess the same secret keeps working, but the page does not say.

4. What on this page do you not understand, or would you skip?
- "Install skills as native plugins (Optional)": I do not know what skills or native plugins are here. It says optional, so I would skip it.
- "API keys, 1 active": I do not know how an API key differs from "Your agent" or from an app registration, or which one I am supposed to use. I would leave it closed.
- "Your agent" vs "App registrations": it is not clear why Claude sits in one place and Copilot in another, or whether "Connect another agent" and "Register" do the same job.
- The "Microsoft Copilot / Another agent" switch: I cannot tell whether it filters the list below or only changes what the Register form creates. "Helpdesk assistant" is in the list while the Copilot tab is selected, so I am unsure.
- "Helpdesk assistant" has no Extend button. I assume that is because its expiry is far away, but that is a guess.
- The "..." menus: I do not know what is in them (delete? rotate secret? show client ID?).
- "14 people signed in": I do not know if this means ever, or currently.
- I would not touch the Name field and "Register" unless I had a new agent to add.

**Reader C: after "Extend 1 year" on the expired one (`extended`)**

1. This page is for managing how outside AI agents (Claude, Microsoft Copilot, others) connect to this knowledge base. It shows that my own agent is connected, and lists API keys, an optional plugin install, and "App registrations" for agents that need a client ID and secret.

2. I would click "Extend 1 year" on the "Acme Copilot (test)" row. It is the only thing the page flags as needing attention: its secret expires in 12 days, shown in amber, and the section header says "1 secret expires soon".

3. I expect the expiry date on that row to move out by a year, the amber text to turn grey like the other rows, the "Extend 1 year" button to go away, and the "1 secret expires soon" warning in the header to disappear. I am not sure whether it extends the existing secret or issues a new one that I would then have to paste into Copilot; the button wording suggests the first, but the page does not say.

4. Things I do not understand or would skip:
- "Install skills as native plugins" (Optional): I do not know what a skill or a native plugin is here, or what I would gain. It says optional, so I would skip it.
- "API keys, 1 active": I cannot tell what that key is for, whether it is the one my connected Claude uses, or how it differs from an app registration. I would leave it closed.
- The "Microsoft Copilot" / "Another agent" toggle: it is unclear whether it filters the list below or only changes what kind of registration the "Register" form creates. "Helpdesk assistant" sits in the list under the Copilot tab and I cannot tell if it is a Copilot.
- "Connect another agent" at the top versus "Register" at the bottom: both sound like adding an agent, and I cannot tell which one I would use for which case without trying.
- "14 people signed in": I read it as people who have used that agent with their own login, but I am not sure whether it means ever or currently.
- The "..." menus on each row: I assume rename, new secret, delete, but nothing shows it. I would not open them unless I needed to remove something.
- "Your agent" says Claude is connected, yet no Claude entry appears anywhere below, so I do not know where that connection is managed or how I would disconnect it.

**Reader D: the dialog after Register or "New secret..." (`reveal`, whole 1440 window)**

1. What is this page for?
It is a one-time dialog titled "Save this secret now", shown on top of an "External agent access" settings page. It gives me the connection details (Client ID, Client secret, Authorization URL, Token URL and refresh URL, Scope) for an app I apparently just registered, so that an outside agent, here Copilot, can sign in to this knowledge base over OAuth. The text says the secret is shown only now.

2. What would you do first?
I would copy the Client secret with its copy icon and paste it somewhere safe, or straight into Copilot's OAuth settings, because it is the one value I cannot get back. Then I would copy the other four fields the same way. Only after that would I press "Done: I've saved it".

3. What do you expect to happen after that?
The dialog closes and I am back on the External agent access page. I expect the new app to appear in the list under the "App regis..." section, with a secret expiry date, and the secret never to be shown again. Once I paste the values into Copilot, I expect Copilot to send me through a sign-in or consent step at the authorization URL and then be connected, probably showing as a connected agent like the "Connected. Claude reached this knowledge base 2h ago" line.

4. What on this page do you not understand, or would you skip?
- Only the secret is said to be one-time, yet all five fields sit in one list with the same look. I cannot tell which ones I could look up again later, so I would feel forced to save all of them.
- "Token URL and refresh URL" is one field. I guess it means I paste the same address into two boxes in Copilot, but the page does not say so.
- "Scope: mcp" means nothing to me. I would copy it blindly.
- The dialog names "Copilot's OAuth settings" but does not say where those are or which field maps to which box there. There is no link or next step.
- There is no close button, cancel, or "download as file" option. If I close it by mistake or lose the secret, I do not know what happens (I assume I must register again or make a new secret).
- Behind the dialog, most of the page is cut off: "API keys ... active", "Install sk...", "App regis... expired", rows with "Secret e..." in red, amber and grey. I would skip those. I cannot tell how API keys differ from app registrations, or whether the red "expired" is about something I should fix.
- The "Connect another agent" button behind is half covered by the dialog, which looks a bit broken, and I am not sure how it relates to what I am doing here.

**How the answers compare with the task map.** Purpose and first action match in all four, so row 1 passes. Counting only what is inside the task area and only what was not understood (a closed menu that a reader would skip is the menu doing its job):

| Reader | Not understood inside the task area | Count |
| --- | --- | --- |
| A, closed | What "App registrations" are and whether the expired secret breaks anything | 1 |
| B, open | The switch (filter or form?). "14 people signed in" (ever or now?). Whether Extend keeps the same secret. Register against "Connect another agent". | 4 |
| C, extended | The switch. "14 people signed in". Whether Extend keeps the same secret. Register against "Connect another agent". | 4 |
| D, dialog | Which of the five values can be read again. "Token URL and refresh URL". Where the values go. What happens if the secret is lost. | 4 |

More than one per reader fails row 5. Each item is a label or a line to fix. It is a proxy for a first-time user, not a user test.

**The best version.** Repairs, not a redesign. The shape is right: one closed row on the existing page.

- **Closed:** as drawn. Title and one status.
- **Open, something needs the admin:** the hint line, then the list. The expired registration is the first thing under the hint, with its one fix. The form that adds a registration waits below the list.
- **Open, nothing registered:** the hint and the form, as drawn.
- **After "Extend 1 year":** the row itself says what happened and whether anything is left to do in the agent.
- **The dialog:** the secret alone under one hint line, with focus on its copy button. The values that never change wait in one closed row, the same ones "Show setup values" shows later.
- **List could not load:** as drawn. With the list first, the failure and Retry sit directly under the hint.
- **Leaves the page:** nothing.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `0fc3e57d`, on top of version 0.44.0. The mock page `mock-app-reg.html?s=<screen>` on a dev server that was already running.
- **Surfaces and states:** `today`, `member`, `closed`, `closed-ok`, `open`, `open-no-expiry`, `other`, `menu`, `extended`, `reveal`, `empty`, `error`. Also the sibling row "API keys" opened on `today`, the sibling row "Install skills as native plugins" opened, and the sibling dialog "Save this key now".
- **Widths:** 1440, 700 and 375, at device scale 1, viewport height 900.
- **Task area for the budgets:** the "App registrations" row. For `reveal`, the dialog. Page-level numbers were taken with the whole page as the area (`plan-page.json`).
- **Data:** the mock's canned data. Invented names only.
- **What is real and what is not:** the page is the product's real component on a stubbed `fetch`. The new row is static. Each `?s=` value is one state. Register, "Extend 1 year", the menu items, Retry and Done do nothing when clicked. This was confirmed: after typing a name and clicking Register the list was unchanged, and after clicking "Extend 1 year" the row was unchanged. States were reached by URL. The switch and the name field respond, and clicking "Another agent" on `open` gives a picture identical to `other`.
- **Simulated:** the sibling dialog "Save this key now" was reached by answering the one create request in the browser with a sample key. No real data exists behind the mock, so nothing could be written. Long names were injected into the list by the audit as a sample and are marked so.
- **Who audited:** a fresh reviewer who did not build the screen and had none of the builder's notes or pictures. Every capture in this folder was taken by the reviewer.
- **Files:** `plan.json` and `plan-page.json` retake everything. `measures/` holds one file per state and width. `annotate-spec.json` redraws the marked pictures.

## 3. Against the reference

![Today's page and the page with the new row closed, side by side at 1440](annotated/pair-today-closed-1440.png)

The reference is the page as it is in 0.44.0 (`today`). The siblings are the two rows already on it and the key dialog.

| Shape | Reference (today) | This screen | Same, on purpose, or by accident? |
| --- | --- | --- | --- |
| Jobs on the page | 3: your agent, API keys, install plugins | 4 for an admin, 3 for a member | Different on purpose: the request |
| Steps to finish the lead job | Sibling, create a key: open, name, Create key, copy, Done | Repair: open, "Extend 1 year". Set up: open, choose, name, Register, copy five values, Done | Repair is shorter. Set up is longer by four copies (F01) |
| Choices asked of the reader | 0 | 1, the agent switch | Different on purpose. Its place is by accident (F03) |
| Section headings | 1 card title, 2 row titles | 1 more row title | On purpose |
| Words on the first screen | 26 | 31 closed (30 when all is well), 113 open | On purpose |
| Filled actions | 0 on the page, 1 in the dialog | Same | Same |
| Column width, and where the title starts | 720 wide at x 360, title at y 32 | Same. No pixel differs outside the new row | Same (measured) |
| Page height in screenfuls | 1 | 1, and 1.02 for `other` at 375 | Same |
| How the page ends | The last closed row | The new closed row. Open: the last registration | Same |

![The sibling row open and the new row open, side by side at 1440](annotated/pair-keys-open-1440.png)

The parts, against the sibling row "API keys":

| Part | Sibling | New row | Verdict |
| --- | --- | --- | --- |
| Card and summary | Closed-row card, title, grey status | Same card, status in red or amber when something is wrong | Different on purpose |
| Hint line | One line, two sentences | One line, one sentence | Same |
| Choice | None shown | Two-way switch | Different on purpose |
| Field and button | Name field, "Create key" off until a name is typed | Name field, Register always on | By accident (F07) |
| Order | Hint, form, list | Hint, switch, form, list | Same as the sibling. Wrong for this job (F02) |
| List row | Name cut with full name on hover, meta line, one button | Name not guarded, meta line, one button and a menu | Menu on purpose. Name by accident (F05) |
| Dates | "Oct 25, 2026" | "29 Nov", "2 Sep 2027" | By accident (F10) |
| Dialog | One value to copy, the rest in closed rows | Five values to copy, no closed rows | By accident (F01) |

![The sibling dialog and the new dialog, side by side at 1440](annotated/pair-dialogs-1440.png)

The reference fails the bar in places too. Three readers skipped "Install skills as native plugins" and could not tell "API keys" from "Your agent". Those are on the existing page and are reported once, as F14.

## 4. The three most important conclusions

### 4.1 The dialog hides the one value that matters among four that do not

Measured: five copy buttons in view, where the sibling dialog has one. Observed: the reader of the dialog said "I cannot tell which ones I could look up again later, so I would feel forced to save all of them". The title says "Save this secret now" and the first value is the Client ID. The rule broken is the house rule of one thing to copy at a time. The direction: the secret alone, the rest closed (F01).

### 4.2 The repair works but does not say what it did

Two readers out of two who looked at "Extend 1 year" asked the same question: does the same secret keep working, or must a new one be pasted into the agent? The `extended` state answers with a changed date and nothing else. The states where an action costs something ("New secret…", "Remove…") or fails are not drawn, so they cannot be judged at all. The rule broken: every change says what it did. The direction: one line on the row after the click, and five small states to draw (F04, F11).

### 4.3 The open row is laid out for adding, and the admin mostly comes to maintain

The row copies the order of its sibling: hint, form, list. For API keys that fits, people come to make one. Here the admin registers once and then returns when a secret runs out. In that state the form leads and the repair is below it. The same placement makes the switch read as tabs over the list, which confused two readers. One move repairs both: the list first, the form under it (F02, F03).

## 5. Task map

| Surface / state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Page, row closed, something wrong (`closed`) | Admin | Notice that a secret ran out | The red status on the row | Open the row | None | The three parts above | None. Reader A went there first |
| Page, row closed, all well (`closed-ok`) | Admin | Nothing | "Your agent" | None | None | "3 active" | None |
| Page (`member`) | Member | Connect an agent | "Your agent" | As today | As today | The two rows | None. Identical to today |
| Row open, one expired, one soon (`open`) | Admin | Get sign-ins working again | The expired registration | "Extend 1 year" | New date, status clears | The add form, the menus | The add form leads (F02). The switch misreads (F03) |
| Row open, add for another agent (`other`) | Admin | Register an agent that is not Copilot | Name and redirect address | Register | The dialog | The list | Register on while empty (F07) |
| Menu on one registration (`menu`) | Admin | Replace a secret, see values, remove | The menu | Pick one | Not drawn | The row | No confirm drawn. Items differ from the product's menu (F08, F11) |
| After the repair (`extended`) | Admin | Know that it worked | The repaired row | None | "Secret expires 4 Dec 2027" | The next warning | Nothing says what was done (F04) |
| Dialog (`reveal`) | Admin | Save the secret, carry the values to the agent | The secret | Copy, then Done | Not drawn | The other values | Five values at one weight (F01) |
| Row open, none yet (`empty`) | Admin | Register the first one | The name field | Register | The dialog | The hint | None |
| Row open, list failed (`error`) | Admin | Get the list back | The failure | Retry | Not reached | The add form | The add form sits above the failure (F02) |

## 6. Findings

Scope is marked on each: **in the proposed row** (the builder can fix it in the mock), **existing page** (outside the mock, report only).

### F01. The dialog shows five values to copy at one weight, and the one-time secret is second (P1, Measured and Observed)

*Scope: in the proposed row (its dialog). State `reveal`, all three widths.*

![The dialog at 1440 with its five copy buttons marked](annotated/f01-reveal-1440.png)

The dialog opens with five blocks to copy. The budget passes at one and fails at three. The sibling dialog shows one. Only the secret is shown once, yet it sits second and looks like the rest, and keyboard focus opens on "Copy client ID". The cold reader felt forced to save all five. After "New secret…" on an existing registration only the secret is new, and the dialog still presents all five as if they were. The hint also names Copilot's settings whatever the registration is for; the dialog for "Another agent" is not drawn.

**Smallest change:** Put the secret first and alone under the hint line, with focus on its copy button. Put Client ID, Authorization URL, Token URL and Scope in one closed row below it, built with the same closed-row component the sibling dialog uses. These are the values "Show setup values" shows again later, so the row can carry that name. Nothing new is added: four blocks move into a row. What stays open for the owner: once that row is opened it holds four things to copy, which is still above the budget, and the agent's own form asks for all four.

**Acceptance:** In `reveal` at 1440 the measures file reports `area.toCopy` as 1 when the dialog opens. The focus when the dialog opens is "Copy client secret". A fresh reader shown the dialog and asked "which of these can you get again later?" answers "all but the secret".

### F02. With a secret expired, the form to add a registration sits above the one to repair (P2, Recommendation)

*Scope: in the proposed row. States `open`, `extended`, `error`, all widths.*

![The open row at 1440 with the form and the expired registration marked](annotated/f02-open-1440.png)

The admin opens the row because it says "1 secret expired". Under the hint come the switch, the name field and Register. The expired registration starts 170px below the row's top edge, and its fix is a smaller button than Register. In the blurred picture no single thing leads ([blurred](annotated/squint-open-1440.png)). In `error` the form also sits above the failure and its Retry. The cold reader still found the fix, which is why this is P2 and a judgment, not a measured failure.

**Smallest change:** Reorder the open row: hint, then the list, then the add form. No new element. With no registrations the form is all there is, as in `empty` today.

**Acceptance:** In `open` at 1440 the first registration's top edge is above the name field and within 16px of the hint line. In the blurred picture the first dark band under the row title is the list. In `error` the banner is the first thing under the hint.

### F03. The agent switch reads as tabs over the list (P2, Observed in two cold reads)

*Scope: in the proposed row. States `open`, `other`, `extended`, all widths.*

The switch spans the full width directly above the list. Readers B and C both could not tell whether it filters the list or only changes what Register creates. One added that "Helpdesk assistant" sits "under the Copilot tab" and they could not tell if it is a Copilot. Picture: the second mark on [the F02 picture](annotated/f02-open-1440.png).

**Smallest change:** The move in F02 puts the switch in the add form under the list, where it cannot be read as a filter. Keep the control as it is.

**Acceptance:** A fresh reader shown `open` and asked "what does the Microsoft Copilot / Another agent switch change?" answers "what Register creates". None answers "the list".

### F04. Nothing says what "Extend 1 year" does to the secret, before or after (P2, Observed; one part Unverified)

*Scope: in the proposed row. States `open`, `extended`, all widths.*

![The row after the repair at 1440](annotated/f04-extended-1440.png)

Readers B and C both wrote that they could not tell whether the same secret keeps working or a new one must be pasted into the agent. After the click, `extended` shows a new date and no button. No line says what was done, whether the people who use it can sign in again, or that nothing is left to do. There is no Undo. For the admin this is the whole point of the row: is it fixed now?

**Smallest change:** After the click, the row's own status line says what happened for the rest of the session, in the place the date is now. For example "Secret extended to 4 Dec 2027. Nothing to change in Copilot." No new element: the text of the existing line changes. Offer Undo beside it if the product can undo. **Unverified:** whether extending a secret that has already expired makes the same secret valid again. The line must say what is true, so check it against the server before the words are fixed.

**Acceptance:** A fresh reader shown `extended` and asked "do you have to change anything in Copilot now?" answers "no" from the page alone. A fresh reader shown `open` no longer lists the question.

### F05. A long name without spaces runs over the action, and off the page at 375 (P2, Observed with an injected sample; overflow Measured)

*Scope: in the proposed row. A sample state made by the audit (`b-open-long-names`), all widths.*

![Long names at 1440: the unbroken name over the button](annotated/f05-long-names-1440.png)

![Long names at 375: the name leaves the card](annotated/f05-long-names-375.png)

A name with spaces wraps and the row grows, which holds. A name without spaces neither wraps nor shortens. At 1440 and 700 it paints over "Extend 1 year". At 375 it leaves the card, covers the menu button and makes the page scroll sideways by 253px. The name field has no length limit. The sibling row cuts a long name, shows it whole on hover, and limits the field to 200 characters.

**Smallest change:** Give the name the same treatment as the sibling row's name (cut, with the whole name on hover), and the field the same limit.

**Acceptance:** Run the `b-open-long-names` state of the plan at three widths. `pageOverflowX` is false at 375. The name's box ends before the left edge of the Extend button at 1440 and 700.

### F06. The "expires soon" warning is amber text at 2.81 to 1 (P2, Measured)

*Scope: the use is in the proposed row. The amber token as a text colour is the existing product's and is reported only.*

![The amber status and the amber line at 1440](annotated/f06-contrast-1440.png)

"Secret expires in 12 days" and the closed row's "1 secret expires soon" are `#c79100` on white at 11.5px. That measures 2.81 to 1. Text this size needs 4.5 to 1. The warning the admin comes to read is the faintest text in the row. The red line and the grey lines pass.

**Smallest change:** Keep the words in the normal text colour at medium weight and carry the amber in a small dot before them. The words already say the state, so the colour only has to repeat it.

**Acceptance:** In `open` and `extended` the measures file's `lowContrast` holds no "Secret expires…" and no "1 secret expires soon" entry.

### F07. Register looks ready with an empty name (P3, Observed)

*Scope: in the proposed row. States `open`, `other`, `empty`, `error`.*

![Sibling row and new row at 1440: Create key is off, Register is on](annotated/f07-register-enabled-1440.png)

The sibling's "Create key" is off until a name is typed. Register is drawn on with the name empty, and in `other` with the redirect address empty too. In the pictures the owner reviews it reads as a button that would act.

**Smallest change:** Draw Register off until the name is filled, and the redirect address where it is asked, as the sibling does.

**Acceptance:** In `open` the Register button is disabled. After a name is typed it is not.

### F08. The menu's items differ from the product's own menu, and "Remove…" does not say what (P3, Observed)

*Scope: in the proposed row. State `menu`.*

![The menu of one registration at 1440](annotated/f08-menu-1440.png)

The product's existing more-menu gives every item an icon and names the object in its words. This menu has no icons and ends in a bare "Remove…". The menu opens under its button and stays inside the window at all three widths.

**Smallest change:** An icon on each of the three items, as in the product's menu, and "Remove registration…".

**Acceptance:** By looking at `menu`: three icons in one line, and the last item names what it removes.

### F09. "14 people signed in" does not say ever or now (P3, Observed in two cold reads)

*Scope: in the proposed row. States `open`, `extended`, `open-no-expiry`.*

![The open row at 375 with the count marked](annotated/f09-people-375.png)

Readers B and C both asked whether the count means ever or currently. The count helps the admin decide whether a registration is worth extending or can be removed, so it should stay.

**Smallest change:** Change the words, not the layout. For example "Used by 14 people".

**Acceptance:** In the next cold read of `open`, no reader asks what the count means.

### F10. Dates are written by hand in another order than the product's (P3, Observed)

*Scope: in the proposed row. All states with a list.*

The sibling row shows "Created Oct 25, 2026". The new row shows "29 Nov" and "2 Sep 2027", in the same browser. Marks 3 and 4 on [the F07 picture](annotated/f07-register-enabled-1440.png). The rows close each other, so the two never show at once, which is why this is polish.

**Smallest change:** Pass the mock's dates through the formatter the page already uses.

**Acceptance:** One capture of the sibling row and one of the new row show dates in one style.

### F11. The states where an action costs something, waits or fails are not drawn (P2, Unverified)

*Scope: in the proposed row. States missing from the mock.*

The owner reviews pictures, and these have none:

- "New secret…": its confirm, and the fact that the old secret stops working until the new one is pasted into the agent.
- "Remove…": its confirm and what is lost.
- "Show setup values": what opens.
- The dialog for "Another agent": its hint names Copilot today.
- Register and "Extend 1 year" while waiting and after a failure.
- Where a new registration lands in the list after Done.
- The closed row when the list could not load.

Without them row 6 cannot pass: a row that was not demonstrated counts as not passed.

**Smallest change:** Add one static `?s=` state for each line above. A failure sits beside the action that failed, with a way to try again.

**Acceptance:** Each state can be opened by URL at three widths, and row 6 is judged from pictures.

### F12. The more-button glyph measures 2.61 to 1 (P3, Measured)

*Scope: existing page, report only. The mock uses the product's own more-button pattern.*

The "⋯" on each registration is `#a3a099` on white. A control's mark needs 3 to 1. The same button exists in the product's library pages.

**Smallest change:** Darken the resting colour of the shared icon button's glyph by one step.

**Acceptance:** `lowContrast` lists no "⋯" entry in `open`.

### F13. The unselected option of the switch measures 4.45 to 1 (P3, Measured)

*Scope: existing page, report only. It is the product's shared segmented control.*

"Another agent" is `#73706a` on `#f4f3f0` at 12.5px, just under 4.5 to 1.

**Smallest change:** None in the mock. Raise the muted text on the sunken background in the shared control.

**Acceptance:** `lowContrast` lists no segmented option.

### F14. Readers skip "Install skills as native plugins" and cannot tell "API keys" from "Your agent" (P2, Observed in three cold reads)

*Scope: existing page, report only.*

Readers A, B and C each listed both. They are outside the task area and did not count against the new row. They matter here in one way: the page already has two things that sound like "add an agent", and the new row adds a third (see the decisions on place and name).

**Smallest change:** None in this mock.

**Acceptance:** A cold read of `today` on its own, in a separate audit of the existing page.

### F15. The closed rows in the sibling dialog are 18px tall (P3, Measured)

*Scope: existing page, report only.*

In "Save this key now" the four "Use it in…" rows measure 542 by 18. A target should be at least 24 high. F01 reuses this closed row in the new dialog, so the fix belongs in the shared row.

**Smallest change:** Give the inline closed row a minimum height of 24px.

**Acceptance:** `smallTargets` is empty for the dialog.

## 7. The look: colour, spacing, type, separation

![The page with the row closed, blurred](annotated/squint-closed-1440.png)

Closed, the eye lands on "Your agent" and then on the one coloured mark, the red status. That is the task map's focus for this state.

![The open row, blurred](annotated/squint-open-1440.png)

Open, weight is spread evenly over the switch, the form and three list rows. The red and amber lines are thin. Nothing leads, and the repair is not where the eye starts (F02).

![The dialog, blurred](annotated/squint-reveal-1440.png)

In the dialog five equal bands stack under the title and the blue button leads. The secret is one band among five (F01).

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `today` | 11.2% | 88.3% | 0.0% | none |
| API keys open | 16.4% | 82.9% | 0.0% | none |
| `closed` | 13.4% | 86.1% | 0.0% | red 0.01 |
| `open` | 27.6% | 71.2% | 0.0% | red 0.03, orange 0.01 |
| `extended` | 27.7% | 71.1% | 0.0% | orange 0.03 |
| `error` | 19.4% | 79.8% | 0.0% | red 0.02 |
| `reveal` | 13.1% | 9.1% | 0.4% | blue 0.37 |
| Sibling dialog | 11.0% | 2.6% | 0.3% | blue 0.34 |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Green `#337b58` | Connected | One meaning. Existing |
| Red `#b3261e` | A secret expired, a load failed, a destructive menu item | One meaning: a problem or a loss. Passes contrast |
| Amber `#c79100` | A secret expires soon | One meaning. Fails contrast as text: 2.81 to 1 (F06) |
| Blue `#1b76d0` | The dialog's one filled action | One meaning. Not used in the row, as on the rest of the page |
| Grey `#73706a` | Hints, meta, the unselected option | 4.45 to 1 on the sunken ground (F13) |
| Faint grey `#a3a099` | The more-button | 2.61 to 1 (F12) |

What to change: F06.

**Spacing by relationship** (read from the boxes at 1440):

| Relationship | Expected | In use here | In use on the sibling row |
| --- | --- | --- | --- |
| Inside one item (name and its meta line) | 4 to 8 | 0 to 2, the lines touch | Same |
| Between related controls (field and button; button and menu) | 8 to 12 | 8; 12 | 8 |
| Hint to switch, switch to form, form to list | 8 to 12 | 12, 12, 12 | 12, 12 |
| Padding of the card; of a list item | 12 to 16 | 16; 12 | 16; 12 |
| Between the page's cards | the product's own | 11 to 12 | 11 to 12 |
| Page edge and top offset | the product's own | Title at y 32, first card at 72 | Same |

One rhythm of 12 inside the row, the same as the sibling. Nothing to change.

**Type** (sizes in use in the open row):

| Size | Used for | Product's name for it |
| --- | --- | --- |
| 15, semibold | The page title | title |
| 13, semibold | Row titles | ui |
| 13, medium | Registration names, Register | ui |
| 12.5 | The hint, the switch, small buttons, the values in the dialog | detail |
| 11.5 | Meta lines, the status, the dialog's field labels | meta |
| 14 | Only the "⋯" glyph | strong |
| 13.5 | Only the failure banner | body |

Four sizes in the row, five on the page. The smallest text a person must read is the 11.5px meta line, which is where the expiry is said. It is the same size the sibling uses for its dates. Nothing to change beyond F06.

**Separation.** The open row uses a card outline, an inner list outline with dividers, a sunken ground for the switch and outlines on the field and buttons: 5 bordered boxes in the row, 10 on the page. The sibling row open has 4 and 8. One shadow, on the selected option of the switch, which is the shared control's own. The dialog has 5 sunken blocks against the sibling's 1 (F01). No other change.

**Proportion.** At 1440 the open row takes 19.9% of the first screen. The list takes 9.1%. The switch and the form take 3.6% and stand between the hint and the list (F02). No empty band was added: the page is the same above the row.

## 8. Craft

- **Lines:** fine. Card content sits on x 377, list content on 390, both Extend buttons on 904, all three more-buttons on 1022. At 375 the Extend buttons sit on the text line at 46 and the more-buttons stay in the top corner at 301.
- **Matching sizes:** fine. Field 36 and Register 36. Extend 28 and more-button 28. List rows 57, 57 and 56. No uneven rows reported at any width.
- **Icons in one place:** fine for the more-buttons. Menu items have none (F08).
- **Menus:** F08.
- **Popovers attach:** fine. The menu opens 5px under its button, right-aligned, inside the window at 1440, 700 and 375.
- **Nothing left behind:** not reached. The menu and the dialog do not close in the mock.
- **Tables:** none.
- **Same kind, same style:** fine. The row title, hint, list and dialog header match the sibling's sizes and weights.
- **Built like its siblings:** fine, apart from F07 and F10.
- **Hover and focus:** fine. Every Tab stop drew one ring. Hover on the new row's buttons was not judged.
- **Reachable without scrolling:** fine. The page with the row open fits one screen at all widths.

**Measured, no finding:**

- The page outside the new row is pixel-identical to today's at 1440, 700 and 375 (image difference).
- The member page is hash-identical to today's at 1440, 700 and 375.
- No sideways scroll and no cut text in any drawn state at any width.
- No control under 24px in the row. The copy buttons in the dialog are 24 by 24.
- No control without an accessible name.
- Tab order in `open` follows the picture: row title, switch (one stop), name, Register, then per registration the fix and the menu. 12 stops.
- The dialog keeps Tab inside it (8 of 8 stops) and stays open on Escape, as the sibling's one-time dialog does by design.
- Clicking "API keys" while the new row is open closes the new row. Rows do not stack.
- Clicking the closed row opens it.
- The copy button in the dialog answers "Copied".
- The dialog fits a 900px high window at 375 (597px tall). Long values wrap inside their blocks.
- No em dash in the row's copy.
- Reading load, choices, filled actions and screenfuls are inside the budget in every state.

## 9. What our principles lack

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| A value shown once leads alone. Values that can be read again wait in a closed row. | The product's UX principles page, under layout and controls | F01 |
| Every change says on its row what it did and what is left to do. | The product's UX principles page, under loading and failure. It is in the team's UI heuristics but not on the product's page | F04 |
| In a row that both lists things and adds things, the list leads once it has an item that needs the reader. | The product's UX principles page | F02 |
| A control that changes a form sits inside that form, never above a list it does not filter. | The team's UI heuristics | F03 |
| A state colour is never the only carrier of small text. Amber is a dot, not a text colour. | The design tokens' notes and the UX principles page | F06, F12, F13 |
| A mock draws the product's own disabled rules, formatters and long names, so the pictures show what the product would. | The audit skill's capture section and the design skill | F05, F07, F10 |
| A mock draws one state for each action that costs something, waits or fails. | The design skill | F11 |

Each is a proposal for its own change, after asking the owner.

## 10. What to try with real people

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "People say Copilot stopped signing them in this morning. Fix it." | Do they find the row from the closed page? Do they press Extend, or look for a new secret? Do they go to the agent's own settings afterwards, unsure if they must? |
| "Set up a second Copilot for the test team." | Do they use the row, or "Connect another agent" at the top, or "API keys"? |
| "You have the dialog open. Do what you need, then close it." | Which values do they save, in which order, and where? Do they say which ones they can get again? |
| "The Copilot secret may have leaked. Replace it." | Do they find "New secret…" in the menu? Do they expect sign-ins to break until the agent is updated? |
| "Register an agent that is not Copilot." | Do they understand the switch, and do they know what a redirect address is and where to find it? |
| "Which of these registrations could you remove safely?" | Do they read "people signed in" and "last used" the way it is meant? |
| "Is anything on this page about to stop working?" (on `extended`) | Do they see the amber line at all? |

The audit cannot answer these. It names them.

## 11. Ranked work

**Pass 1, structure:** F01 (four values into one closed row), F02 (list before the form).

**Pass 2, truth:** F04 (say what Extend did), F11 (draw the missing states), F07 (Register off while empty).

**Pass 3, layout and hierarchy:** F03 (solved by F02), F05 (long names), F06 (amber text).

**Pass 4, craft:** F08 (menu), F09 (the count's words), F10 (dates).

**Outside the mock, report only:** F12, F13, F14, F15.

After the fixes: retake the plan at three widths, then three new cold reads (the closed page, the open row, the dialog) before a full recheck.

## 12. Decisions for the owner

These four were left open for the owner before the audit. The audit does not decide them. It lists only the evidence that bears on each.

1. **Expiry: a year with a warning and "Extend 1 year", or no expiry.** Both variants were captured. With expiry, both readers understood the warning and went to the right fix first. With expiry come F04 (what Extend does), F06 (the amber text) and the red and amber states. In the no-expiry variant (`open-no-expiry`) there is no Extend and no coloured state: one kind of outlined action in the row in place of two, 61 counted words in place of 68, and each registration shows only its menu. Nothing in that variant tells the admin about registrations made elsewhere with the old 30-day secret.
2. **Place: this row on External agent access, or a card on the Deployment page.** For the row: a member's page does not change by one pixel, the admin's page stays one screen at every width with the row open, and the first reader found the problem from the closed row at once. Against: the page then has three things that sound like "add an agent". Two of the three readers who saw the row open could not tell Register from "Connect another agent", and all three could not tell "API keys" from the rest (F14).
3. **Name: "App registrations".** Reader A, who saw only the closed row, did not understand it: "I cannot tell what an app is here, how it differs from an API key or from 'Your agent'". Readers B and C, who saw the row open with its hint line, described its purpose correctly. The row says "app" in its title and "agent" in its hint and its switch.
4. **Which existing clients the list shows.** Reader C: "'Your agent' says Claude is connected, yet no Claude entry appears anywhere below". Reader B: "it is not clear why Claude sits in one place and Copilot in another". Both readers of the list could not tell which kind of agent "Helpdesk assistant" is.

One more, raised by F01: when the closed row of the other values is opened, it holds four things to copy. That is what the agent's form asks for. The owner may accept it as the task's own data.

## 13. Limits

- This is an expert inspection of a mock. It is not a user test.
- The mock is static. Not reached, and so not passed: what Register, "Extend 1 year", "New secret…", "Show setup values", "Remove…", Retry and Done do; any waiting or failed state of them; where focus goes when the menu or the dialog closes; Escape and arrow keys in the menu (the menu stays open on Escape in the mock); a highlight left behind after a layer closes.
- The mock page has no app top bar and no sidebar. The page inside the product's shell was not judged.
- The load failure of the existing "API keys" list could not be driven: the stub answers inside the page, before the network. Its words were read in the code only.
- What a browser that refuses the clipboard shows in the dialog was not captured.
- The sibling dialog was reached with one request answered by the audit with a sample key (simulated).
- The long names are a sample injected by the audit, not the mock's data.
- Contrast figures are computed from the page's styles. The amber and the glyph were also checked by eye.
- Chromium only. No Firefox, no Safari, no real phone, no screen reader, no zoom, no dark theme, no short window.
- The cold reads were run before the audit by fresh models and are a proxy for a first-time reader. The readers saw the page column cropped to 800px, and the whole window for the dialog.
- The reviewer did not build the screen and saw none of the builder's notes or pictures.
- This file is named `AUDIT.md` because the harness refused a file called `REPORT.md`.
- The plan also takes whole-page ("tall") captures and three click checks whose pictures were identical or nearly identical to others. Those pictures were removed as duplicates. Their measures are kept where they hold a result.
