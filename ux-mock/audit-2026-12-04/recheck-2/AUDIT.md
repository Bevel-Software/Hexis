# UX audit, second recheck: Hexis, External agent access, proposed "App registrations" row (mock)

**tl;dr:** The repairs hold: of the earlier findings in the mock, all but two pass their checks, and F17 and F19 are partly fixed. It is not ready to show, because row 5 fails: readers of the two dialogs cannot tell where in Copilot the values go, where the secret is when "Show setup values" opens, or what to do if the secret is lost, which the builder can repair in a few words. After that, row 5 would rest on two of the owner's open questions (place and name), which readers keep raising.

**Verdict:** Not done, 7 of 8. Rows 1, 2, 3, 4, 6, 7 and 8 pass. Row 5 (little to read) fails on the cold reads. Row 4 passes because the owner decided on 6 December 2026 to keep four setup values with a copy button each (F16); that design is not counted against it. The first audit scored 3 of 8, the first recheck 6 of 8.

**The one thing:** An admin sees which outside agents sign in with a client ID and secret, sees when a secret runs out, and repairs or replaces it without database access.

**The aim:** "A proper interface, built on top of the External agent access page as it is in 0.44.0, where an admin can set these registrations up, see when a secret expires, extend it or issue a new one." **Met?** Yes, with one gap. All four jobs are drawn, each with its confirm, waiting state, failure and result, and the secret dialog for an agent that is not Copilot is now drawn too. The gap: the setup values leave out the server address that the agent's own form asks for (F21).

**Keep:**
- The closed row: a title and one status. Reader E went to "1 secret expired" first.
- The list first, the add form last under its small label. The blurred picture leads with the list.
- "Extending keeps the same secret." in the hint. Three readers (L, M, O) used it to say that nothing changes in Copilot.
- The failure of "Extend 1 year" on its own row. The list no longer moves.
- The secret dialog: one line of hint, the registration named in the title, focus on the secret's copy button.
- A refused copy: the error stays, and the secret is selected for the reader.
- The page above the new row and the member's page, both pixel-identical to today's at three widths.

**Cut list:** Nothing to remove.

**Move list:** Nothing.

**Fix list:**
1. F17: name the exact place in the agent where the secret and the setup values go, in the agent's own words, as the sibling key dialog already does for one of its agents. Three readers asked.
2. F22: say where the secret is when "Show setup values" opens, and what to do if it is lost in the secret dialog, as the sibling key dialog does. Three of three readers of "Show setup values" asked where the secret is.
3. F21: check the agent's form and add the server address to the setup values. This changes the owner's decided list of four, so it needs the owner's nod.
4. F23: give the failed "Extend 1 year" its "Try again" back.
5. Polish: F24 (hint on two lines at 700), F25 (two word seams), F19 at 700.

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | Readers E, L, M, N, O, Q, R and T each named the task map's purpose and first action: open the row with the red status, "Extend 1 year" on the expired one, try again after a failure, copy the secret, copy the values one by one. Reader R read the confirm before clicking, which is what a confirm is for. |
| 2 | Aim met | Pass | Set up, see expiry, extend and issue a new secret are drawn with confirm, waiting, failure and result. The secret dialog for another agent is drawn now ([F11](annotated/f11-reveal-other-1440.png)). Outside the row no pixel differs from today's page at 1440, 700 and 375 (measured). One gap in the hand-over, F21, judged a P2 and not a failure of the row. |
| 3 | One reader, one job | Pass | The row is for admins and closed by default. The member capture is identical to today's at three widths (measured). Opening "API keys" closes the new row (read from the page). |
| 4 | One focus | Pass, with one decided design | The open row has 1 choice, 0 things to copy and 2 kinds of outlined action; the secret dialog opens on 1 thing to copy, with focus on it; the blurred pictures agree ([open](annotated/squint-open-1440.png)). "Show setup values" (4 to copy) and the secret dialog with its row opened (5) are the design the owner decided on 6 December 2026 (F16) and are not counted. |
| 5 | Little to read | **Fail** | Reading load is inside the budget (21 words of help in the row, at most 35 in a dialog). But reader N lists two things inside the dialog that are not understood: where Copilot's OAuth settings are (F17) and how to get a new secret if this one is lost (F22). Reader T lists two: where the secret is (F22) and the server address the agent will ask for (F21). More than one per reader fails the row. |
| 6 | Actions tell the truth | Pass, on drawn states | Register is off until its fields are filled (read from the page). Both costly menu actions have a named confirm that says what stops working. Waiting, failed and done can be told apart for Extend and Register. "Extending keeps the same secret" and "Nothing to change in the agent" are true at the server: checked in the sign-in library's code. Clicks could not be driven (static mock). |
| 7 | The edges hold | Pass | Empty, load failure, long names (wrap to two lines, then cut, whole name in the title), 700, 375, Tab order and a refused copy all hold. No sideways scroll and no cut text in any state at any width, apart from the deliberate two-line clamp of the long-name sample at 375 (measured). Small items: F24 at 700, F19 at 700. |
| 8 | Craft and consistency | Pass, polish only | Same card, hint, field, list, menu, confirm and dialog as the sibling row. Dates from the page's formatter. Lines and sizes match (measured). Polish: F24, F25, F19 at 700, and one item in the product's shared dialog (F26, report only). |

This is a review rubric, not a usability score or a customer verdict.

| Budget (worst state named per line) | Here, now | First recheck | Sibling: API keys open, and its key dialog | Pass at |
| --- | --- | --- | --- | --- |
| Reading load, words (`extended`; `reveal-values`) | 21 of help in the row (80 counted, the rest list data and the result line); 35 in a dialog | 16 in the row; 29 in the dialog | 17 in the row (28 counted); 18 in the dialog | 40 |
| Sentences of help per group (`open`, `reveal`, `values`) | 2 on one line in the row at 1440 (two lines at 700, F24); 2 on one line in each dialog; 2 in each confirm | 1 in the row; 2 on two lines in the dialog | 2 on one line in the row; 2 on one line in the dialog | 1 |
| Choices before the action (`open`) | 1 | 1 | 0 | 1 |
| Things to copy in view (`reveal`; `values`, `reveal-values`) | 1 when the secret dialog opens. 4 and 5 in the two states the owner decided on (F16), not counted | 1; 4 and 5 | 1 | 1 (fails at 3) |
| Kinds of filled action (`reveal`) | 1 in the secret dialog; 0 in the row and the other dialogs | 1; 0 | 1; 0 | 1 |
| Outlined actions competing (`open`) | 2 in the row; 3 on the page | 2; 3 | 2; 3 | 2 |
| Text sizes (`register-failed`) | 4 in the row; 5 with the Register failure banner | 4; 5 | 3 | 4 |
| Screenfuls (`registered`, `register-failed` at 375) | 1 at 1440 and 700 in every state; 1.1 at 375 | 1; 1.08 | 1 | 1 |

Between pass and fail the auditor decides. Two sentences on one line in the row's hint and in each dialog hold: the sibling row and the sibling dialog do the same, and the owner's rule is one hint line. At 700 the row's hint takes a second line for one word; that is polish (F24). Two sentences in a confirm hold: a confirm asks and says what is lost. Five text sizes with the Register failure banner hold: the fifth is the product's own banner, and the extra glyph size is the product's own more-button. 1.1 screens at 375 holds: no phone flow was promised. The things to copy in `values` and `reveal-values` are the owner's decided design and are left out of the verdict, as the owner asked.

**What fails, and who can repair it.**

- **Row 5** holds three wordings the builder can repair in the mock today: the exact place (F17), the secret's whereabouts and how to recover it (F22), and the extend failure's next step (F23). F21 also needs the owner's nod because it adds a fifth value to the decided four. With F17 and F22 repaired, no reader would list more than one builder's item. The row would then rest on the owner's open questions on place and name: reader O alone lists two of them ("Your agent" against "App registrations", "Connect another agent" against "New registration"). By the bar that still fails the row, and it would then be the owner's to settle, not the builder's.

