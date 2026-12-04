# UX audit, recheck: Hexis, External agent access, proposed "App registrations" row (mock)

**tl;dr:** The fixes hold. Of the eleven findings in the mock, eight are fixed and their checks pass, two are partly fixed (F04, F11) and one is not (F09). Nothing outside the new row moved. It is still not ready to show: two rows of the bar fail. One fails on a number that only the owner can settle (four setup values to copy at once). The other fails on two short wordings that readers still stumble on, which the builder can repair in minutes.

**Verdict:** Not done, 6 of 8. Rows 1, 2, 3, 6, 7 and 8 pass. Row 4 (one focus) fails on one measured number. Row 5 (little to read) fails on the cold reads. The first audit scored 3 of 8.

**The one thing:** An admin sees which outside agents sign in with a client ID and secret, sees when a secret runs out, and repairs or replaces it without database access.

**The aim:** "A proper interface, built on top of the External agent access page as it is in 0.44.0, where an admin can set these registrations up, see when a secret expires, extend it or issue a new one." **Met?** Yes. All four jobs are drawn, each with its confirm, its waiting state, its failure and its result.

**Keep:**
- The closed row: a title and one status. Reader E went to "1 secret expired" first.
- The list first, the add form last, under its own small label.
- The dialog that opens on the secret alone, with focus on its copy button.
- "Secret extended to Dec 4, 2027. Nothing to change in Copilot." on the row itself. Two readers out of two answered "no" to "do you have to change anything in Copilot?" from that line alone.
- The two confirms. Each names the registration, says what stops working and names its button.
- "Extending…" and "Registering…" in the place of the button that was pressed.
- The amber dot with plain words for "expires soon".
- The page above the new row and the member's page, both identical to today's.

**Cut list:** Nothing to remove outright.

**Move list:** Nothing.