**Cold reads.** Fresh models with no context read the final build before this recheck started, one picture each at 1440 (the page column cropped to 800px; the whole window when a dialog is open), copied to a neutral path, and the bar's four questions. Readers L, M and N were also asked one or two questions that name the changed part, marked in brackets. Reader E saw the closed page, which has not changed since (this recheck's capture is byte-identical to the first recheck's). The pictures readers O, Q, R and T saw show the same copy and layout as this recheck's captures (compared by eye and by a scaled image difference); readers L, M and N saw today's build for their states apart from dates. Their answers, as they came:

**Reader E: the page, new row closed (`closed`)**

1. This page is for managing how outside AI agents (like Claude) connect to this knowledge base. It shows whether my agent is connected, and gives entry points to API keys, optional skill plugins, and app registrations.

2. I would click "App registrations", because the red "1 secret expired" is the only thing on the page that looks broken. Everything else looks fine: the agent is connected and one API key is active.

3. I expect the row to open (expand or go to a detail page) and list the registered apps, show which one has the expired secret, and offer a way to renew or replace that secret.

4. Things I do not understand or would skip:
- "App registrations": I do not know what an app registration is here, how it differs from an API key, or whether the expired secret affects my connected agent. The page says "Connected" in green and "secret expired" in red at the same time, so I cannot tell if something is actually broken.
- "Install skills as native plugins": I do not know what "skills" or "native plugins" mean in this product or where they would be installed. It is marked "Optional", so I would skip it.
- "API keys, 1 active": I do not know if this key is the one my connected agent uses, or something separate. I would leave it alone.
- "Connect another agent": clear enough, but I would skip it since one agent is already connected and I do not know if I need a second one.
- "Your agent" says "Claude reached this knowledge base 2h ago": I am not sure whether 2h ago is good (still live) or just the last time it was used. There is no way shown to disconnect or see details of the connected agent.

**Reader L: the row open (`open`)**

1. It is a settings page for letting outside AI agents (Claude, Microsoft Copilot, others) reach this knowledge base. It shows whether my own agent is connected, my API keys, an optional plugin install, and a list of "app registrations" for agents that need a client ID and secret.

2. I would click "Extend 1 year" on the Acme Copilot row. It is the only red item: "Secret expired 5d ago, sign-ins fail", and the section header says "1 secret expired".

3. I expect the Acme Copilot secret to be valid again for a year, the red text to change to a normal expiry date, the "1 secret expired" label to go away, and people to be able to sign in through Acme Copilot again. I would then probably extend "Acme Copilot (test)" too, since it expires in 12 days.

4. Things I do not understand or would skip:
- "Install skills as native plugins (Optional)". I do not know what skills or native plugins mean here. I would skip it because it says optional.
- "API keys, 1 active". I do not know what the key is used for or whether it relates to the registrations below. I would leave it.
- The difference between "Connect another agent" at the top and "New registration" with "Another agent" at the bottom is not clear. They sound like the same thing.
- The "..." menu on each row. I would guess revoke, rename or delete, but I cannot tell.
- Why Helpdesk assistant has no "Extend 1 year" button. I assume because its expiry is far away (Sep 2, 2027), but the page does not say.
- "Extending keeps the same secret" took a second read. I think it means the expiry date moves and the secret value stays the same.
- The New registration form I would skip, since I am not adding anything.

5. (After you do that first thing, do you have to change anything in Microsoft Copilot itself?) No, I do not think so. The page says "Extending keeps the same secret", so Copilot already holds the right client ID and secret and should just start working again. I am inferring this from that one sentence. The page does not say it outright, and it does not say whether people have to sign in again.

6. (What does "14 users so far" tell you?) It tells me 14 people have signed in to the knowledge base through the Acme Copilot registration since it was created. It reads as a running total, not people active right now. Here it also tells me roughly how many people are hit by the expired secret, more than the test one (2) and fewer than Helpdesk assistant (31). I cannot tell if it counts unique people or what "so far" is measured from.

**Reader M: a failed extend (`extend-failed`)**

1. The page is "External agent access". It manages how outside AI agents (Claude, Microsoft Copilot, others) connect to this knowledge base. It shows my own agent's connection, API keys, an optional plugin install, and a list of "App registrations" with secrets that expire.

2. I would deal with the red problem first. "App registrations" says "1 secret expired", and the "Acme Copilot" row says in red "Could not extend the secret, sign-ins still fail". I would click "Extend 1 year" on the Acme Copilot row again. If it failed again I would open the "..." menu on that row to look for another way out, such as making a new secret.

3. I expect the red line to be replaced by a normal grey line like the Helpdesk assistant row has, something like "Secret expires" with a date about a year out. I expect the "1 secret expired" label in the header to go away and the "Extend 1 year" button on that row to disappear. I expect sign-ins for the 14 users to work again without anyone re-entering a secret, because the page says "Extending keeps the same secret".

4. Things I do not understand or would skip:
- "Install skills as native plugins (Optional)". I do not know what skills or native plugins mean here. It says optional, so I would skip it.
- "API keys, 1 active". I do not know how these differ from app registrations or from "Your agent". I would leave it alone.
- The red line does not say why extending failed or what to do next. I cannot tell if retrying is the right move or if I need something else.
- "sign-ins still fail" is unclear on whose sign-ins. I guess it means the 14 users of Acme Copilot.
- "14 users so far" is a bit vague. I read it as people who have signed in through that app.
- The "..." menus do not show what is inside. I assume delete, rename or a new secret.
- "Another agent" in the "New registration" toggle. I do not know how it differs from "Connect another agent" at the top.
- The Register button looks greyed out. I assume it needs a name typed first.
- Acme Copilot (test) has a yellow dot and "Secret expires in 12 days". That is a warning, not urgent. I would extend it after fixing the first one.

5. (What just happened on this page, and to which item?) Someone just pressed "Extend 1 year" on "Acme Copilot", whose secret had expired, and it failed. The row now shows "Could not extend the secret, sign-ins still fail", so the secret is still expired and that app's users still cannot sign in. Nothing appears to have changed for the other two rows (Acme Copilot (test) and Helpdesk assistant).

**Reader N: the secret dialog (`reveal`, whole 1440 window)**

1. What is this page for?
The page is "External agent access": it manages how outside AI agents reach this knowledge base. It shows a connected agent (Claude, 2h ago), API keys, an optional plugins install, and a list of app registrations with a form to add one. On top is a dialog that hands me a new client secret for a registration called "Acme Copilot (EU)", meant for Microsoft Copilot.

2. What would you do first?
I would click the copy icon next to the client secret (it starts with hxs_) and paste it into Microsoft Copilot's OAuth settings straight away. I would only click "Done: I've saved it" after that. Before closing I would probably open "Setup values" to see whether Copilot needs the client ID, URLs and scope at the same time.

3. What do you expect to happen after that?
The dialog closes and I am back on the list of app registrations. I expect "Acme Copilot (EU)" to show there with a healthy secret status, and the secret itself to be gone for good. I expect Copilot to be able to connect once it also has the client ID, URLs and scope.

4. What on this page do you not understand, or would you skip?
- I cannot tell whether this dialog came from a new registration or from renewing the secret of an existing one. The rows behind it show "Secret e..." in red and a red "...xpired" tag, so it may be a renewal, but the dialog covers them.
- If it is a renewal, I do not know whether the old secret stops working right now.
- The dialog has no cancel or close button. I do not know what happens if I click Done without having saved it, or how I would get a new secret afterwards.
- "Paste it into Microsoft Copilot's OAuth settings" does not say where those settings are or what the field is called there.
- I do not know what the yellow dot on the second row means; its text is cut off.
- I do not understand how "API keys" differs from "App registrations", or when I would use which.
- I would skip "Install skills as native plugins" (marked Optional), "Connect another agent", and the "New registration" form at the bottom for now.

5. (Which of the things shown here can you get again later, and which not?)
- Not again: the client secret. The dialog says "It is not shown again."
- Again later: the client ID, URLs and scope. The dialog says these setup values are "also shown later".
- Presumably also still there later: the registration itself in the list, the API keys section and the agent connection status. That is my guess from the layout, the page does not say it.

6. (Where does the secret go?)
Into Microsoft Copilot's OAuth settings, outside this product, presumably in a "client secret" field there. It does not go anywhere on this page. The dialog does not say which screen in Copilot that is.

**Reader O: after "Extend 1 year", the success state (`extended`)**

1. This page is for managing how outside AI agents (Claude, Microsoft Copilot, a helpdesk bot) connect to this knowledge base. It shows that my own agent is connected, and it lists the app registrations (client ID and secret) that other agents use, with when each secret expires, how many users each has and when it was last used.

2. I would click "Extend 1 year" on the "Acme Copilot (test)" row. It is the only thing flagged in yellow ("Secret expires in 12 days", and "1 secret expires soon" in the section header), so it looks like the one thing that needs me.

3. I expect the yellow warning on that row to turn into a green line like the one on "Acme Copilot" above it: "Secret extended to [a date about a year out]. Nothing to change in the agent." I expect the "1 secret expires soon" note in the header to go away, the button to disappear, and the agent to keep working with the same secret, with no need to paste anything new into Copilot. I would not expect a confirmation step, though I am not sure.

4. Things I do not understand or would skip:
- "Install skills as native plugins (Optional)": I do not know what skills or native plugins mean here. It says optional, so I would skip it.
- "API keys, 1 active": I cannot tell how an API key differs from "Your agent" or from an app registration, or which of the three I would need for a new agent. I would leave it alone.
- "Your agent" versus "App registrations": it is not clear why Claude is "my agent" while the Copilots are "registrations". I assume one is personal and the other is shared across the company, but the page does not say so.
- "Connect another agent" at the top and "New registration" at the bottom look like two ways to do a similar thing. I would not know which to pick.
- The "Microsoft Copilot / Another agent" switch: I do not know what changes between the two, since both seem to ask only for a name.
- "14 users so far": I am not sure if that means people who signed in through that agent, or something else.
- The "..." menus: I cannot tell what is in them (probably delete or show the secret). I would not open them unless I had to.
- "Extending keeps the same secret" is reassuring, but I do not know what the yellow dot does to users if I let it expire, or whether "Acme Copilot (test)" is worth keeping at all.

**Reader Q: the secret dialog with its closed row opened, the busiest state (`reveal-values`)**

1. What is this page for? It is a settings page called "External agent access", for letting outside AI agents reach this knowledge base. A dialog is open on top of it: I have just registered an app called "Acme Copilot (EU)" and it is showing me its client secret one time, plus the other OAuth values (client ID, authorization URL, token URL, scope) that I need to paste into Microsoft Copilot's OAuth settings.

2. What would I do first? Click the copy icon next to "Client secret" and paste it into Microsoft Copilot's OAuth settings (or a password manager) right away, because the dialog says it is not shown again. Then I would copy the client ID, the two URLs and the scope the same way, and only then click "Done: I've saved it".

3. What do I expect to happen after that? The dialog closes and I am back on the External agent access page. "Acme Copilot (EU)" shows up in the app registrations list with a healthy status. The secret is gone for good, but the client ID, URLs and scope can still be looked up later from that list. Once Copilot is set up with these values, it can sign in and reach the knowledge base.

4. What do I not understand, or would skip?
- "Scope: mcp" means nothing to me. I would just copy it as is.
- "Token URL, also the refresh URL": I take it to mean I paste the same URL into two fields in Copilot, but the page does not say that outright.
- I cannot tell where exactly in Microsoft Copilot these values go. There is no link or steps.
- The page behind the dialog is mostly covered. I can see cut-off red text ("expired", "Secret e...") on other registrations, and I do not know if that is a problem I need to fix or how.
- "API keys" and "Install sk..." rows behind the dialog: I do not know how they differ from an app registration, and I would skip them.
- The "Your agent: Connected. Claude reached this knowledge base 2h ago" box seems to be about a different agent than the one I am registering. I am not sure how the two relate.
- There is no cancel or close button, only "Done: I've saved it". I do not know what happens if I close it without saving the secret (I assume I would have to make a new secret).

**Reader R: the confirm for "New secret..." (`confirm-secret`)**

1. This page manages how outside AI agents (Claude, Microsoft Copilot, others) connect to this knowledge base. It shows that my own agent is connected, plus API keys, optional plugins, and a list of "app registrations" that each have a secret with an expiry date. Right now a dialog sits on top, asking me to confirm issuing a new secret for "Acme Copilot (test)".

2. I would read the dialog and stop before clicking. It says the current secret stops working now and sign-ins fail until the new one is put into Microsoft Copilot. The row with the expired secret is "Acme Copilot", but the dialog names "Acme Copilot (test)", whose secret has not expired yet. So I would first check I picked the right row. If I did not, I would press Cancel and go to the expired one. If I did mean the test one, and I have Microsoft Copilot's settings open and ready, I would press the red "New secret".

3. After "New secret", I expect the dialog to close and the new secret to be shown once so I can copy it. I expect to have to paste it into Microsoft Copilot myself, and sign-ins for that app to fail until I do. The row should then show a fresh expiry date instead of the yellow warning. After "Cancel", I expect nothing to change.

4. Things I do not understand or would skip:
- The difference between "Your agent", "API keys" and "App registrations". I cannot tell which one I need for what.
- The button half hidden behind the dialog that ends in "...nd 1 year" (probably "Extend 1 year"). If I can extend, I do not know why I would issue a new secret instead, which breaks sign-ins.
- Where in Microsoft Copilot the new secret goes. The dialog does not say.
- The explanation line under "App registrations" is covered by the dialog, so I cannot read what registrations are for.
- "Install skills as native plugins (Optional)" I would skip. I do not know what skills or native plugins mean here.
- The "..." menus on each row and the "Microsoft Copilot / Another agent" switch under "New registration" I would leave alone for now.
- The confirm button is red, which makes it feel dangerous, yet for the expired app it would be the fix. That mixed signal makes me hesitate.

**"Show setup values" (`values`): three readers, because its hint was reworded twice.** Only reader T saw the final wording, and only T is counted. P and S are printed because their answers are why the hint was changed.

*Reader P, earlier hint: "The secret is not shown again. If it is lost, use New secret."*

1. The page behind is "External agent access": it is where you let outside AI agents (Claude, or an app such as "Acme Copilot") reach this knowledge base. The dialog on top, "Setup values for Acme Copilot (test)", hands me the values to paste into that other app so it can sign in: Client ID, Authorization URL, Token URL and Scope.

2. I would copy each of the four values with the copy icon on its right and paste them into the Acme Copilot setup screen, then press Done.

3. I expect the dialog to close and bring me back to the list of app registrations. After the other app has the values, I expect it to send a person to the Authorization URL to approve access, and then the registration would show as working. I am guessing here, nothing on the page says what happens next.

4. Things I do not understand or would skip:
- The dialog says "The secret is not shown again. If it is lost, use New secret." but there is no secret field in the dialog. I see only Client ID, two URLs and Scope. I cannot tell whether I already missed the secret, whether it is further up, or whether this app does not have one. This is the most confusing thing on the page.
- "New secret" is named as if it were a button, but I do not see it anywhere. I would guess it sits in the "..." menu on each row behind the dialog.
- "Scope: mcp" means nothing to me unless I already know the term. I would copy it without understanding it.
- "Token URL, also the refresh URL" I would copy as told, but the "also" part only helps someone who knows the other app asks for two fields.
- Behind the dialog there is red "expired" text and "Secret e..." under some rows. I cannot tell whether the app I am setting up is one of the expired ones, which would worry me.
- "API keys", "Install sk..." and the "Your agent / Connect another agent" card I would skip. I cannot tell how they differ from an app registration or which of the three ways I should be using.