**Fix list:**
1. F16: bring the count of setup values to copy to the owner. It is the one thing that fails row 4.
2. F04, the part still open: say before the click that extending is enough. Four readers in a row asked.
3. F09: say what "Used by 14 people" counts. The new words did not answer the question.
4. F17: one line of hint in the dialog, with the exact place the secret goes.
5. F18: say a failed "Extend 1 year" on its own row, where the success is said.

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | Readers E, I, J and K each named the task map's purpose and first action: open the row with the red status, "Extend 1 year" on the expired one, then on the expiring one, copy the secret. |
| 2 | Aim met | Pass | Set up, see expiry, extend and issue a new secret are drawn with confirm, waiting, failure and result ([open row, before and after](annotated/pair-f02-open-1440.png)). Outside the new row no pixel differs from today's page at 1440, 700 and 375 (measured). No em dash in any state (scanned). |
| 3 | One reader, one job | Pass | The row is for admins and closed by default. The member capture is hash-identical to today's at three widths. Opening "API keys" closes the new row (measured). |
| 4 | One focus | Fail, on one number | "Show setup values" opens 4 things to copy at one weight, and the secret dialog with its closed row opened shows 5. The budget fails at 3 ([F16](annotated/f16-values-1440.png)). Every other state holds: the dialog opens on 1 thing to copy, the open row has 1 choice and 2 kinds of outlined action, and the blurred pictures agree. |
| 5 | Little to read | Fail | Reading load is inside the budget (16 words of help in the open row, 23 in the dialog's hint). But reader I lists two things inside the task area that are not understood and are wording: whether "Extend 1 year" keeps the same secret (F04) and what "Used by 14 people" counts (F09). Reader K cannot tell where in Copilot the secret goes (F17). More than one per reader fails the row. |
| 6 | Actions tell the truth | Pass, on drawn states | Register is off until its fields are filled (measured). Both costly menu actions have a named confirm that says what stops working. Waiting, failed and done are drawn for Extend and for Register and can be told apart. "Nothing to change in Copilot" is true: checked in the server library the product uses. Clicks could not be driven, see the limits. |
| 7 | The edges hold | Pass | Empty, load failure, long names, 700, 375 and the Tab order hold. No sideways scroll in any of 21 states at three widths (measured), and no text over a control (looked at). The amber text is gone from the contrast list. Three small items in the product's shared parts stay open and are out of scope (F12, F13, F15). |
| 8 | Craft and consistency | Pass | Same card, hint, field, list, menu, confirm and dialog as the sibling row. Dates come from the page's own formatter. Lines and sizes match (measured). Four polish items, three of them caused by fixes (F17 to F20). Whether a highlight is left behind after a layer closes was not reached. |

This is a review rubric, not a usability score or a customer verdict.

| Budget (worst state named per line) | Here, now | First audit | Sibling: API keys open, and its key dialog | Pass at |
| --- | --- | --- | --- | --- |
| Reading load, words (`extend-failed`; `reveal`) | 27 in the row (80 counted, 53 of them list data); 16 in `open`; 29 in the dialog | 14; 28 | 17 in the row; 18 in the dialog | 40 |
| Sentences of help per group (`reveal`) | 1 in the row; 2 on two lines in the dialog; 2 on one line in the setup values dialog | 1; 2 on one line | 2 in the row; 2 in the dialog | 1 |
| Choices before the action (`open`) | 1 | 1 | 0 | 1 |
| Things to copy in view (`reveal-values`; `values`) | 1 when the secret dialog opens. **5** with its closed row opened. **4** in the setup values dialog | 5 | 1 | 1 (fails at 3) |
| Kinds of filled action (`reveal`) | 0 in the row; 1 in the secret dialog; 0 in the others | 0; 1 | 0; 1 | 1 |
| Outlined actions competing (`open`) | 2 in the row; 3 on the page | 2; 3 | 2; 3 | 2 |
| Text sizes (`extend-failed`, `register-failed`) | 4 in the row; 5 when a failure banner shows | 4 | 3 | 4 |
| Screenfuls (`extend-failed`, `register-failed`, `registered` at 375) | 1 at 1440 and 700 in every state; 1.08 at 375 | 1.02 | 1 | 1 |

Between pass and fail the auditor decides. Two sentences in a confirm hold: a confirm has to ask and to say what is lost. Two sentences on one line in the setup values dialog hold, as in the sibling dialog. Two sentences on two lines in the secret dialog do not sit well with the owner's rule of one hint line and are F17, polish. Five text sizes with a failure banner hold: the two extra sizes are the product's own more-button glyph and the product's own banner. 1.08 screens at 375 holds: no phone flow was promised. Four and five things to copy do not hold. The bar allows an opened state more than the closed page, never more than the fail column.

**What fails, and who can repair it.**

- **Row 4** holds one item, F16. It is not one of the four questions that were left to the owner before the first audit. It is a fifth that the first audit added ("the owner may accept it as the task's own data"), and no answer is on record. The builder can draw an alternative, but which one is right trades the budget against the task, so it is the owner's call. The evidence is under the decisions.
- **Row 5** holds three wordings the builder can still repair in the mock (F04 before the click, F09, F17). It also holds what readers said about the name "App registrations" and about three things on one page that sound like "add an agent". Those two are the owner's questions on name and place. They are not findings and the evidence is under the decisions. With the three wordings repaired and a new cold read, the row would rest on the owner's questions alone.

**Cold reads.** Fresh models, run before this recheck and not by the reviewer. Each saw one screenshot at 1440 and the four questions, plus a fifth that names the changed part. The pictures they saw show the same copy and layout as this recheck's captures (compared by eye). Their answers, as they came:

Fresh models, one screenshot each at desktop width (1440, cropped to the page's
800px column; the whole window for the dialog), copied to a neutral path.
Questions 1 to 4 are the bar's. Question 5 names the changed part.

Two rounds. Round A was read on the build before two last wording changes
(a "New registration" label over the add form; the dialog's hint names the
registration and where the secret goes; the closed row in the dialog names
what it holds). Round B is the final build. The closed page did not change
between the rounds (the pictures are byte-identical), so it was read once.

**ROUND A**

**Reader E: the page, new row closed (`closed`). Same picture in the final build.**

1. This page is for managing how outside AI agents (like Claude) connect to this knowledge base. It shows whether my agent is connected, and gives entry points to API keys, optional skill plugins, and app registrations.

2. I would click "App registrations", because the red "1 secret expired" is the only thing on the page that looks broken. Everything else looks fine: the agent is connected and one API key is active.

3. I expect the row to open (expand or go to a detail page) and list the registered apps, show which one has the expired secret, and offer a way to renew or replace that secret.

4. Things I do not understand or would skip:
- "App registrations": I do not know what an app registration is here, how it differs from an API key, or whether the expired secret affects my connected agent. The page says "Connected" in green and "secret expired" in red at the same time, so I cannot tell if something is actually broken.
- "Install skills as native plugins": I do not know what "skills" or "native plugins" mean in this product or where they would be installed. It is marked "Optional", so I would skip it.
- "API keys, 1 active": I do not know if this key is the one my connected agent uses, or something separate. I would leave it alone.
- "Connect another agent": clear enough, but I would skip it since one agent is already connected and I do not know if I need a second one.
- "Your agent" says "Claude reached this knowledge base 2h ago": I am not sure whether 2h ago is good (still live) or just the last time it was used. There is no way shown to disconnect or see details of the connected agent.

**Reader F: the row open (`open`), before the "New registration" label**

1. What is this page for?
It is a settings page called "External agent access". It manages how outside AI agents (Claude, Microsoft Copilot, others) connect to this knowledge base. It shows that my own agent is connected, and it lists API keys, an optional plugin install, and "App registrations" with their secrets and expiry dates.

2. What would you do first?
I would click "Extend 1 year" on the "Acme Copilot" row. It is the only thing in red: its secret expired 5 days ago, sign-ins fail, and 14 people use it. After that I would extend "Acme Copilot (test)", which expires in 12 days.

3. What do you expect to happen after that?
I expect the secret's expiry to move a year ahead, the red text to turn into a normal "Secret expires <date>" line, the "1 secret expired" badge in the section header to go away, and sign-ins for those 14 people to work again. I am not sure of one thing: whether "extend" keeps the same secret working, or creates a new secret that I then have to paste into Copilot. The page does not say. I also expect no confirmation step, which makes me a little nervous for a one-click action.

4. What on this page do you not understand, or would you skip?
- "Install skills as native plugins (Optional)": I do not know what skills or native plugins mean here. I would skip it because it says optional.
- "API keys, 1 active": I do not know how this differs from an app registration, or whether my connected agent uses that key. I would leave it alone.
- "App registrations" as a term: the one-line explanation helps (for agents that ask for a client ID and secret), but I would only half understand it without that line.
- The "..." menus on each row: I cannot tell what is in them (I guess revoke, delete, rename).
- "Helpdesk assistant" has no "Extend" button. I guess that is because it expires far in the future (Sep 2, 2027), but it reads as slightly inconsistent.
- "Connected. Claude reached this knowledge base 2h ago": clear enough, but I cannot tell whether "Your agent" means mine personally or the whole organisation's, while the registrations below are clearly shared by many people.
- "Used by 14 people" next to "Last used 1w ago" on a secret that expired 5 days ago: makes sense once I think about it, but I had to stop and work it out.

5. What does the "Microsoft Copilot / Another agent" switch change?
It sits right above the "Name" field and the "Register" button, so I read it as choosing what kind of agent the new registration is for. My guess is that "Microsoft Copilot" gives a registration preset for Copilot (and maybe Copilot setup steps afterwards), and "Another agent" gives a generic one, possibly with extra fields such as a redirect URL. Nothing visible changes in the picture, so this is a guess. It could also be misread as a filter for the list above it, because it sits directly under the list with no heading like "Register a new app" to separate them.

**Reader G: after "Extend 1 year" (`extended`), before the "New registration" label**

1. This page manages how outside AI agents reach this knowledge base. It shows that my own agent (Claude) is connected, lists API keys, and lists "app registrations" (client ID and secret pairs) for agents like Microsoft Copilot, with when each secret expires and how many people use it.

2. I would click "Extend 1 year" on "Acme Copilot (test)". It is the only thing flagged in yellow: its secret expires in 12 days, and the header says "1 secret expires soon".

3. I expect the yellow warning to go away, on that row and in the header. I expect the row to turn into a green line like the first one, something like "Secret extended to [a date about a year out]. Nothing to change in Copilot." I expect the 2 people using it to keep working without doing anything.

4. Things I do not understand or would skip:
- "Install skills as native plugins" (Optional). I do not know what skills or native plugins are here. It says optional, so I would skip it.
- "API keys, 1 active". I do not know how an API key differs from an app registration, or which agent uses the key. I would leave it alone.
- The "Microsoft Copilot / Another agent" switch and the "Name" box with "Register" at the bottom. I take it this creates a new registration, but I cannot tell what the switch changes. I have no new agent to add, so I would skip it.
- The "..." menus on each row. I cannot tell what is inside (rename, delete, new secret?).
- "Connect another agent" at the top versus "Register" at the bottom. They sound alike and I am not sure when to use which.
- Helpdesk assistant has no "Extend" button. I assume that is because its expiry (Sep 2, 2027) is far away, but the page does not say.
- Small doubt: the top row says "Last used 1w ago" for 14 people. I cannot tell if that is normal or a sign that something is off.

5. No. The first item, "Acme Copilot", says in green "Secret extended to Dec 4, 2027. Nothing to change in Copilot." So the secret was extended in place and Copilot keeps working with what it already has.

**Reader H: the dialog (`reveal`), before its hint named the registration**

1. What is this page for?
The page behind is "External agent access": settings for letting outside AI agents (Claude, Microsoft Copilot, others) reach a knowledge base. On top of it is a dialog, "Save this secret now". It shows a newly made client secret (starts with hxs_) for an app registration. The dialog exists so I copy that secret before it disappears.

2. What would you do first?
Click the copy icon at the right of the "Client secret" field and paste the secret somewhere safe, like a password manager. Then I would open "Setup values" to see what else I need. Only after that would I press "Done: I've saved it".

3. What do you expect to happen after that?
The dialog closes and I am back on the page. The secret is gone for good. I expect the new or renewed registration to show in the "App regis..." list with a healthy status. I would then paste the secret and the setup values into the other product (probably Microsoft Copilot) to finish the connection.

4. What on this page do you not understand, or would you skip?
- "Setup values" is collapsed. I cannot tell what is in it (client ID? URL? tenant?) or whether I need it right now. The dialog says "the other values" but does not name them.
- I cannot tell which registration this secret belongs to. The dialog does not name the app, and it covers the list rows ("Acme C...", "Acme C...", "Helpde...").
- I cannot tell if this is a brand new registration or a renewed secret for an expired one. Red "expired" and "Secret e..." text shows behind the dialog, and one row has a yellow dot I cannot read.
- The dialog does not say where the secret goes or what to do with it next.
- There is no close X or cancel. The only way out is "Done: I've saved it", and nothing checks that I really copied it.
- I would skip "API keys (1 active)", "Install skills as native plugins (Optional)", "Connect another agent", and the "Microsoft Copilot / Another agent" tabs with the Name field and "Register" button. They do not look needed for this step. I also do not know how API keys differ from app registrations.

5. Which of the things shown here can you get again later, and which not?
- Not again: the client secret. The dialog says "The secret is shown only now." If I lose it, I assume I must make a new one.
- Again later: the "Setup values". The dialog says "The other values can be shown again." I assume I find them in the registration's row, maybe under its "..." menu, but the picture does not show where.
- Everything on the page behind (agent status, API keys list, registrations list) looks permanent and should still be there later.

**ROUND B: THE FINAL BUILD**

**Reader I: the row open (`open`)**

1. This page is for managing how outside AI agents connect to this knowledge base. It shows my own agent's connection (Claude, connected, last reached the knowledge base 2h ago), API keys (1 active), an optional step to install skills as native plugins, and a list of "App registrations" for agents that need a client ID and secret, such as Microsoft Copilot.

2. I would click "Extend 1 year" on the "Acme Copilot" row. It is the only thing in red: its secret expired 5 days ago, sign-ins fail, and 14 people use it. After that I would probably extend "Acme Copilot (test)" too, since its secret expires in 12 days.

3. I expect the secret to become valid for another year, the red text on that row to turn into a normal "Secret expires <date>" line, the "1 secret expired" label in the section header to go away, and the 14 people to be able to sign in again. I am not sure whether it extends the same secret (nothing to change on the Copilot side) or issues a new secret that I then have to paste into Copilot. The button wording suggests the same secret keeps working, but the page does not say.

4. Things I do not understand or would skip:
- "Install skills as native plugins (Optional)": I do not know what skills or native plugins are here. It says optional, so I would skip it.
- "API keys, 1 active": I do not know how this differs from "Your agent" or from app registrations, or which agent uses the key. I would leave it closed.
- The "..." menus on each row: I can guess (rename, delete, new secret) but nothing shows it.
- "Helpdesk assistant" has no "Extend 1 year" button. I assume that is because its expiry is far off (Sep 2, 2027), but that is a guess.
- "Used by 14 people": unclear whether that means people who signed in through that agent, and over what period.
- "Connect another agent" at the top versus "New registration" at the bottom: I am not sure when I would use one or the other. I guess the top is for agents like Claude that connect with a simple sign-in, and the bottom is only for agents that ask for a client ID and secret.

5. It seems to choose what kind of agent the new registration is for. My guess is that "Microsoft Copilot" creates a registration preset with what Copilot needs (for example its redirect address, and Copilot-specific setup steps after I press Register), and "Another agent" shows a more general form where I would have to enter those details myself, maybe with an extra field such as a redirect URL. The page does not say what differs. In the screenshot only a name field and a Register button are visible, so I cannot see what changes when I switch.

**Reader J: after "Extend 1 year" (`extended`)**

1. It is a settings page for letting outside AI agents (Claude, Microsoft Copilot, others) reach this knowledge base. It shows what is already connected and lets you add or renew connections.

2. I would click "Extend 1 year" on "Acme Copilot (test)". That is the only thing asking for attention: its secret expires in 12 days and the header warns "1 secret expires soon". My own agent is already connected, so nothing else is needed.

3. I expect that row to turn into something like the first row: a green line saying the secret was extended to a date a year out, the yellow dot gone, and the "1 secret expires soon" warning in the header cleared. I expect no popup and nothing to copy.

4. Things I do not understand or would skip:
- "Install skills as native plugins" is marked Optional and I do not know what skills or native plugins mean here. I would skip it.
- "API keys, 1 active": I do not know whose key it is or what uses it. I would leave it alone.
- I am not sure how "Your agent", "API keys" and "App registrations" differ, or which one a new agent needs. The one line under App registrations (for agents that ask for a client ID and secret) helps a bit.
- "Used by 14 people" is unclear: I assume people who signed in through that registration.
- The "..." menus do not say what is inside. I would guess rename, delete or rotate the secret.
- The "New registration" form at the bottom I would skip unless I had a new agent to add. I do not know what "Another agent" changes compared with "Microsoft Copilot".
- I cannot tell whether extending a secret keeps the same secret value. The first row suggests it does.

5. No. The first item, "Acme Copilot", says in green "Secret extended to Dec 4, 2027. Nothing to change in Copilot." So the secret was already extended and Copilot keeps working as it is.

**Reader K: the dialog (`reveal`, whole 1440 window)**

1. The page is a settings page called "External agent access". It is for letting outside AI agents (Claude, Microsoft Copilot, others) reach a knowledge base. Right now a dialog sits on top of it, showing a new client secret for an app registration named "Acme Copilot (EU)".

2. I would click the copy icon next to the client secret and paste the secret into Copilot, or into a password manager if I am not ready to set up Copilot yet. Then I would open "Setup values: client ID, URLs, scope" and copy those too. Only after that would I press "Done: I've saved it".

3. I expect the dialog to close and the secret to be gone for good. I expect to land back on the list of app registrations, with the Acme Copilot (EU) row showing a healthy status. Once the secret and setup values are in Copilot, I expect Copilot to be able to connect.

4. Things I do not understand or would skip:
- The dialog does not say where in Copilot the secret goes. There is no link and there are no steps.
- I cannot tell whether this is a brand new registration or a renewed secret for an old one. The page behind shows "expired" in red and rows with "Secret e..." but the dialog covers them.
- I do not know what the yellow dot on the second row means.
- I do not know if this new secret also expires, or when.
- I do not know what happens if I press Escape or click outside the dialog. There is no cancel button, so I would be nervous about losing the secret by accident.
- I do not know how "API keys" differ from "App registrations", or which one I need.
- "scope" means nothing to me without opening the setup values.
- I would skip "Install skills as native plugins", since it is marked Optional.
- I would skip "Connect another agent" and the "New registration" form for now.

5. I cannot get the client secret again. The dialog says it is shown only now. I can get the setup values (client ID, URLs, scope) again, because the dialog says they can be shown again. The rest of the page (agent status, API keys, the list of registrations) looks permanent. The page does not say what to do if I lose the secret. I would guess I have to make a new one, but that is a guess.

**How the answers compare with the task map.** Purpose and first action match in all of them, so row 1 passes. For row 5, counting only what is inside the task area and only what was not understood, in the final build (reader E and round B). A closed menu that a reader would skip is the menu doing its job and is not counted. A guess that was right and that four readers made the same way ("Helpdesk assistant has no Extend button because its expiry is far away") is listed as a hint, not counted.

| Reader | Not understood inside the task area | The builder can repair | The owner's question |
| --- | --- | --- | --- |
| E, closed | What an app registration is and whether the expired secret touches the connected agent | 0 | 1 (name, which clients) |
| I, open | Whether "Extend 1 year" keeps the same secret. What "Used by 14 people" counts and over what period. When to use "Connect another agent" and when "New registration" | 2 (F04, F09) | 1 (place) |
| J, extended | What "Used by 14 people" counts. Whether extending keeps the same secret value ("the first row suggests it does"). How "Your agent", "API keys" and "App registrations" differ | 1 to 2 (F09, F04) | 1 (place, name) |
| K, dialog | Where in Copilot the secret goes. Whether the new secret also expires | 1 (F17) | 1 (expiry) |

Two things changed for the better between the first audit and now. No reader in round B took the switch for a filter of the list, and both readers who were asked what could be got again later answered "all but the secret". What the last wording change did (round A to round B): reader H could not tell which registration the secret belonged to or where it goes, and reader K names the registration and says "paste it into Copilot". Reader F still thought the switch "could also be misread as a filter", and reader I, with the "New registration" label, did not.

It is a proxy for a first-time reader, not a user test.

**The best version.** Repairs, not a redesign. The shape is right and is now built: one closed row, the list first, the add form last, the secret alone in its dialog.

- **Closed:** as drawn.
- **Open:** as drawn. The expired line also says that extending is enough, and the count says what it counts.
- **After "Extend 1 year":** as drawn, without the row growing.
- **"Extend 1 year" failed:** the registration's own line says so. No banner above the list.
- **The secret dialog:** as drawn, with one line of hint that names the exact place.
- **Setup values:** the owner's call (F16).
- **Leaves the page:** nothing.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, on top of version 0.44.0. The mock page `mock-app-reg.html?s=<screen>` on a dev server that was already running. While the recheck ran, the mock was committed as `05617e30`. The copy read from the page matches that commit's mock file (sha256 starting `70edfc0d`).
- **Surfaces and states, 21 of the mock's 23:** `closed`, `closed-ok`, `closed-error`, `open`, `open-no-expiry`, `long`, `other`, `menu`, `extending`, `extend-failed`, `extended`, `confirm-secret`, `confirm-remove`, `values`, `registering`, `register-failed`, `reveal`, `reveal-values`, `registered`, `empty`, `error`. Also `today` and `member`, and the sibling row "API keys" opened.
- **Widths:** 1440, 700 and 375, at device scale 1, viewport height 900.
- **Task area for the budgets:** the "App registrations" row. With a dialog open, the dialog. Page-level numbers come from `plan-page.json`.
- **Data:** the mock's canned data. Invented names only. `long` is the mock's own adverse sample. `b-open-long-names` is the first audit's injected sample, run again to check F05 as it was written.
- **What is real and what is not:** the page is the product's real component on a stubbed `fetch`. The new row is static. Each `?s=` value is one state and its buttons do nothing. This was checked again: after "Extend 1 year" the row was unchanged, after Register the list was unchanged, and after Retry the failure stayed. The switch and the fields respond.
- **Reused from the first audit:** `today` and `member` are hash-identical to the first audit's captures at all three widths, so its capture of the sibling dialog "Save this key now" is reused as the sibling. Every other capture here was taken by this reviewer. The first audit's pictures are used only as the "before".
- **Who audited:** a fresh reviewer who did not build the screen, did not write the first audit and had none of the builder's notes or pictures.
- **Files:** `plan.json` retakes every state. `plan-page.json` takes the page-level numbers. `plan-acceptance.json` runs the first audit's long-name sample. `measures/` holds one file per state and width. `annotate-spec.json` redraws the marked pictures.

## 3. The earlier findings, checked

| ID | First audit | Status now | Acceptance check, as the first audit wrote it | Result |
| --- | --- | --- | --- | --- |
| F01 | P1, five values at one weight | Fixed and verified | `area.toCopy` is 1 when the dialog opens. Focus opens on "Copy client secret". A reader asked what can be got again answers "all but the secret" | Passed. 1 at 1440, 700 and 375. Focus is on "Copy client secret". Readers H and K both answered it. Opening the closed row is F16 |
| F02 | P2, add form above the list | Fixed and verified | First registration above the name field and within 16px of the hint. In the blurred picture the first dark band is the list. In `error` the banner is first under the hint | Passed. List at y 400, 12px under the hint. Name field at y 657. Banner at y 400 in `error` |
| F03 | P2, switch reads as tabs | Fixed and verified | A reader asked what the switch changes answers "what Register creates". None answers "the list" | Passed in round B. Reader I: "what kind of agent the new registration is for" |
| F04 | P2, nothing says what Extend does | Partly fixed. After the click: fixed and verified. Before the click: open | A reader of `extended` answers "no" to "do you have to change anything in Copilot now?". A reader of `open` no longer lists the question | First check passed (readers G and J). Second check failed (readers F and I still list it) |
| F05 | P2, long name over the action | Fixed and verified | The first audit's sample at three widths: no sideways scroll at 375, the name ends before the Extend button at 1440 and 700 | Passed. No overflow. Name ends at x 892, button starts at 904. At 700: 488 and 500. Side effect: F20 |
| F06 | P2, amber text at 2.81 to 1 | Fixed and verified | `lowContrast` holds no "Secret expires…" and no "1 secret expires soon" in `open` and `extended` | Passed at three widths. The words are in the normal text colour with an amber dot |
| F07 | P3, Register on while empty | Fixed and verified | Register is disabled in `open`, and enabled once a name is typed | Passed. For "Another agent" it stays off until the redirect address is typed too |
| F08 | P3, menu without icons | Fixed and verified | By looking: three icons in one line, the last item names what it removes | Passed. "Remove registration…" |
| F09 | P3, "14 people signed in" | Changed, check failed. Open | In the next cold read of `open`, no reader asks what the count means | Failed. Readers I and J both ask about "Used by 14 people" |
| F10 | P3, dates in another order | Fixed and verified | The sibling row and the new row show dates in one style | Passed. "Oct 25, 2026" and "Sep 2, 2027", from one formatter |
| F11 | P2, states not drawn | Fixed and verified for six of seven lines | Each state opens by URL at three widths, and row 6 is judged from pictures | Six drawn and judged. The secret dialog for a registration that is not Copilot is still not drawn |
| F12 | P3, more-button glyph 2.61 to 1 | Out of scope: the product's shared button | `lowContrast` lists no "⋯" | Still listed, 2.61 to 1 |
| F13 | P3, switch option 4.45 to 1 | Out of scope: the product's shared control | `lowContrast` lists no segmented option | Still listed, 4.45 to 1 |
| F14 | P2, existing rows not understood | Out of scope: the existing page | A cold read of `today` in its own audit | Not run. Readers E, I, J and K each said it again |
| F15 | P3, closed row 18px tall | Out of scope: the product's shared closed row | `smallTargets` is empty for the dialog | Still listed. It now shows in the new dialog too, 542 by 18, since F01's fix reuses that row |

Before and after, same state and width, the first audit's capture on the left:

![F01, the dialog at 1440: five values before, the secret alone after](annotated/pair-f01-reveal-1440.png)

![F02, F03, F06, F07, F09 and F10, the open row at 1440](annotated/pair-f02-open-1440.png)

![F04, after the repair at 1440](annotated/pair-f04-extended-1440.png)

![F05, the first audit's long names at 1440](annotated/pair-f05-long-1440.png)

![F05, the first audit's long names at 375](annotated/pair-f05-long-375.png)

![F08, the menu at 1440](annotated/pair-f08-menu-1440.png)

**F04, the fact behind the new line.** The row now says "Nothing to change in Copilot". That is true as far as the server goes. The library the product uses for sign-in (`@modelcontextprotocol/sdk` 1.30.0, `server/auth/middleware/clientAuth.js`) rejects a secret only when its expiry date lies before the moment of the request. Moving the date forward makes the same secret valid again. Read in the code by this reviewer. Not run against a server.

## 4. The three most important conclusions

### 4.1 The fixes did what they set out to do, and the page around them did not move

Measured: one thing to copy when the dialog opens, where there were five. The list starts 12px under the hint, where the form was. Register is off until filled. No amber text. No name runs over a button. Outside the new row not one pixel differs from today's page at any width. Observed: no reader in the final round took the switch for a filter, and every reader asked knew that only the secret is shown once.

### 4.2 Readers still cannot tell two things from the open row, and both are a few words

Four readers in a row, across both audits, wrote that the page does not say whether "Extend 1 year" keeps the same secret. After the click the row answers it. Before the click nothing does. And "Used by 14 people" raised the same question as "14 people signed in" did. The rule broken is the team's own: every number says what it counts. The direction: three or four words in two lines that already exist (F04, F09).

### 4.3 The setup values are the one place where the budget and the task pull apart

The agent's form takes four values in four fields, so the mock gives four blocks with four copy buttons. The bar counts four things to copy and fails at three. Hiding them one by one would cost the admin four more clicks. One block with one button would cost a detour through a note. The first audit saw this coming and left it to the owner. It still has no answer, and it is now the only thing that fails row 4 (F16).

## 5. Task map, the states that are new

The first audit's task map stands. These rows are added or changed.

| Surface / state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Row open (`open`) | Admin | Get sign-ins working again | The expired registration, first under the hint | "Extend 1 year" | `extended` | The add form, last | Does not say the same secret goes on working (F04). The count (F09) |
| Waiting (`extending`) | Admin | Wait | The pressed button, now "Extending…" and off | None | None | The rest | None |
| Failed (`extend-failed`) | Admin | Try again | The failure | "Extend 1 year" again | Not reached | The list | The failure is above the list, not on the row (F18) |
| Done (`extended`) | Admin | Know it worked, go to the next | The green line on the row | "Extend 1 year" on the next | Drawn | The add form | The row grows and the next button moves (F19) |
| Menu, "New secret…" (`confirm-secret`) | Admin | Decide | The question and what stops working | "New secret" or Cancel | `reveal` | The page behind | None |
| Menu, "Remove registration…" (`confirm-remove`) | Admin | Decide | The question and what is lost | "Remove" or Cancel | Not drawn | The page behind | None |
| Menu, "Show setup values" (`values`) | Admin | Carry four values to the agent | The four values | Copy each, then Done | None | The hint | Four things to copy (F16) |
| Secret dialog (`reveal`) | Admin | Save the secret | The secret, with focus on its copy button | Copy, then "Done: I've saved it" | `registered` | The closed row of setup values | Hint on two lines, place not exact (F17) |
| Secret dialog, row opened (`reveal-values`) | Admin | Carry everything to the agent in one go | The secret, still first | Copy each | None | None | Five things to copy (F16) |
| Register waiting and failed (`registering`, `register-failed`) | Admin | Wait, or try again | The button, then the failure under the form | Register again | Not reached | The list | None at 1440 and 700. At 375 the failure starts at the bottom edge of the first screen |
| New registration lands (`registered`) | Admin | See it in the list | The new registration, first in the list | None | "Secret expires Dec 4, 2027 · Not used yet" | The add form, emptied | None |
| Closed, list failed (`closed-error`) | Admin | Notice | "Could not load" on the row | Open the row | None | The rest | None |
| Long names (`long`) | Admin | Tell registrations apart | The names | None | None | None | Names are cut, the whole name is on hover (F20) |

## 6. New findings

Numbered after the first audit's last ID. Scope is marked on each.

### F16. "Show setup values" gives four values to copy at one weight, and the secret dialog with its row opened gives five (P1 by the bar's rule for row 4, Measured)

*Scope: in the proposed row's two dialogs. Whether to accept it is the owner's decision. States `values` and `reveal-values`, all three widths. Foreseen by F01, made visible by F11's fix, which drew the `values` state.*

![The setup values dialog at 1440 with its four copy buttons marked](annotated/f16-values-1440.png)

![The secret dialog with its closed row opened: five copy buttons](annotated/f16-reveal-values-1440.png)

The measures file reports `area.toCopy` 4 in `values` and 5 in `reveal-values`. The budget passes at 1 and fails at 3, and an opened state may not go past the fail column. Nothing breaks: the admin opened both on purpose, the secret stays first and alone until the row is opened, and the agent's form asks for each value in its own field. It is P1 only because a failed row 4 makes its finding P1. One label inside it was not understood in the first audit and was not read again: "Token URL and refresh URL".

**Smallest change:** one of two, and the choice is the owner's. Either the owner accepts four values of one form, copied one by one, in a state the admin opens on purpose, and that is written down. Or the four values become one block of four labelled lines with one copy button, built from the snippet block that exists. No third list, no new dialog.

**Acceptance:** `STATUS.md` records the owner's answer. If the answer is the one block, `area.toCopy` is 1 in `values` and at most 2 in `reveal-values` at 1440.

### F17. The dialog's hint grew to two sentences on two lines, and it names the place less exactly than before (P3, Measured and Observed, caused by the wording fixes for F01 and F11)

*Scope: in the proposed row's dialog. States `reveal` and `reveal-values`. Two lines at 1440 and 700, three at 375.*

![The secret dialog at 1440 with its hint marked](annotated/f17-reveal-1440.png)

The hint now reads "The secret for Acme Copilot (EU) is shown only now. Paste it into Copilot with the setup values, which can be shown again." That is 23 words and measures 38px, two lines. The owner's rule is one hint line. The first build said "Copilot's OAuth settings". This one says "Copilot", and reader K wrote: "The dialog does not say where in Copilot the secret goes." The mock also names one thing two ways: "Microsoft Copilot" in the hint and the switch, "Copilot" in the row, the confirm and the dialog.

**Smallest change:** one sentence that names the exact place. The name of the registration can go in the dialog's title, and "can be shown again" can sit in the closed row's own title, where it is used. No new element.

**Acceptance:** In `reveal` at 1440 the hint's box is one line (about 19px). A fresh reader of `reveal` does not list where the secret goes, and still answers "all but the secret".

### F18. A failed "Extend 1 year" is said in a banner above the list, while its success is said on the row (P3, Observed, a judgment)

*Scope: in the proposed row. State `extend-failed`, all widths.*

![Extend failed at 1440: the banner and the row it is about](annotated/f18-extend-failed-1440.png)

The banner names the registration, so it is not wrong. But it sits between the hint and the list, away from the action that failed. With three registrations it is 12px above the first row. With thirty it is a screen away. It pushes the whole list down by 54px, it brings a fifth text size into the row, and at 375 it takes the page past one screen. The team's rule is that a refused change is said on the item, with the way to try again.

**Smallest change:** say it on the registration's own status line, where `extended` says the success. The button stays "Extend 1 year". No banner.

**Acceptance:** In `extend-failed` at 1440 the list starts at the same height as in `open` (y 400), the row has 4 text sizes, and the failure's text sits inside the first registration.

### F19. After "Extend 1 year" the repaired row grows by 17px and moves the next button (P3, Measured, caused by F04's fix)

*Scope: in the proposed row. State `extended` at 1440 and 700.*

![After the repair at 1440: the taller row and the moved button](annotated/f19-extended-1440.png)

The line that says what happened takes a line of its own at every width. The first registration goes from 57px to 74px. The second "Extend 1 year", which is what the admin clicks next, moves from y 472 to y 489. At 1440 the sentence and the two facts measure about 552px and the line has 620. At 700 they only just fit.

**Smallest change:** where it fits, keep the new sentence on the row's existing meta line. Where it does not, it wraps as the other lines do.

**Acceptance:** In `extended` at 1440 the second "Extend 1 year" sits at the same y as in `open`.

### F20. Long names that used to wrap are now cut (P3, Recommendation, caused by F05's fix)

*Scope: in the proposed row. States `long` and the first audit's sample, at 700 and 375. The fix did exactly what F05 asked.*

![The first audit's long names at 375, now cut](annotated/f20-long-names-375.png)

F05 asked for the sibling row's treatment: cut the name, show it whole on hover. That is what was built, and its check passes. It also cuts names that have spaces, which wrapped before and were noted as holding. At 375 a name ends after about 30 characters. The end of a name is often what tells two registrations apart ("(test)", "(EU)"), and a phone has no hover. The team's rules pull two ways here: never cut data, and build it like the sibling.

**Smallest change:** let the name wrap to a second line, break a name without spaces anywhere, and cut only after that. Or keep the sibling's cut and write down which rule wins.

**Acceptance:** In `long` at 375 both names show at least their first two lines, with no sideways scroll.

## 7. The look: colour, spacing, type, separation

![The page with the row closed, blurred](annotated/squint-closed-1440.png)

Closed, the eye lands on "Your agent" and then on the one coloured mark, the red status. That is the task map's focus.

![The open row, blurred](annotated/squint-open-1440.png)

Open, the first dark band under the row's title is the list, and its first row carries the only red line. The add form sits last and reads as lighter. That is the task map's focus, and it is what F02 asked for.

![The secret dialog, blurred](annotated/squint-reveal-1440.png)

In the secret dialog one sunken band sits under the hint and the blue button closes it. The first audit's five equal bands are gone.

![The setup values dialog, blurred](annotated/squint-values-1440.png)

In the setup values dialog four equal bands stack and nothing leads (F16).

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `today` | 11.2% | 88.3% | 0.0% | none |
| API keys open | 16.4% | 82.9% | 0.0% | none |
| `closed` | 13.4% | 86.1% | 0.0% | red 0.01 |
| `open` | 29.1% | 69.7% | 0.0% | red 0.03, amber dot under 0.01 |
| `extended` | 30.1% | 68.6% | 0.0% | amber dot under 0.01 |
| `extend-failed` | 29.7% | 68.9% | 0.1% | red 0.05 |
| `error` | 19.4% | 79.8% | 0.0% | red 0.02 |
| `reveal` | 8.9% | 2.5% | 0.4% | blue 0.37 |
| `values` | 12.0% | 7.6% | 0.0% | none |
| Sibling dialog | 11.0% | 2.6% | 0.3% | blue 0.34 |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Green | Connected, and now "Secret extended" | One meaning: it worked. Passes contrast |
| Red | A secret expired, a load or an action failed, a destructive item or confirm | One meaning: a problem or a loss. Passes contrast |
| Amber | A dot before "expires soon" | One meaning. No longer a text colour (F06 fixed) |
| Blue | The secret dialog's one filled action | One meaning. Not used in the row |
| Grey `#73706a` | Hints, meta, the unselected option | 4.45 to 1 on the sunken ground (F13, shared control) |
| Faint grey `#a3a099` | The more-button | 2.61 to 1 (F12, shared button) |

What to change: nothing in the mock.

**Spacing by relationship** (read from the boxes at 1440):

| Relationship | Expected | In use here | In use on the sibling row |
| --- | --- | --- | --- |
| Inside one item (name and its meta line) | 4 to 8 | 0 to 2, the lines touch | Same |
| Between related controls (button and menu; field and button) | 8 to 12 | 12; 8 | 8 |
| Hint to list; switch to field | 8 to 12 | 12; 12 | 12; 12 |
| List to the "New registration" label; label to switch | 24 or more between jobs | 15; 6 | No second job in the row |
| Padding of the card; of a list item | 12 to 16 | 16; 12 | 16; 12 |
| Page edge and top offset | the product's own | Title at y 32, first card at 72 | Same |

One rhythm of 12 inside the row. The add form is a second job and sits 15px under the list, closer than the 24 the scale asks for between jobs. Its small label does the separating, and reader I read it correctly. No change asked.

**Type** (sizes in use in the open row):

| Size | Used for |
| --- | --- |
| 13, semibold and medium | Row title, registration names, Register |
| 12.5 | The hint, the switch, small buttons, values in the dialogs, confirm text |
| 11.5 | Meta lines, the status, the "New registration" label, field labels in the dialogs |
| 14 | Only the "⋯" glyph |
| 13.5 | Only a failure banner |

Four sizes in the row, five when a banner shows (F18 would remove the fifth). The smallest text a person must read is the 11.5px line that carries the expiry. It is now in the normal text colour at medium weight when it matters.

**Separation.** The open row has 5 bordered boxes, the page 10, as in the first audit. The secret dialog has 1 sunken block, as the sibling has. The setup values dialog has 4 (F16). One shadow in the row, on the selected option of the shared switch.

**Proportion.** At 1440 the open row takes 21.4% of the first screen and the list 9.1%. The label, the switch and the field take about 4% and sit last. No empty band was added.

## 8. Craft

- **Lines:** fine. Card content on x 377, list content on 390, both Extend buttons on 904, all more-buttons on 1022. The banner's text sits 1px off the list line, inside its own padding.
- **Matching sizes:** fine. Field 36 and Register 36. Extend 28 and more-button 28. List rows 57, 57 and 56. In `extended` the first row is 74 (F19).
- **Icons in one place:** fine. Three menu icons in one column.
- **Menus:** fine. Every item has an icon and the destructive one names what it removes.
- **Popovers attach:** fine. The menu opens 5px under its button and stays inside the window at all three widths.
- **Nothing left behind:** not reached. The menu and the dialogs do not close in the mock. The product's own confirm does close on Escape.
- **Same kind, same style:** fine.
- **Built like its siblings:** fine. The order inside the row now differs from "API keys" (list first), on purpose, after F02.
- **Hover and focus:** every Tab stop drew one ring. Hover was not judged.
- **Reachable without scrolling:** fine at 1440 and 700 in every state.

**Measured, no finding:**

- The page outside the new row is pixel-identical to today's at 1440, 700 and 375, with the row closed and above the row in `open`, `extended`, `error`, `long` and `registered`.
- The member page is hash-identical to today's at three widths, and both are identical to the first audit's captures.
- No sideways scroll in any state at any width. The only cut text is the two long names, with the whole name in the title.
- The name field takes at most 200 characters, as the sibling's does.
- No control without an accessible name. No control under 24px in the row. In the dialog the closed row is 18px tall (F15); a 24px circle on its centre touches no other control.
- Tab order in `open` follows the picture: row title, then per registration the fix and the menu, then the switch (one stop), then the name. Register is skipped while it is off.
- The secret dialog opens with focus on "Copy client secret", keeps Tab inside it and stays open on Escape, as the sibling's one-time dialog does by design.
- The confirm keeps Tab inside it (Cancel, the named button, Close) and closes on Escape.
- Clicking "API keys" while the new row is open closes the new row. Clicking the closed row opens it.
- No em dash and no en dash in any text, label, placeholder or title of the 21 states.
- Reading load, choices, filled actions and outlined actions are inside the budget in every state.

## 9. What our principles lack

The first audit's table stands. Three lines to add:

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| The values of one form that must each land in its own field: say whether they count as one thing to copy or as many | The audit skill's bar, under the budgets | F16 |
| A failure of a row's action is said on that row, in the place its success is said | The product's UX principles page, under loading and failure | F18 |
| A long name: wrap first, cut after. Or cut as the sibling does. One of the two, written down | The team's UI heuristics, which now say both | F20 |

Each is a proposal for its own change, after asking the owner.

## 10. What to try with real people

The first audit's seven tasks stand. Two to add:

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "Copilot's sign-ins fail. Before you click anything: what will you have to do in Copilot afterwards?" | Do they expect to paste a new secret? This is F04's open half |
| "A colleague sets Copilot up, not you. Get them what they need." (on `values`) | Do they copy four times, or look for one thing to send? This bears on F16 |

The audit cannot answer these. It names them.

## 11. Ranked work

**Pass 1, structure:** none for the builder. F16 goes to the owner.

**Pass 2, truth:** F04, the half before the click. For example the expired line could end "sign-ins fail until it is extended".

**Pass 3, layout and hierarchy:** F18 (the failure on its row).

**Pass 4, craft and words:** F09 (what the count counts), F17 (one line of hint, exact place, one name for Copilot), F19 (no growing row), F20 (wrap before cutting). The last drawn state of F11: the secret dialog for a registration that is not Copilot.

**Outside the mock, report only:** F12, F13, F14, F15.

After the fixes: retake the plan, then a quick check with three new cold reads (`open`, `extended`, `reveal`). A full recheck is worth running only after the owner has answered F16.

## 12. Decisions for the owner

The four questions that were open before the first audit stay the owner's. They are not findings. This is the evidence the recheck adds to each.

1. **Expiry: a year with "Extend 1 year", or none.** Readers I and J went to the right fix first, as readers did in the first audit. What comes with expiry: the question whether the same secret goes on working (four readers), reader K asking "if this new secret also expires, or when", and four readers stopping at "Helpdesk assistant has no Extend button" before guessing right. The no-expiry variant (`open-no-expiry`) measures 64 counted words against 69, one kind of outlined action against two, and no coloured state. One fact to weigh: extending revives the same secret after it ran out, so an expired secret is paused, not dead.
2. **Place: this row on External agent access, or the Deployment page.** For the row: the member's page does not change, the page stays one screen at 1440 and 700 in all 21 states, and reader E went to the row first. Against: reader I, ""Connect another agent" at the top versus "New registration" at the bottom: I am not sure when I would use one or the other" (the guess that followed was right). Reader J, "I am not sure how "Your agent", "API keys" and "App registrations" differ, or which one a new agent needs."
3. **Name: "App registrations".** Reader E, closed row only: "I do not know what an app registration is here, how it differs from an API key". Reader F: "the one-line explanation helps", "I would only half understand it without that line". The title says "app", the hint and the switch say "agent".
4. **Which existing clients the list shows.** Reader E: "The page says "Connected" in green and "secret expired" in red at the same time, so I cannot tell if something is actually broken." Reader F: "I cannot tell whether "Your agent" means mine personally or the whole organisation's, while the registrations below are clearly shared by many people."

A fifth, from the first audit, still without an answer, and now the only thing that fails row 4:

5. **Four setup values to copy at once (F16).** Measured: 4 in `values`, 5 in the secret dialog once its row is opened. The fail column starts at 3. For accepting it: the agent's form asks for each value in its own field, the admin opens both states on purpose, and the secret still leads alone. Against: four equal bands with nothing leading, and the first audit's reader copied the scope "blindly". Recommendation: accept the four as the task's own data and write that down, and have the label "Token URL and refresh URL" made clear. If the owner prefers the budget, the one-block variant is one more state to draw.

## 13. Limits

- This is an expert inspection of a mock. It is not a user test.
- The mock is static. Not reached, and so not passed: that the clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…", "Remove registration…" and Retry; the page after a registration is removed; whether the green line stays for the rest of the session; Undo; where focus goes when the menu or a dialog closes; Escape and arrow keys in the menu (it stays open on Escape in the mock); Escape in the setup values dialog (it stays open in the mock, where its sibling would close); a highlight left behind after a layer closes.
- Rows 6 and 8 are passed on what the drawn states say and measure. That is a judgment from pictures, as the brief allows for a static mock.
- The secret dialog for a registration that is not Copilot, and after "New secret…" on an existing registration, is not drawn. In the code its hint would read "Paste it into the agent".
- The cold reads were run before the recheck by fresh models and are a proxy for a first-time reader. This reviewer could not start one more. The states `reveal-values`, `values`, both confirms and the failure states were read by no cold reader.
- "Nothing to change in Copilot" was checked in the library's code, not against a running server and not in Copilot. Whether people who were refused while the secret was expired must sign in again was not checked.
- The mock page has no app top bar and no sidebar.
- The sibling dialog's picture and numbers are the first audit's, reused because today's page is hash-identical.
- Contrast figures are computed from the page's styles.
- Chromium only. No Firefox, no Safari, no real phone, no screen reader, no zoom, no dark theme, no hover check.
- The reviewer changed no code, did not build the screen and saw none of the builder's notes or pictures.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.
- Whole-page captures and captures that were identical to another state, or differed only by a focus ring, were removed as duplicates. Their measures are kept. `today` and `member` are one picture, kept once as `today-and-member`.