*Reader S, second hint: "For Microsoft Copilot's OAuth settings. A lost secret is replaced with New secret."*

1. This page is for letting outside AI agents reach a knowledge base. The open dialog shows the values needed to hook up one registered app, "Acme Copilot (test)", in Microsoft Copilot's OAuth settings: Client ID, Authorization URL, Token URL and Scope. Behind it is a page called "External agent access" with a connected agent, API keys, something about installing, and a list of app registrations.

2. I would copy each of the four values with the copy icon on the right of each field and paste them into the matching fields in Microsoft Copilot's OAuth setup. Then I would click Done.

3. I expect each copy icon to put the value on my clipboard, probably with a small "copied" sign. Done should close the dialog and take me back to the list of app registrations. After the values are saved in Copilot, I expect Copilot to send me to the authorize URL to sign in, and then to be able to read the knowledge base.

4. Things I do not understand or would skip:
- There is no client secret in the dialog. The text says "A lost secret is replaced with New secret", but I cannot see a "New secret" button here, so I do not know where the secret is or how to get it. I guess it is in the "..." menu on the row behind.
- I cannot tell if these values can be seen again later or only now. The sentence about a lost secret makes me a bit nervous about closing the dialog.
- "Token URL, also the refresh URL" is clear only if I already know Copilot asks for a refresh URL too. I would paste the same value in both.
- "Scope: mcp" means nothing to me. I would just copy it.
- The page behind is covered. I see red "expired" and "Secret e..." labels and a yellow dot on some rows, which look like expired or soon to expire secrets, but I cannot tell if the app I am setting up is one of them.
- I would skip "API keys", the "Install sk..." row, "Connect another agent" and the "Register" field at the bottom. They look like other ways to connect and not part of this task.
- "(test)" in the name: I do not know if that is just the name someone typed or a test mode.

*Reader T, final hint: "For Microsoft Copilot's OAuth settings. They stay the same and can be shown any time."*

1. What is this page for?
The page behind is "External agent access": a settings page for letting outside AI agents (Claude, Microsoft Copilot and others) reach this knowledge base. The dialog on top, "Setup values for Acme Copilot (test)", shows the four OAuth values I must paste into Microsoft Copilot's settings to connect that one registered app: Client ID, Authorization URL, Token URL (also the refresh URL) and Scope.

2. What would you do first?
I would click the copy icon next to Client ID and paste it into the matching field in Microsoft Copilot's OAuth settings. Then I would do the same for the Authorization URL, the Token URL and the Scope ("mcp"), one at a time, and click Done at the end.

3. What do you expect to happen after that?
Each copy icon puts that value on my clipboard, probably with a short "copied" hint. Done closes the dialog and returns me to the External agent access page with the list of app registrations. Nothing is lost by closing, because the dialog says the values stay the same and can be shown any time. Once Copilot has the values, I expect it to send me through a sign-in or consent step at the authorization URL, and then the app would show as connected.

4. What on this page do you not understand, or would you skip?
- There is no client secret in the dialog. Copilot's OAuth settings normally ask for one, and the rows behind mention "Secret e..." (looks like "Secret expired" or "Secret expires") in red and with a yellow dot. I do not know where to get the secret, or whether this app's secret is the expired one. That is the thing most likely to block me.
- Copilot will probably ask for a server or MCP URL too, and the dialog does not show one. I do not know if I am meant to get it elsewhere.
- "Token URL, also the refresh URL" is clear enough, but only if I already know Copilot has two separate fields for it.
- "Scope: mcp" I would copy without understanding what it means.
- "(test)" in the title: I cannot tell if that is part of the name I gave the app or a mode set by the product.
- The dialog covers the page, so I can only guess at "API keys ... active", "Install sk..." (skills?), "App regis... expired" and the "New regis..." form with the Register button. I would skip all of those for now, along with "Connect another agent", since Claude is already shown as connected.

**How the answers compare with the task map.** Purpose and first action match in all of them, so row 1 passes. For row 5, counting only what is inside the task area (the row, or the open dialog) and only what was not understood. Not counted: a closed menu the reader would skip (the menu doing its job); the page behind a dialog; context the admin has from their own click (whether a dialog came from Register or New secret, which row they chose); a reading that was right and that readers made the same way, listed as a hint.

| Reader | State | Not understood, the builder can repair | Not understood, the owner's question | Hints, not counted |
| --- | --- | --- | --- | --- |
| E | `closed` | 0 | 1: what an app registration is, and whether the expired secret touches the connected agent (name, which clients) | none |
| L | `open` | 0 | 1: "Connect another agent" against "New registration" (place) | "Extending keeps the same secret" took a second read, then right. "14 users so far": right reading; unique people and since when not said. Not said whether people sign in again |
| M | `extend-failed` | 1: why it failed and what to do next (F23) | 1: "Another agent" against "Connect another agent" (place) | Whose sign-ins (right guess). "14 users so far" vague, read right |
| N | `reveal` | **2**: where Copilot's OAuth settings are (F17); how to get a new secret if this one is lost (F22) | 1: API keys against App registrations (place, name) | New or renewed, and whether the old secret stops (the admin's own click and the confirm say it) |
| O | `extended` | 0 | **2**: "Your agent" against "App registrations" (which clients, name); "Connect another agent" against "New registration" (place) | What the switch changes (shows on use, by someone who would skip the form). "14 users so far" (right guess). What the amber dot does if the secret runs out |
| Q | `reveal-values` | 1: where in Copilot the values go (F17) | 0 | "Token URL, also the refresh URL" read right. Losing the secret (right guess) |
| R | `confirm-secret` | 1: where in Copilot the new secret goes (F17) | 1: "Your agent", "API keys" and "App registrations" (place, name) | Why New secret when Extend exists (what the menu item is for; also the expiry question). The red button (destructive is right; the confirm names the row) |
| T | `values` | **2**: where the secret is (F22); the server address the agent will ask for (F21) | 0 | "Token URL, also the refresh URL" read right. "(test)" is data |

Two readers list two builder's items each, so row 5 fails on the builder's side. The item that comes back most is the exact place in Copilot: readers N, Q and R here, and reader K in the first recheck. Three of three readers of "Show setup values", across three wordings, asked where the secret is. What got better since the first recheck: no reader of `open` asks whether extending keeps the same secret (three readers used the new sentence to answer it), no reader asks what the count means beyond "since when", and reader M named what failed and on which row.

It is a proxy for a first-time reader, not a user test.

**The best version.** Repairs, not a redesign. The shape is right and built.

- **Closed, open, extended, extend failed, register failed, registered, empty, error:** as drawn. The extend failure says "try again" as the Register failure does.
- **The secret dialog:** as drawn, with its one hint line naming the agent's own screen, and the sibling's way of saying what to do when the secret is lost.
- **Show setup values:** as the owner decided (four values, one copy button each), with the hint saying where the secret is, the place named, and the server address if the agent's form asks for it.
- **Leaves the page:** nothing.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `31318a27`, on top of version 0.44.0. The mock page `mock-app-reg.html?s=<screen>` on a dev server that was already running.
- **Surfaces and states, all 22 of the row's:** `closed`, `closed-ok`, `closed-error`, `open`, `open-no-expiry`, `long`, `other`, `menu`, `extending`, `extend-failed`, `extended`, `confirm-secret`, `confirm-remove`, `values`, `registering`, `register-failed`, `reveal`, `reveal-values`, `reveal-other` (new), `registered`, `empty`, `error`. Also `today`, `member`, and the sibling row "API keys" opened.
- **Widths:** 1440, 700 and 375, at device scale 1, viewport height 900.
- **Task area for the budgets:** the "App registrations" row; with a dialog open, the dialog. Page-level numbers come from `plan-page.json`.
- **Data:** the mock's canned data, invented names only. `long` is the mock's adverse sample. `b-open-long-names` is the first audit's injected sample, run again for F05. Dates are relative to today, so they differ from the earlier pictures.
- **What is real and what is not:** the page is the product's real component on a stubbed `fetch`. The new row is static; each `?s=` value is one state and its buttons do nothing. Checked again: after "Extend 1 year" the row was unchanged, after Register the list was unchanged, after Retry the failure stayed. The switch and the fields respond. A refused copy was simulated by making the clipboard refuse in the browser.
- **Cold reads:** run before this recheck by fresh models, not by this reviewer. This reviewer had no tool to start another one.
- **Who audited:** a fresh reviewer who did not build the screen and did not write the earlier audits. Read: the first audit, the first recheck, `STATUS.md`, `quick-check.md`, the cold-read answers, and the code. Every capture in this folder was taken by this reviewer. The first recheck's captures are used only as the "before".
- **Files:** `plan.json` retakes every state (extended from the first recheck's, with `reveal-other`, reads for the acceptance checks and a keyboard walk of `reveal-other`). `plan-page.json` takes the page-level numbers. `plan-acceptance.json` runs the first audit's long-name sample. `measures/` holds one file per state and width. `annotate-spec.json` redraws the marked pictures.

## 3. Status per finding

Status words: fixed and verified; fixed but unverified; fixed but the fix broke something (the new finding named); partly fixed; open; deferred with the reason; decided by the owner; out of scope.

| ID | Priority | Status now | Acceptance check, as written | Result |
| --- | --- | --- | --- | --- |
| F01 | P1 | Fixed and verified | `area.toCopy` is 1 when the secret dialog opens; focus opens on "Copy client secret"; a reader asked what can be got again answers "all but the secret" | Passed. 1 at 1440, 700 and 375; focus read as "Copy client secret" at all three; readers N and Q answer it. With the closed row opened the count is 5, the owner's decided design (F16) |
| F02 | P2 | Fixed and verified | First registration above the name field and within 16px of the hint; the first dark band in the blurred picture is the list; in `error` the banner is first under the hint | Passed. List at y 400, 12px under the hint; name field at y 657; banner at y 400 in `error` |
| F03 | P2 | Fixed and verified | A reader asked what the switch changes answers "what Register creates"; none answers "the list" | Passed. No reader of the final build reads the switch as a filter. Reader O cannot tell what differs between the two options (a hint, see the cold reads) |
| F04 | P2 | Fixed and verified. The fix has two side effects, F24 and F25 | A reader of `extended` answers "no" to "do you have to change anything in Copilot now?"; a reader of `open` no longer lists the question | Passed. Reader L (`open`) answers "No" from "Extending keeps the same secret"; readers M and O say the same unasked. The claims were checked again in the sign-in library's code |
| F05 | P2 | Fixed and verified | The first audit's sample: no sideways scroll at 375; the name ends before the Extend button at 1440 and 700 | Passed. Name ends at x 892, button at 904 (1440); 488 and 500 (700); no overflow at 375 |
| F06 | P2 | Fixed and verified | `lowContrast` holds no "Secret expires…" and no "1 secret expires soon" | Passed in `open`, `extended`, `extend-failed`, `registered` and `long` at three widths, and in `closed` |
| F07 | P3 | Fixed and verified | Register disabled in `open`, enabled once a name is typed | Passed. For "Another agent" it stays off until the redirect address is typed too |
| F08 | P3 | Fixed and verified | By looking: three icons in one line, the last item names what it removes | Passed. "Remove registration…" |
| F09 | P3 | Fixed and verified. Side effect: F25 | In the next cold read of `open`, no reader asks what the count means | Passed. Reader L, asked directly, read "14 users so far" as a running total of people who signed in through it, and did not list it under question 4. Readers M and O on other states read it the same way, O unsure. Left open as a hint: unique people, and since when |
| F10 | P3 | Fixed and verified | The sibling row and the new row show dates in one style | Passed. "Oct 27, 2026" and "Sep 2, 2027" |
| F11 | P2 | Fixed and verified | Each state opens by URL at three widths, and row 6 is judged from pictures | Passed. `reveal-other` opens at three widths: "Save the secret for Helpdesk assistant now", "Paste it into the agent's OAuth settings now." ([picture](annotated/f11-reveal-other-1440.png)). No cold reader has seen it |
| F12 | P3 | Out of scope: the product's shared more-button | `lowContrast` lists no "⋯" | Still listed, 2.61 to 1 |
| F13 | P3 | Out of scope: the product's shared segmented control | `lowContrast` lists no segmented option | Still listed, "Another agent" at 4.45 to 1 |
| F14 | P2 | Out of scope: the existing page | A cold read of `today` in its own audit | Not run. Readers E, L, M, N, O and R said it again |
| F15 | P3 | Out of scope: the product's shared closed row | `smallTargets` is empty for the dialog | Still listed: "Setup values, also shown later…", 542 by 18, in `reveal`, `reveal-values` and `reveal-other` |
| F16 | P1 by the bar's rule, when it was raised | Decided by the owner on 6 December 2026: keep four values with a copy button each, in "Show setup values" and in the secret dialog's closed row, because the agent's form takes each value in its own field | `STATUS.md` records the owner's answer | Passed: recorded. Measured: 4 in `values`, 5 in `reveal-values`. Not counted against row 4. See F21 for a value the list may lack |
| F17 | P3 when raised; P1 now by the bar's rule, since it is one of the items that fail row 5 | Partly fixed. One line: fixed and verified. The exact place: open | The hint is one line at 1440; a fresh reader of `reveal` does not list where the secret goes, and still answers "all but the secret" | One line: passed (19px at 1440 and 700; two lines at 375). "All but the secret": passed (N). Where it goes: failed. Reader N: "does not say where those settings are or what the field is called there". Readers Q and R say the same ([before and after](annotated/pair-f17-reveal-1440.png)) |
| F18 | P3 | Fixed and verified. The fix broke one thing: F23 | In `extend-failed` at 1440 the list starts at y 400 as in `open`, the row has 4 text sizes, and the failure sits inside the first registration | Passed. List at y 400; 4 sizes; the failure at y 431, inside the first registration ([before and after](annotated/pair-f18-extend-failed-1440.png)). At 700 the failure takes a line of its own, as F19 does |
| F19 | P3 | Partly fixed. 1440: fixed and verified. 700: open | In `extended` at 1440 the second "Extend 1 year" sits at the same y as in `open` | Passed at 1440 (y 472 in both). At 700, which the finding also named, the first registration grows from 57 to 74px and the second button moves from y 491 to 507 ([1440](annotated/pair-f19-extended-1440.png), [700](annotated/pair-f19-extended-700.png)) |
| F20 | P3 | Fixed and verified | In `long` at 375 both names show at least their first two lines, with no sideways scroll | Passed. Both long names take two lines and are then cut, with the whole name in the title; no sideways scroll ([before and after](annotated/pair-f20-long-375.png)) |
| F21 | P2 | New. Open; needs the owner's nod | See F21 | |
| F22 | P1 by the bar's rule (row 5) | New. Open | See F22 | |
| F23 | P2 | New, caused by F18's fix. Open | See F23 | |
| F24 | P3 | New, caused by F04's fix. Open | See F24 | |
| F25 | P3 | New, caused by F04's and F09's fixes. Open | See F25 | |
| F26 | P3 | New. Out of scope: the product's shared dialog | See F26 | |

Before and after, same state and width, the first recheck's capture on the left:

![F04 and F09, the open row at 1440: the hint now says extending keeps the secret, the count says "users so far"](annotated/pair-f04-f09-open-1440.png)

![F17, the secret dialog at 1440: one line now, the registration in the title](annotated/pair-f17-reveal-1440.png)

![F18, extend failed at 1440: the failure moved onto its row, and lost "Try again" (F23)](annotated/pair-f18-extend-failed-1440.png)

![F19, after the repair at 1440: the next button stays put](annotated/pair-f19-extended-1440.png)

![F19, after the repair at 700: the row still grows](annotated/pair-f19-extended-700.png)

![F20, long names at 375: two lines, then cut](annotated/pair-f20-long-375.png)

**F04, the fact behind the words.** The sign-in library the product uses (`@modelcontextprotocol/sdk` 1.30.0, `dist/esm/server/auth/middleware/clientAuth.js`) refuses a client secret only while `client_secret_expires_at` lies before the moment of the request. Moving the date forward makes the same secret valid again, so "Extending keeps the same secret" and "Nothing to change in the agent" are true at the token endpoint. Read in the code by this reviewer, not run against a server.

## 4. The three most important conclusions

### 4.1 The row now says what it does; the dialogs do not yet say where things go

Observed: three readers of `open`, `extend-failed` and `extended` used "Extending keeps the same secret" to say that nothing changes in Copilot, and the first recheck's two open wordings (F04, F09) no longer stop anyone. But every reader of a dialog that hands over values asked where in Copilot they go (N, Q, R), and the dialog says only "Microsoft Copilot's OAuth settings". The product already does better on the same page: in the sibling key dialog, the closed row for one agent names the menu path in that agent and then gives the URL and header to paste. The rule broken is the team's own: an instruction names the exact place (F17).

### 4.2 The secret has no place in the two dialogs once it is gone

"Show setup values" lists four values and no secret. Three of three readers, across three wordings of its hint, asked where the secret is; the last one called it "the thing most likely to block me". The secret dialog says the secret is not shown again but not what to do if it is lost, which the sibling key dialog does say ("If you lose it, disconnect it and create a new one."). One line in each dialog closes both (F22).

### 4.3 The fixes moved small things, as fixes do

Four of the six new findings were caused by earlier fixes: the extend failure lost its "Try again" when it moved onto the row (F23, from F18), the new hint sentence wraps one word onto a second line at 700 (F24, from F04), a sentence ending meets a separator, and "users" in the list meets "people" in a confirm (F25, from F04 and F09). Each is a few words. The builder's own loop would catch them with a text search for the old words and a look at 700.

## 5. Task map, the states that changed or are new

The first audit's and the first recheck's task maps stand. These rows change.

| Surface / state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Row open (`open`) | Admin | Get sign-ins working again | The expired registration, first under the hint | "Extend 1 year" | `extended` | The add form, last | None at 1440. Hint on two lines at 700 (F24) |
| Failed (`extend-failed`) | Admin | Try again | The red line on the registration | "Extend 1 year" again | Not reached | The rest of the list | No "try again" in the words (F23) |
| Done (`extended`) | Admin | Know it worked | The green line on the registration | "Extend 1 year" on the next | Drawn | The add form | "agent. ·" (F25). Row grows at 700 (F19) |
| Secret dialog (`reveal`, `reveal-other`) | Admin | Save the secret, carry it to the agent | The secret, focus on its copy button | Copy, then "Done: I've saved it" | `registered` | The closed row of setup values | Place not exact (F17). Lost secret not said (F22) |
| Show setup values (`values`) | Admin | Carry the values to the agent | Four values, as decided | Copy each, then Done | None | The hint | Where the secret is (F22). Place (F17). Server address (F21) |
| Remove confirm (`confirm-remove`) | Admin | Decide | The question and what is lost | "Remove" or Cancel | Not drawn | The page behind | "people" where the list says "users" (F25) |

## 6. New findings

Numbered after the last ID, F20. Scope is marked on each.

### F21. The setup values leave out the server address that the agent's form asks for (P2, Observed in a cold read and in the agent's documentation; Unverified on a live form)

*Scope: in the proposed row's two dialogs, `values` and `reveal-values`, all widths. It touches the owner's decided list of four values, so it needs the owner's nod.*

![Show setup values at 1440: four values, no server address](annotated/f21-f22-values-1440.png)

Reader T: "Copilot will probably ask for a server or MCP URL too, and the dialog does not show one. I do not know if I am meant to get it elsewhere." Microsoft's own guide for connecting a Copilot Studio agent to an existing MCP server asks for the server URL in the same wizard as the OAuth fields (client ID, client secret, authorization URL, token URL template, refresh URL, scopes): [Connect your agent to an existing MCP server](https://learn.microsoft.com/en-us/microsoft-copilot-studio/mcp-add-existing-server-to-agent). Every snippet in the sibling key dialog carries the server address; this hand-over does not, and nothing in the row says where to find it. The admin has the form open and four of its fields filled, and must go looking for the first one.

**Smallest change:** check the agent's form. If it asks for the server address, add it to the setup values as one more labelled value, with the agent's own field name, in the same block the owner decided on. It follows the owner's own reason ("the agent's form takes each value in its own field"), but it changes the decided count, so ask the owner first.

**Acceptance:** the setup values list every field of the agent's form that Hexis supplies, checked against the agent's current form. A fresh reader of `values` does not ask for a server address.

### F22. Neither dialog says where the secret is once it is gone, or what to do if it is lost (P1 by the bar's rule for row 5, Observed in four cold reads)

*Scope: in the proposed row's dialogs, `values`, `reveal`, `reveal-values`, `reveal-other`.*

![The secret dialog at 1440: no word on a lost secret](annotated/f17-f22-reveal-1440.png)

Three of three readers of "Show setup values", across three wordings of its hint, could not tell where the secret is (P, S, T); T: "I do not know where to get the secret, or whether this app's secret is the expired one. That is the thing most likely to block me." In the secret dialog, reader N: "I do not know what happens if I click Done without having saved it, or how I would get a new secret afterwards." Readers Q and the first recheck's K guessed right but said the page does not say it. The earlier wording "If it is lost, use New secret" was taken out of "Show setup values" after readers P and S, so no screen says it now. The sibling key dialog does: "Shown only now. If you lose it, disconnect it and create a new one."

**Smallest change:** words only. In the secret dialog's one hint line, say what to do if the secret is lost, in the sibling's form (for example: it is not shown again; if it is lost, use New secret). In "Show setup values", let the one hint line say that the secret is not among these values and is made with New secret in the registration's menu. Keep each hint to one line at 1440. No new element.

**Acceptance:** a fresh reader of `values` does not ask where the secret is. A fresh reader of `reveal` says what to do if the secret is lost. Both hints measure one line (19px) at 1440.

### F23. A failed "Extend 1 year" no longer says to try again (P2, Observed in a cold read, caused by F18's fix)

*Scope: in the proposed row. State `extend-failed`, all widths.*

![Extend failed at 1440: what failed, but no next step](annotated/f23-extend-failed-1440.png)

The banner the first recheck saw said "Could not extend the secret of Acme Copilot. Try again." The line that replaced it on the row says "Could not extend the secret, sign-ins still fail". It gained the consequence and lost the way out. Reader M: "The red line does not say why extending failed or what to do next. I cannot tell if retrying is the right move or if I need something else." The Register failure on the same row still ends "Try again." The team's rule: a refused change says what was not saved, on the item, with Try again.

**Smallest change:** put "try again" back in the line, for example "Could not extend the secret. Try again." with the consequence kept if it fits. No new element: the button beside it is the way.

**Acceptance:** in `extend-failed` the failure line ends in a next step, the list still starts at y 400 at 1440, and a fresh reader says to press "Extend 1 year" again.

### F24. The row's hint takes two lines at 700, with one word alone on the second (P3, Measured, caused by F04's fix)

*Scope: in the proposed row. Every open state with something to extend, at 700 and 375.*

![The open row at 700: "secret." alone on the hint's second line](annotated/f24-hint-700.png)

"For agents that ask for a client ID and secret, such as Microsoft Copilot. Extending keeps the same secret." is one line at 1440 (19px) and two at 700 (38px), with "secret." alone on the second. At 375 it is three lines, again with "secret." alone. 700 is the narrow pane, a real width. The house rule is one hint line, and the team's rule is that a phrase never leaves one word alone on its line.

**Smallest change:** shorten the hint so both sentences fit one line at 700 (about 100 characters at this size), keeping "Microsoft Copilot" as the one name.

**Acceptance:** in `open` at 700 the hint's box is 19px tall.

### F25. Two word seams left by fixes: "agent. ·" and "people" against "users" (P3, Observed, caused by F04's and F09's fixes)

*Scope: in the proposed row. States `extended` and `confirm-remove`.*

![After Extend at 1440: a full stop, then a separator](annotated/f25-extended-1440.png)

![The remove confirm at 1440: "people" where the list says "users"](annotated/f25-confirm-remove-1440.png)

After Extend, the row reads "Secret extended to Dec 6, 2027. Nothing to change in the agent. · 14 users so far". A sentence ends, then a dot separator follows. And the list now says "2 users so far", while the remove confirm still says "The 2 people who use it can no longer sign in". One name per thing.

**Smallest change:** drop the full stop before the separator (or the separator after the sentence). Say "users" in the confirm, or "people" in the list, one of the two everywhere.

**Acceptance:** no ". ·" in any state's text, and one of "users" or "people" across the row and its dialogs.

### F26. Opening the setup values row in the secret dialog moves its title and the secret up by 142px (P3, Measured)

*Scope: existing page, report only. It is the product's shared dialog, which is centred on the screen; the sibling key dialog's closed rows do the same.*

![The secret dialog with its closed row shut and open, at 1440](annotated/f26-reveal-title-moves-1440.png)

At 1440 the dialog's title sits at y 336 with the setup values closed and at y 194 with them open; the secret's copy button moves from y 442 to y 300. The reader opens the row while working on the secret, and the thing they were about to copy jumps. The house rule: dialogs hang from one top edge.

**Smallest change:** none in the mock. Anchor the shared dialog to a fixed top edge instead of centring it.

**Acceptance:** in `reveal` and `reveal-values` at 1440 the dialog's title sits at the same y.

## 7. The look: colour, spacing, type, separation

![The page with the row closed, blurred](annotated/squint-closed-1440.png)

Closed, the eye lands on "Your agent" and then on the one coloured mark, the red status. That is the task map's focus.

![The open row, blurred](annotated/squint-open-1440.png)

Open, the first dark band under the row's title is the list, and its first row carries the only red line. The add form sits last and lighter. That is the task map's focus.

![After Extend, blurred](annotated/squint-extended-1440.png)

After Extend, the green line on the first registration and the one remaining "Extend 1 year" share the weight. The next thing to do is visible.

![The secret dialog with its row opened, blurred](annotated/squint-reveal-values-1440.png)

![Show setup values, blurred](annotated/squint-values-1440.png)

In the two dialogs the owner decided on, four or five equal bands stack. In `reveal-values` the secret is still first; in `values` nothing leads, which is the decided design.

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale; with a dialog open most of the picture is the scrim):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `today` | 11.2% | 88.3% | 0.0% | none |
| `closed` | 13.4% | 86.1% | 0.0% | red 0.01 |
| `open` | 29.0% | 69.7% | 0.0% | red 0.03, amber dot under 0.01 |
| `extended` | 29.0% | 69.7% | 0.0% | amber dot under 0.01 |
| `extend-failed` | 29.0% | 69.7% | 0.0% | red 0.03 |
| `reveal`, `reveal-other` | 8.1% | 2.3% | 0.4% | blue 0.36 |
| `values` | 11.9% | 7.7% | 0.0% | none |
| `reveal-values` | 13.3% | 9.4% | 0.4% | blue 0.37 |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Green | Connected; "Secret extended" | One meaning: it worked. Passes contrast |
| Red | A secret expired, a load or an action failed, a destructive item or confirm | One meaning: a problem or a loss. Passes contrast |
| Amber | A dot before "expires soon" | One meaning. Not a text colour |
| Blue | The secret dialog's one filled action | One meaning. Not used in the row |
| Grey `#73706a` | Hints, meta, the unselected option | 4.45 to 1 on the sunken ground (F13, shared control) |
| Faint grey `#a3a099` | The more-button | 2.61 to 1 (F12, shared button) |

What to change: nothing in the mock.

**Spacing by relationship** (read from the boxes at 1440):

| Relationship | Expected | In use here | On the sibling row |
| --- | --- | --- | --- |
| Inside one item (name and its meta line) | 4 to 8 | 0 to 2, the lines touch | Same |
| Between related controls (button and menu; field and button) | 8 to 12 | 12; 8 | 8 |
| Hint to list; switch to field | 8 to 12 | 12; 12 | 12; 12 |
| List to the "New registration" label; label to switch | 24 or more between jobs | 15; 6 | No second job in the row |
| Padding of the card; of a list item | 12 to 16 | 16; 12 | 16; 12 |
| Page edge and top offset | the product's own | Title at y 32, first card at 72 | Same |

Unchanged since the first recheck. One rhythm of 12 inside the row; the add form's small label does the separating, and no reader took the switch for a filter. No change asked.

**Type** (sizes in use in the row): 13 (row title, names, Register), 12.5 (hint, switch, small buttons, dialog values, confirm text), 11.5 (meta and status lines, the "New registration" label, field labels in the dialogs), 14 (only the "⋯" glyph), 13.5 (only the Register failure banner). Four in the row, five with that banner. The smallest text a person must read is the 11.5px status line, in the normal text colour at medium weight when it matters. No change asked.

**Separation.** The open row has 5 bordered boxes, the page 10, as before. The secret dialog has 1 sunken block, as its sibling has; "Show setup values" has 4, the decided design. One shadow in the row, on the selected option of the shared switch.

**Proportion.** At 1440 the open row takes about 21% of the first screen and the list about 9%. The label, the switch and the field sit last. No empty band was added.

## 8. Craft

- **Lines:** fine. Card content on x 377, list content on 390, both Extend buttons on 904, all more-buttons on 1022. The page title sits 1px off the card line, as on today's page.
- **Matching sizes:** fine at 1440. Field 36 and Register 36; Extend 28 and more-button 28; list rows 57, 57 and 56, also in `extended` and `extend-failed`. At 700 the result and failure lines grow their row to 74 (F19).
- **Icons in one place:** fine. Three menu icons in one column.
- **Menus:** fine. Every item has an icon; the destructive one names what it removes. The menu opens 5px under its button and stays inside the window at three widths.
- **Nothing left behind:** not reached for the menu and the setup values dialog (they do not close in the mock). The confirm closes on Escape and leaves the row as it was (the capture after Escape is byte-identical to `open`).
- **Same kind, same style:** fine.
- **Built like its siblings:** fine. The hint's two sentences on one line and the date style match the sibling row. The order inside the row differs from "API keys" (list first), on purpose, after F02.
- **Hover and focus:** fine. Hover on the Extend and more-buttons is a faint tint (measured). Every Tab stop drew one ring.
- **Words at the edges:** F24 at 700; "sign-ins still fail" leaves "fail" alone at 375 (stress width, no phone flow promised, noted only).
- **Reachable without scrolling:** fine at 1440 and 700 in every state. At 375 the Register failure starts at y 881 of 900, as the first recheck noted.

**Measured, no finding:**

- The page above the new row is pixel-identical to today's at 1440, 700 and 375 in `closed`, `open`, `extended`, `extend-failed`, `error`, `long`, `registered` and `register-failed`.
- The member page is identical to today's at three widths, and both are identical to the first recheck's capture.
- `closed`, `closed-ok`, `closed-error`, `empty` and `error` are byte-identical to the first recheck's captures.
- No sideways scroll in any state at any width. No cut text apart from the long-name sample's deliberate two-line clamp at 375, whose whole name is in the title.
- No em dash or en dash in any text, label, placeholder, title or accessible name of the 24 states at three widths (scanned).
- The name field takes at most 200 characters, as the sibling's does.
- No control without an accessible name. No control under 24px in the row; in the dialog the closed row is 18px tall (F15).
- Tab order in `open` follows the picture: row title, per registration the fix and the menu, then the switch (one stop), then the name; Register is skipped while it is off.
- The secret dialog (`reveal` and `reveal-other`) opens with focus on "Copy client secret", keeps Tab inside, and stays open on Escape, as its sibling one-time dialog does by design. The confirm keeps Tab inside and closes on Escape.
- A refused copy says "Your browser did not allow copying. The text is selected: press ⌘C or Ctrl+C." with the secret selected, and the message stays ([picture](screenshots/x-reveal-copy-refused-1440.png)). An allowed copy says "Copied" and the clipboard holds the secret.
- Clicking "API keys" while the new row is open closes the new row. Clicking the closed row opens it.
- Reading load, choices, filled and outlined actions are inside the budget in every state.

## 9. What our principles lack

The earlier tables stand. Lines to add:

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| A hand-over of values names the agent's own screen and its field names, and lists every field the agent's form asks for, checked against the agent's documentation | The product's UX principles page, under setup and copy | F17, F21 |
| A dialog that shows a one-time value says how to recover it; a dialog that shows the other values says where the one-time value went | The product's UX principles page | F22 |
| When a message moves, its way out moves with it | The team's UI heuristics, actions and their results | F23 |
| After a rename or a new sentence, search every state for the old word and look at 700 | The design skill's own loop | F24, F25 |
| Dialogs hang from one top edge (in the house style, not in the shared dialog) | The shared dialog component | F26 |

Each is a proposal for its own change, after asking the owner.

## 10. What to try with real people

The earlier tasks stand. Three to add:

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "You have the secret dialog open and Copilot Studio in another tab. Set it up." | Do they find the screen and the fields? Do they look for the server address? |
| "You lost the secret you saved last week. Get Copilot working again." | Do they open Show setup values first? Do they find New secret? |
| "Extending just failed. What now?" (on `extend-failed`) | Do they press Extend again, or open the menu? |

The audit cannot answer these. It names them.

## 11. Ranked work

**Pass 1, structure:** none.

**Pass 2, truth:** F22 (the secret's place and recovery), F21 (the server address, after the owner's nod), F23 (the failure's next step).

**Pass 3, words that fail row 5:** F17 (the exact place).

**Pass 4, craft:** F24 (hint at 700), F25 (word seams), F19 at 700.

**Outside the mock, report only:** F12, F13, F14, F15, F26.

After the repairs: retake `plan.json`, then a quick check with three fresh readers (`reveal`, `values`, `extend-failed`). A full recheck after that is worth running only once the owner has answered place and name, because row 5 would rest on those.

## 12. Decisions for the owner

**Decided:** on 6 December 2026 the owner decided to keep four setup values with a copy button each, in "Show setup values" and in the secret dialog's closed row, because the agent's form takes each value in its own field (F16). This recheck does not count it against row 4.

**One question that follows from it (F21):** the same form appears to ask for the server address as well. Add it as a fifth value under the owner's own reason, or leave the admin to find it elsewhere. Recommendation: add it, once checked against the agent's current form.

The four questions that were open before the first audit stay the owner's. They are not findings. This is the evidence this recheck adds to each.

1. **Expiry: a year with "Extend 1 year", or none (`open-no-expiry`).** With expiry, readers L, M and O understood "Extending keeps the same secret" and went to the right fix first. What comes with it: reader R, "If I can extend, I do not know why I would issue a new secret instead"; reader O, "I do not know what the yellow dot does to users if I let it expire". The no-expiry variant measures 64 counted words in the row against 74, one kind of outlined action against two, and no coloured state.
2. **Place: this row on External agent access, or the Deployment page.** Reader L: "The difference between "Connect another agent" at the top and "New registration" with "Another agent" at the bottom is not clear. They sound like the same thing." Reader M: ""Another agent" in the "New registration" toggle. I do not know how it differs from "Connect another agent" at the top." Reader O: ""Connect another agent" at the top and "New registration" at the bottom look like two ways to do a similar thing. I would not know which to pick." For the row: the member's page does not change, and the page stays one screen at 1440 and 700 in every state.
3. **Name: "App registrations".** Reader E, closed row only: "I do not know what an app registration is here, how it differs from an API key". Reader O: "it is not clear why Claude is "my agent" while the Copilots are "registrations"". Reader R: "The difference between "Your agent", "API keys" and "App registrations". I cannot tell which one I need for what."
4. **Which existing clients the list shows.** Reader E: "The page says "Connected" in green and "secret expired" in red at the same time, so I cannot tell if something is actually broken." Reader Q: "The "Your agent: Connected. Claude reached this knowledge base 2h ago" box seems to be about a different agent than the one I am registering."

**What this means for the verdict.** Once the builder repairs F17 and F22, row 5 would rest on questions 2 and 3: reader O lists two of them. By the bar a row that holds only the owner's decisions is not the builder's failure, but the verdict stays Not done until the owner answers them or accepts them as they are.

## 13. Limits

- This is an expert inspection of a mock. It is not a user test.
- The mock is static. Not reached, and so not passed: that the clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…", "Remove registration…" and Retry; the page after a registration is removed; whether the green line stays for the rest of the session; Undo; where focus goes when the menu or a dialog closes; Escape and arrow keys in the menu (it stays open on Escape in the mock); Escape in "Show setup values" (it stays open in the mock); a highlight left behind after the menu closes.
- Rows 6 and 8 are passed on what the drawn states say and measure, a judgment from pictures.
- The cold reads were run before this recheck by fresh models and are a proxy for a first-time reader. This reviewer had no tool to start another one. No reader has seen `reveal-other`, `confirm-remove`, `menu`, `other`, `extending`, `registering`, `register-failed`, `registered`, `long`, `empty`, `error` or `closed-error` in this build.
- F21 rests on a reader's question and the agent's public documentation, not on a live Copilot Studio form. Copilot Studio also shows a callback address after its wizard; whether Hexis must accept it as a redirect is a question for the build, not this screen.
- "Extending keeps the same secret" and "Nothing to change in the agent" were checked in the library's code, not against a running server. Whether refresh tokens issued before the expiry still work, and whether people must sign in again, was not checked.
- The sibling key dialog was not recaptured; its words were read in the code.
- The mock page has no app top bar and no sidebar.
- Contrast figures are computed from the page's styles.
- Chromium only. No Firefox, no Safari, no real phone, no screen reader, no zoom, no dark theme.
- The capture script is the saved copy with one more local change in this reviewer's scratch folder: the wait for a box that is not on the page is a plan setting (`rectTimeout`, 150 ms here) instead of a fixed 1.5 s. Nothing else changed. A run of all 43 states took under six minutes.
- Whole-page captures and captures that differed from another state only by a focus or hover ring were removed as duplicates; their measures are kept. `today` and `member` are one picture, kept as `today-and-member`.
- The reviewer changed no code, did not build the screen, and saw none of the builder's notes or pictures beyond the files named in section 2.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.
