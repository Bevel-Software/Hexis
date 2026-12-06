# UX audit, seventh recheck: Hexis, Deployment page, proposed "App registrations" section and the line at the top (mock)

**tl;dr:** Ready to show. The builder's four small repairs since the sixth recheck hold, and nothing else moved: compared pixel for pixel with the sixth recheck's captures, only the changed words in the secret dialogs and the redirect label differ. After New secret, four fresh readers asked whether to paste anything besides the secret all answered "only the secret" (F41). The portal's address is in the secret dialog and focus still opens on Copy (F43). "is there." stays together at 375 (F42). The redirect label no longer reads as a contradiction (F32). Every row of the bar passes on build `11f89063`. No new finding. Nothing is the owner's to decide.

**Verdict:** Ready to show, 8 of 8. Counted per reader for row 5, as every earlier recheck did: no fresh reader lists more than one of the builder's items inside the task area. Open findings: none.

**The one thing:** An admin sees which outside agents sign in with a client ID and secret, sees when a secret runs out, and repairs or replaces it without database access.

**The aim:** "A proper interface ... where an admin can set these registrations up, see when a secret expires, extend it or issue a new one", as a section on the Deployment page after "What agents are told", admins only, with one line at the top of the page while a secret has expired or expires soon (decided by the owner). **Met?** Yes. All four jobs are drawn with their confirm, waiting, failure and result states.

**Keep:**
- The line at the top as decided, and "Go to it" moving focus to the section, so the next Tab lands on "Extend 1 year".
- The section: the list first, the add form last, no choice before the action. "Extending keeps the same secret." (every reader of `open` and `other` used it again).
- The dialog after New secret: "Not changed: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row". It answers the question it was written for.
- The secret dialog's place as plain text with the address, so focus opens on "Copy client secret".

**Cut list:** Nothing.

**Move list:** Nothing.

**Fix list:** Nothing needed for the verdict. Two hints for the builder, neither a finding (section 1, the per-reader table): one reader of `reveal` doubted what "Also under ⋯ on its row" means, and one reader of `open` asked where another agent keeps its redirect URL.

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | Readers of the red first screen (R1 at 1440, R12 at 375) name a settings page with a failing sign-in and take "Go to it" first. Readers of the section (R3, R4 `open`; R5 `other`) click "Extend 1 year" on Acme Copilot and expect nothing to change in Copilot. Readers of the secret dialogs (R6 to R10) copy the secret first. The reader of `values` (R11) opens the portal and copies. Matches the task map. |
| 2 | Aim met | Pass | Set up, see expiry, extend and new secret are drawn with confirm, waiting, failure and result at three widths. The line is built as the owner decided. Only the mock files differ from 0.44.0 (`git diff cc0e5b43 11f89063 -- packages apps`: `mock-app-reg.html`, `mock-app-reg.tsx`, `AppRegistrationsSection.tsx`); since the sixth recheck only the section file changed, 15 lines. |
| 3 | One reader, one job | Pass | The section and its line render only in the page's admin branch (`DeploymentPage.tsx`, `if (!isAdmin)` before the slot). The line names one job; the section leads with it; adding waits last. |
| 4 | One focus | Pass | First screen: the line is the only coloured element and the only action ([blurred](annotated/squint-first-open-1440.png)). Section: 0 choices, 0 to copy, 0 filled, 2 kinds of outlined action. Secret dialogs: 1 to copy, 1 filled ([blurred](annotated/squint-reveal-1440.png)). Five and six to copy in the decided states (`values`, `reveal-values`, and the closed row after New secret opened by a click) are not counted. |
| 5 | Little to read | Pass | Help words: 22 in the section, 34 counted in the dialog after Register and 36 after New secret (labels included), 11 or 15 in the line. No fresh reader lists more than one of the builder's items inside the task area (table below): R4 one (where another agent keeps its redirect URL), R7 one (doubts "Also under ⋯ on its row"), everyone else none. Counted per reader, as every earlier recheck did. |
| 6 | Actions tell the truth | Pass, on drawn states | "Go to it" goes to the section and takes focus there (driven: mouse, Enter, Space, three widths). Register is off until a name is typed (driven). Both costly menu actions have a named confirm that says what stops working. After New secret, "Not changed" is true and "Sign‑ins fail until it is there." agrees with the New secret confirm. A refused copy keeps its message and selects the secret (driven). |
| 7 | The edges hold | Pass | Keyboard: Tab, Enter or Space on "Go to it", then Tab lands on the first "Extend 1 year" at 1440, 700 and 375, the scroll held; under reduced motion the jump is final at once. Inside the dialog after New secret, Tab stays in the dialog (Copy, closed row, Done, Copy). No sideways scroll and no cut text in any of 60 state captures and 36 page captures. Every dialog line ends with more than one word at every width (`lines.json`); F42's "is there." holds at 375. Empty, error and long are as the sixth recheck left them (pixel for pixel). |
| 8 | Craft and consistency | Pass | The line is the product's banner in the form's column (313 to 985 at 1440), 33px under the title, 32px above the first card. Extend buttons on x 801, menu icons on x 752, fields and Register 36 high and bottom-aligned. The group label 8px over the field labels, 16px under the list. Compared pixel for pixel with the sixth recheck's captures, only the changed words differ. |

This is a review rubric, not a usability score or a customer verdict.

| Budget (worst state named per line) | Here | Sibling card on this page (Marketplace, read from the picture) | "What agents are told" (read from the picture) | Pass at |
| --- | --- | --- | --- | --- |
| Reading load, words of help (`open`; `reveal-other`; `values`; the line) | 22 in the section (hint 20, "New registration" 2; 87 counted with list data and field labels); 36 counted in the dialog after New secret (34 after Register), labels included; 53 counted in "Show setup values", most of them the labels of the decided values; 11 (red) or 15 (amber) in the line | about 60 | 33 | 40 |
| Sentences of help per group (`open`, `reveal`, `values`) | 2 in the section, one per line at 1440 and 700; 2 in the secret dialog, one per line; "Show setup values": one hint line plus the secret's two-line note; 1 in the line | 3, plus a status line | 2 | 1 |
| Choices before the action (`open`) | 0 | 0 | 0 | 1 |
| Things to copy in view (`reveal`; `values`, `reveal-values`) | 0 in the section, 1 in the secret dialogs. 5 and 6 in the decided states, not counted | 0 | 0 | 1 (fails at 3) |
| Kinds of filled action (`reveal`; first screen; view after the jump) | 0 in the section and the line; 1 in the secret dialogs. The form's "Save and continue" is in view above the section after "Go to it" (outside the area; follows from the decided place) | 0 | 0 | 1 |
| Outlined actions competing (`open`, `extending`, `error`) | 2 kinds (Extend 1 year, Register; Retry and Register in `error`); `extending` shows "Extending…", the waiting state of the same action. The line: 1 | 1 | 0 | 2 |
| Text sizes (`register-failed`, `error`) | 4 in every list state (15, 13, 12.5, 11.5) plus the 14px "⋯" glyph; 5 with the product's failure banner (13.5). The line: 2. Secret dialogs: 3 | not measured | not measured | 4 |
| Screenfuls for the lead job (`open`) | One click on the first screen, then the section is 451px of 900 at 1440 and 700 and 700px at 375, all of it in view. The page is 3.77, 3.80 and 4.78 screens | part of the same page | same | 1 (fails above 1.5) |

Between pass and fail the auditor decides. Two sentences of help, one per line, hold, as in every earlier recheck: the page's own cards carry longer blurbs. The fifth text size is the product's own failure banner, shown only in a failed state.

**How row 5 was counted, plainly.** The bar says more than one item not understood fails the row. This recheck counts that per reader, as every earlier recheck did, and the row passes. Counted across all readers instead, two distinct items of the builder's are each not understood by one reader (R4 and R7). If both are counted the row would fail under that reading; if R4's is treated as the admin's own context (they know the agent they are registering, as the sixth recheck treated the same kind of question from M3), it passes. Neither item comes back in a second reader, so by the team's rule ("two readers is a finding, one is a hint") both are hints.

### Cold reads

**This recheck's readers, R1 to R12, and targeted readers T1 to T4:** fresh models started with the local `claude` command, each in a new empty working folder (random name, holding only `screen.png`) with a separate new empty home folder, standard input closed, the two extra-directory variables unset, no MCP servers (`--strict-mcp-config`), and the bar's four questions, nothing else. R9 and R10 got the four questions plus F41's acceptance question as a fifth. The T readers got one question each instead, written below. Answers were written outside the readers' folders under the reader's ID only; after the run each folder held only `screen.png`. They read this build (commit `11f89063`), from captures taken in this recheck.

**The builder's readers, N1 to N4:** given to this reviewer, read the build one small change back; printed as they came. What differs from this build: all four saw the redirect label as "Redirect URL, other agents only" (the builder's note names only N3 and N4, but N1 and N2's picture shows it too, behind the dialog). Everything else in their pictures matches this build.

**Reader R1: the page's first screen, a secret expired (`open`, not scrolled, 1440)**

1. **What is this page for?** It's a settings page for a deployment called "Acme Copilot." It links the deployment to the git repository where its knowledge, skills and tools are stored.

2. **What would you do first?** I'd click "Go to it" on the red banner. It says sign-ins are failing because a secret has expired, and nothing else matters much if nobody can sign in.

3. **What do you expect to happen after that?** I expect it to take me to an "App registrations" page where I can make a new secret and save it. Then sign-ins should work again. After that I'd come back here and click "Test connection" to check the repository still works.

4. **What don't I understand, or would skip?**
   - "Fills in the versions" isn't clear. I don't know which versions it means, and I can't see them anywhere on the page.
   - I'd skip the Knowledge folder and Skills folder fields. The page says to change them only for a repository someone else set up.
   - I'd leave the repository address alone. The warning says changing it can lose work.
   - I'm not sure what "open change requests" are.
   - The screenshot ends partway down. The text under Skills folder is cut off, so I can't see the rest of the page or whether there's a Save button.

**Reader R2: the page's first screen, a secret expires soon (`extended`, not scrolled, 1440)**

1. **What is this page for?** It's a settings page for a deployment. It connects the app to one git repository, which holds its knowledge, skills and tools.

2. **What would you do first?** I'd click "Test connection." The address and token are already filled in, so I want to check that they work. I might first click "Go to it" on the yellow warning, because a secret expiring in 12 days sounds urgent.

3. **What do you expect to happen after that?** I expect a success or error message. If it works, I expect the folder fields and the "versions" to fill in by themselves.

4. **What on this page do you not understand, or would you skip?**
   - I'm not sure what "fills in the versions" means. I can't see any versions field.
   - "Open change requests" isn't explained. I'm not sure what they are here.
   - I'd skip the folder fields. The text says to change them only for a repository someone else set up.
   - The yellow banner is about app registrations, not this repository. It feels out of place, and I'm not sure if it affects this page.
   - The help text under "Skills folder" is cut off at the bottom, so I couldn't read it.

**Reader R12: the page's first screen, a secret expired, at 375 (`open`, not scrolled)**

1. This page sets up where an app called Acme Copilot keeps its knowledge, skills and tools. They all live in one git repository.

2. I would click "Go to it" in the red banner first. It says sign-ins are failing because a secret expired, and that sounds more urgent than anything else on the page.

3. I expect it to take me to an "App registrations" page where I can make a new secret. Then I would come back here and click "Test connection" to check that the repository address and access token still work.

4. Things I don't understand or would skip:
   - "Looks for the folders below" and "fills in the versions." I can't see any folders or versions in the screenshot, so I don't know what these mean.
   - "The rest fills itself in" is vague. I'm not sure what the rest is.
   - I would skip the bold warning about changing the address, because I wouldn't touch a field that's already filled in.
   - I would skip the access token box too. It says "Saved," so there's nothing to do unless the test fails.

**Reader R3: the section, one secret expired, one expiring (`open`; the view "Go to it" lands on)**

1. **What is this page for?** It's a settings page for a shared knowledge space called "Acme Engineering" that AI agents connect to. It controls what agents are told when they connect. It also manages the app registrations that agents like Microsoft Copilot use to sign in. The top of the page is cut off, so I can't see the rest of it.

2. **What would you do first?** I'd click "Extend 1 year" on "Acme Copilot." Its secret expired 5 days ago, so sign-ins are failing for 14 people. It's the only thing in red, so it looks urgent.

3. **What do you expect to happen after that?** The red warning should go away and show a new expiry date about a year from now. Those 14 people should be able to sign in again. The page says extending keeps the same secret, so I expect I won't need to change anything in Copilot. After that, I'd probably extend "Acme Copilot (test)" too, since it expires in 12 days.

4. **What don't I understand, or would skip?**
   - I don't know what "Save and continue" saves. It sits above the agent section, so I can't tell if it covers my description or the registrations. Or does it cover something higher up that I can't see?
   - I don't know what "Mark as not registered" at the top means.
   - I'd skip the collapsed "Platform message." It's fixed, so I can't change it anyway.
   - I'd skip "New registration," because I don't need a new app.
   - I'm not sure what's hidden behind the "⋯" menus. They might hold risky actions like deleting a registration.
   - I'd leave the description alone, since it seems fine as it is.

**Reader R4: the same, a second reader (`open`)**

1. **What is this page for?** It's a settings page for a shared knowledge space called "Acme Engineering." It controls what AI agents are told when they connect. It also manages the app logins (client ID and secret) that agents like Microsoft Copilot use to sign in.

2. **What would you do first?** I'd click "Extend 1 year" on Acme Copilot. Its secret expired 5 days ago, so sign-ins are failing for 14 people. It's the only red item and the most urgent thing here.

3. **What do you expect to happen after that?** The red warning should go away and show a new date about a year out. The "1 secret expired" label at the top should disappear. Since extending keeps the same secret, I'd expect those 14 people to sign in again without changing anything. Next I'd probably extend Acme Copilot (test), since it expires in 12 days.

4. **What don't I understand, or would skip?**
   - It's unclear whether "Save and continue" also saves the description and the app registrations below it. That button sits above them, so I'm not sure if those changes save on their own.
   - "Mark as not registered" is cut off at the top, so I can't tell what it applies to.
   - I'd skip the "Platform message" dropdown, since I can't change it anyway.
   - I'd skip "New registration" because I don't need a new one. I also don't know where to find the "Redirect URL" for agents other than Copilot.
   - It's not clear what's behind the "⋯" menus. I'd guess delete or replace the secret, but I'd be careful clicking them.

**Reader R5: a registration form filled for another agent (`other`)**

1. **What is this page for?** It's a settings page for a shared knowledge space, here "Acme Engineering". On it you set the message AI agents get when they connect. You also manage the apps, like Microsoft Copilot, that sign in to it with a client ID and secret.

2. **What would you do first?** I'd click "Extend 1 year" on "Acme Copilot". Its secret expired 5 days ago, so sign-ins are failing. The red text marks it as the urgent problem.

3. **What do you expect to happen after that?** I expect the red warning to go away and a new expiry date to show, about a year from now. The page says extending keeps the same secret, so the 14 people using it should be able to sign in again without changing anything. Next I'd extend "Acme Copilot (test)", which expires in 12 days.

4. **What don't I understand, or would skip?**
   - "Save and continue" sits above the agent message and app registrations. I can't tell if it saves those sections too, or if changes there save on their own.
   - The "Mark as not registered" button at the top is cut off, so I don't know what it applies to.
   - The "…" menus could hold anything, like delete or rotate secret. Nothing tells you what's in them.
   - The "New registration" form is already filled in ("Helpdesk assistant (EU)"). That looks like someone's unfinished work, so I'd leave it alone and not click Register.
   - I'd skip the collapsed "Platform message" since it can't be changed.

**Reader R6: the secret dialog after Register (`reveal`)**

1. **What is this page for?** It's a settings page for connecting AI agents to a company knowledge base. I just registered an app called "Acme Copilot (EU)". The pop-up is giving me its secret key, and I can only see it this once.

2. **What would you do first?** I'd click the copy button next to the secret. Then I'd paste it somewhere safe, like a password manager or the Teams Developer Portal.

3. **What do you expect to happen after that?** I'd click "Done: I've saved it" and the pop-up would close. The new app would show up in the list above, probably marked "Not used yet". Then I'd go to the Teams Developer Portal and paste in the secret along with the other details.

4. **What do I not understand, or would skip?**
   - "Paste these too: Base URL, Client ID, endpoints, Scope" is hidden behind a small arrow. That's easy to miss, but I need those values too. I'd want them shown openly.
   - It says I can get the details "under ··· on its row", but I can't tell which row is mine. Several are named "Acme Copilot".
   - I don't know what "OAuth client registration" means. I'd skip it and just copy things.
   - I'd skip the "What agents are told" section and the platform message for now, since they don't relate to this task.
   - There's a "Save and continue" button at the top. I'm not sure if I need to click it after closing the pop-up, or if the app is already saved.

**Reader R7: the same, a second reader (`reveal`)**

1. **What is this page for?** It's a settings page for a company knowledge base that AI agents connect to. Right now a pop-up shows the secret key for a new app registration called "Acme Copilot (EU)". I need that key to connect Microsoft Teams Copilot.

2. **What would you do first?** I'd click the copy button next to the secret. Then I'd paste it somewhere safe, like a password manager or the Teams Developer Portal, because it says it's "shown only now."

3. **What do you expect to happen after that?** I'd open the "Paste these too" line to get the Base URL, Client ID, endpoints and Scope. I'd paste those into the Teams Developer Portal as well. Then I'd click "Done: I've saved it." I expect the pop-up to close and "Acme Copilot (EU)" to show in the list as "Not used yet."

4. **What do I not understand, or would skip?**
   - "Paste these too" is easy to miss. It's small and folded shut, but I need it to finish the setup. I'd likely click "Done" without opening it.
   - I'm not sure what "OAuth client registration" means for me as a user.
   - I don't know if the extra values (Client ID and so on) can be found again later. It says "Also under ··· on its row," but it's not clear the secret can't be.
   - I'd skip the background page for now: "What agents are told," the platform message, and the other registrations.
   - "Save and continue" at the top confuses me. Does closing this pop-up save things, or do I still need to click that too?

**Reader R8: the secret dialog with its closed row opened, the busiest state (`reveal-values`)**

1. **What is this page for?** It shows the login details for a new app called "Acme Copilot (EU)". I'm supposed to copy them into the Microsoft Teams Developer Portal so the Copilot can sign in. The secret is shown only once.

2. **What would you do first?** I'd click the copy button next to the client secret and paste it somewhere safe, like the Teams portal or a password manager.

3. **What do you expect to happen after that?** I'd copy the Base URL, Client ID, both endpoints and the Scope into the Teams portal too. Then I'd click "Done: I've saved it". The popup would close, and the new app would show up in the list behind it.

4. **What don't I understand, or would skip?**
   - "Token endpoint, also the Refresh endpoint" is confusing. Do I paste the same address into two fields?
   - "Scope: mcp" means nothing to me. I'd copy it without knowing what it does.
   - I'm not sure what "New secret in the ··· menu on its row" points to. Which row? The app list is hidden behind the popup.
   - The line "Paste these too…" is easy to miss. It reads like a caption, not a step.
   - I'd skip the Base URL. The Teams portal may not even ask for it.
   - I'd click "Done" quickly without checking that the secret actually saved. Nothing on the page confirms that it did.

**Reader R9: the dialog after New secret on an existing registration (`reveal-other`), with F41's question as a fifth**

1. **What is this page for?** It is an admin page for apps (agents) that sign in to a repository with OAuth. The pop-up says a new client secret was just made for "Helpdesk assistant". It asks you to save the secret now, because it is shown only this once.

2. **What would you do first?** I would click the copy button next to the secret. Then I would paste it into the Helpdesk assistant's OAuth settings, or at least into a password manager. Only then would I click "Done: I've saved it".

3. **What do you expect to happen after that?** The pop-up closes and the secret can't be seen again. Helpdesk assistant's row shows the secret now expires Dec 6, 2027. The page says "Sign-ins fail until it is there," so sign-ins keep failing until the new secret is in the agent's settings. After that they should work again.

4. **What do I not understand, or would skip?**
   - "Sign-ins fail until it is there" is not clear about timing. I can't tell if the 31 people who use it are blocked right now, or only once the old secret stops working.
   - The "Not changed: …" line is folded shut. I would skip it, since it says nothing changed.
   - "Also under ··· on its row" is vague. I think it means those values can be looked up later from the row's ··· menu.
   - I would skip everything behind the pop-up (the agent description, the other registrations, the new registration form). It has nothing to do with this step.

5. **Do you need to paste anything else besides the secret?** No. The page says Base URL, Client ID, endpoints and Scope are "Not changed." Only the client secret is new, so it is the only thing to paste.

**Reader R10: the same, a second reader (`reveal-other`), with F41's question as a fifth**

1. **What is this page for?** It's a settings page for apps (agents) that connect to a repository. A pop-up is showing a new client secret for "Helpdesk assistant", which has just been renewed. It now expires Dec 6, 2027.

2. **What would you do first?** I'd click the copy icon next to the secret. Then I'd paste it into the Helpdesk assistant's OAuth settings, or somewhere safe, before closing the pop-up.

3. **What do you expect to happen after that?** I'd click "Done: I've saved it" and the pop-up would close. I couldn't see the secret again after that, because it's "shown only now." Sign-ins to Helpdesk assistant would fail until the new secret is in the agent's settings. After that, its 31 users could sign in again.

4. **What don't you understand, or would skip?** The page behind the pop-up: "What agents are told," the platform message, the description box and the "New registration" form. None of that matters for this task. One thing I wasn't sure of: whether sign-ins are failing right now, or only will once the old secret stops working. The page doesn't say.

5. **Besides the secret, do you need to paste anything else?** No. The page says "Not changed: Base URL, Client ID, endpoints, Scope." Those are already set in the agent, so only the secret needs updating. If I needed them anyway, the page says they're under the ··· menu on the row.

**Reader R11: "Show setup values" (`values`)**

1. **What is this page for?** It shows the settings you need to connect an app called "Acme Copilot (test)" to Microsoft Teams. You copy these values into the OAuth client registration form in the Teams Developer Portal.

2. **What would you do first?** I would open the Teams Developer Portal in another tab. Then I would click the copy button next to each field, starting with Base URL, and paste each one into the matching field there.

3. **What do you expect to happen after that?** I expect to get stuck at the Client secret, because the page doesn't show it. Next I would click Done. Back on the main page I would click Save and continue, and the Teams app should then be able to sign people in.

4. **What do I not understand, or would skip?**
   - **The secret.** There is no box for it, only a note. It tells me to close this window and use "New secret" in the "⋯ menu on its row." I can't see a ⋯ menu anywhere, and the window covers the rows.
   - **Which row is mine.** The list behind the window has two entries called "Acme Copilot." One says "Secret expired" and the other has a yellow warning. I can't tell which one is "(test)."
   - **"Token endpoint, also the Refresh endpoint."** I'm guessing this means I paste the same URL into two fields, but I'm not sure.
   - **Scope "mcp."** I don't know what this means. I would just copy it without thinking about it.
   - **Order of steps.** It's unclear whether I need to click Save and continue before or after I do this.

**Reader T1: the dialog after New secret (`reveal-other`), one question: "Besides the client secret, do you need to paste anything else into the agent now? Why or why not, going only by what this page says?"**

No, only the client secret.

The dialog says the Base URL, Client ID, endpoints and Scope are "Not changed." So whatever the agent already has for those still works. Only the secret is new, and the page says sign-ins fail until you add it to the agent's OAuth settings.

If you ever need those other values again, the page says they're under the ··· menu on the Helpdesk assistant row.

**Reader T2: the same question, a second reader (`reveal-other`)**

No, only the client secret.

The dialog says "Not changed: Base URL, Client ID, endpoints, Scope." The agent should already have those from before. The Helpdesk assistant row shows 31 people signing in with it, last used 5 minutes ago, so it was already set up.

The only new value is the client secret. The dialog says sign-ins will fail until the agent has it. If you ever need the other values again, they are under the ⋯ menu on that row.

**Reader T3: the secret dialog after Register (`reveal`), one question: "Where would you paste the secret shown in the pop-up, and how would you get there, going only by what this page says?"**

You'd paste it into the **Teams Developer Portal**, in its **OAuth client registration** section. The pop-up names both.

To get there, go to **dev.teams.microsoft.com**, which the pop-up gives, then find OAuth client registration.

The page doesn't explain how to get from the portal's front page to that section. It gives no menu path, no buttons to click and no sign-in steps. Past the address and the section name, I'd be guessing.

The pop-up also says to paste in the Base URL, Client ID, endpoints and Scope as well. You can find those under the "⋯" menu on the app's row. Copy the secret with the copy button next to it before you click "Done: I've saved it", because it's shown only this once. If you lose it, use "New secret" in that same "⋯" menu.

**Reader T4: the section (`open`), one question: "In the 'New registration' form, would you fill in the Redirect URL when registering a Copilot? And for an agent that is not Copilot, where would you get the value? Answer going only by what this page says."**

No. For a Copilot you would leave it blank, because the field label says "Redirect URL, not needed for Copilot."

For an agent that isn't Copilot, you get the value from that agent's own settings. The placeholder text in the box says "From the agent's settings."

The page doesn't say exactly where in those settings to look. It also doesn't clearly say the field is required for other agents. It only says Copilot doesn't need it.

**The builder's readers, N1 to N4, as they came** (headings as given; the answers are word for word):

**Reader N1: the dialog after New secret (`reveal-other`)**

1. It is an admin settings page for agents that connect from outside. You set what agents are told and manage app registrations (OAuth clients). A dialog is open because a new client secret was just made for "Helpdesk assistant". It is shown only this once.

2. I would click the copy icon next to the secret. Then I would paste it into the client secret field in the Helpdesk assistant's OAuth settings, save it there, and click "Done: I've saved it".

3. The dialog closes and the secret can't be seen again. The Helpdesk assistant row stays, with the secret expiring Dec 6, 2027. Sign-ins through the Helpdesk assistant should work again once the agent has the new secret. If I lose it, I make another one with "New secret" in the row's ... menu.

4. These parts are unclear to me:
- "Sign-ins fail until it is there" worries me. The row says 31 people use it, last used 5 minutes ago. I can't tell if the old secret has already stopped working for all of them or only for new sign-ins.
- I would skip the collapsed "Not changed: Base URL, Client ID, endpoints, Scope" line, because it says nothing changed.
- I don't know how "Extend 1 year" differs from "New secret".
- I don't know which agents count as "other agents" for the Redirect URL.
- I don't know why there are two "Acme Copilot" rows.
- I would ignore the background: "What agents are told", the platform message, "Save and continue", and the expired Acme Copilot row.

5. (Besides the secret, do you have to paste anything else into the agent now?) No. The dialog says Base URL, Client ID, endpoints and Scope are not changed, so the agent only needs the new secret. If I ever needed those values, they are under ... on the row.

**Reader N2: the dialog after New secret (`reveal-other`), the targeted question only**

(Besides the secret, do you have to paste anything else into the agent now? Say why you think so.)

No. Only the secret needs pasting into the agent now.

Why I think so:
- The dialog's title is "Save the secret for Helpdesk assistant now". It talks only about the secret.
- Below the secret, a collapsed line says "Not changed: Base URL, Client ID, endpoints, Scope." Those are the other OAuth settings. Because they did not change, the values already in the agent should still work.
- The same line says they are "Also under ··· on its row". So if I ever need them, I can find them later. Nothing else has to be copied before this dialog closes.
- The text says "Sign-ins fail until it is there". "It" means the secret, so the secret is the only missing piece.
- The field is labelled "Client secret, shown only now". The secret is the only value I can't get back later, except by making a new one.

One small doubt: the "Not changed" line is collapsed and in small grey text, so a quick reader could miss it.

**Reader N3: the secret dialog after Register (`reveal`)**

1. It is a settings page for a tool that outside AI agents connect to. In the background you set the text agents get at the start of a session, and you manage "app registrations", the apps people sign in with. The pop-up has just made a new client secret for an app called "Acme Copilot (EU)". It is shown once, so I can copy it into Microsoft's Teams Developer Portal.

2. I would click the copy icon next to the secret and paste it somewhere safe, or straight into the Teams Developer Portal. Then I would open "Paste these too" to get the Base URL, Client ID, endpoints and Scope.

3. I would click "Done: I've saved it". I expect the pop-up to close and the secret never to show again. The new "Acme Copilot (EU)" row should then appear in the list as "Not used yet". After I set it up in Teams, people could sign in with it, and the row would show how many people use it and when it was last used.

4. What I don't understand or would skip:
- "Paste these too" is folded shut, so it looks optional. I might click Done without opening it. It is not clear whether I need those values now or can get them later from the "..." menu.
- I am told to use the Teams Developer Portal, but not which fields there take these values.
- There are three rows all starting "Acme Copilot", cut off behind the pop-up. I can't tell which one is the EU one or how they differ.
- One row says "Secret expired" and still lists 14 people. I don't know if that is urgent, or whether to use "Extend 1 year" or "New secret" to fix it.
- In the "New registration" form, "Redirect URL, other agents only" is unclear. Other than which agents?
- I would skip the "What agents are told" section and the "Platform message" for this task. It looks unrelated to setting up the secret.

**Reader N4: the section, one secret expired, one expiring (`open`)**

1. This is a settings page for agents that connect to a knowledge base. The top part sets the text every agent gets at the start of a session. The bottom part manages app sign-ins (client ID and secret) for agents like Microsoft Copilot, and shows when each secret runs out.

2. I would click "Extend 1 year" on Acme Copilot. Its secret ran out 5 days ago, sign-ins fail, and 14 people use it. The red "1 secret expired" at the top points there too.

3. I expect Acme Copilot's secret to be good for another year without changing, so the 14 people can sign in again and nothing needs updating in Copilot. The red warnings should go away. After that I would probably extend "Acme Copilot (test)" as well, since it runs out in 12 days.

4. - I don't know what the "..." menus hold. I'd guess delete, or maybe making a new secret.
- Helpdesk assistant has no Extend button. I can't tell if that's because its secret is far from running out or because it can't be extended.
- "Redirect URL, other agents only" is unclear. I don't know which agents count as "other," or where I'd find that URL. I'd leave it empty for a Copilot app.
- I don't know what the collapsed "Platform message" says, and it doesn't seem to matter for fixing the sign-ins. I'd skip it and the description box.
- The page doesn't say how long an extension lasts if I click again later, or whether I can see or copy the secret here.

**How the answers compare with the task map.** Purpose and first action match for every reader, so row 1 passes. Two readers of the red first screen (R1, R12) took "Acme Copilot" for the deployment's own name; both still take "Go to it" first and expect to fix a secret. R2 (amber) would test the repository first and might take "Go to it" first; the amber line is a warning for later, and the task map allows "now or later".

For row 5, counted inside the task area only (the line, the section, or the open dialog) and only what was not understood. Not counted, as in the earlier rechecks: a closed menu the reader would skip; the page behind a dialog, including which row behind it is which; context the admin has from their own click (that New secret stopped the old one: its confirm says "The current one stops working now"); what a button shows when pressed; the existing page outside the section; values the admin typed or sample data; a right guess. Kept apart: the owner's decided designs (Microsoft's labels, "Teams Developer Portal, OAuth client registration" among them, the five values, the closed row holding them) and the place.

| Reader | State | Not understood, the builder's | Decided design or place | Not counted |
| --- | --- | --- | --- | --- |
| R1 | first screen, red, 1440 | 0 | 0 | The form (versions, change requests, cut help). "Acme Copilot" read as the deployment (data in the decided line) |
| R2 | first screen, amber, 1440 | 0 | 1, decided: the line's place ("feels out of place") | The form |
| R12 | first screen, red, 375 | 0 | 0 | The form. "Acme Copilot" read as the app (data) |
| R3 | `open` | 0 | 1, place: "Save and continue" | Mark as not registered, platform message, menus, description |
| R4 | `open` | 1, borderline: where another agent keeps its redirect URL (the admin's own context by the sixth recheck's rule; counted here to be strict) | 1, place | Mark as not registered, platform message, menus |
| R5 | `other` | 0 | 1, place | Filled form (sample), menus, existing page |
| R6 | `reveal` | 0 | 2, decided: "OAuth client registration"; the closed row "easy to miss" (read right) | Which row behind is mine (behind). "Save and continue" (place) |
| R7 | `reveal` | 1: doubts that "Also under ⋯ on its row" means the values can be found again | 2, decided: "OAuth client registration"; closed row easy to miss | Behind. "Save and continue" (place) |
| R8 | `reveal-values` | 0 | 4, decided: token and refresh label, Scope, Base URL, closed row's summary | Which row (behind). No "Copied" shown (on the click) |
| R9 | `reveal-other` | 0. "Also under ⋯" called vague, then read right | 0 | Timing of the old secret (own click). Skips "Not changed" (the row doing its job) |
| R10 | `reveal-other` | 0 | 0 | Timing of the old secret (own click). Behind |
| R11 | `values` | 0 | 2, decided: token label, Scope | Cannot see the ⋯ menu or which row (behind; the note says "Close this and use ..."). "Save and continue" (place) |
| N1 | `reveal-other`, older label behind | 0 | 0 | Timing (own click); "other agents" label (behind, and changed since); Extend against New secret (behind) |
| N3 | `reveal`, older label behind | 0 | 2, decided: closed row; which portal fields take the values (Microsoft's labels) | Which row (behind). "Other than which agents?" (behind, changed since) |
| N4 | `open`, older label | 1: which agents are "other", where to find the URL (the label changed since: "not needed for Copilot") | 0 | Menus. Helpdesk has no Extend (guessed right) |

No reader lists more than one of the builder's items, so row 5 passes. F41's question: R9, R10, T1, T2 (and the builder's N1, N2) all answer "only the secret". F43: no reader of `reveal` or `reveal-values` asks where the portal is (R6, R7, R8); T3 gives the address. F32: R3 and R5 do not list the redirect field; R4 asks where another agent keeps the value; T4 reads the label right. Hints, no finding: R7 doubts "Also under ⋯ on its row" and R9 calls it vague and reads it right (earlier W7 and M2 called it dense, then read it right); three readers of dialogs (R6, R8, R11) cannot tell which row behind the dialog is theirs, because the dialog covers the names. The question that comes back most outside the area is still what "Save and continue" saves (R3, R4, R5, R6, R7, R11): the place. It is a proxy for a first-time reader, not a user test.

**The best version.** Repairs, not a redesign, and the repairs are done. The shape is right and built: the line on the first screen while a secret needs the admin; the section with the list first and the add form last; the secret dialog with one thing to copy and the rest in a closed row; "Show setup values" from the row's menu.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `11f89063`, on version 0.44.0. The mock page `mock-app-reg.html?s=<state>` on the dev server that was already running (not restarted). The page is the product's real Deployment page on a stubbed `fetch`; the section is mounted through the page's `deploymentPanel` slot; the line is placed by the mock through a portal at the top of the page's content and is treated as part of the page.
- **What changed since the sixth recheck** (read in `git diff 3c59ae4b 11f89063 -- packages apps`, one file, `AppRegistrationsSection.tsx`, 15 lines in, 7 out): the secret dialog for Copilot names the place as "Teams Developer Portal (dev.teams.microsoft.com), OAuth client registration" in plain text (F43); "is there" is joined by a no-break space (F42); after New secret the closed row reads "Not changed: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row" and the Helpdesk row behind shows an expiry a year from today (F41); the redirect label reads "Redirect URL, not needed for Copilot" (F32).
- **What did not change:** of the 85 captures that have a twin in the sixth recheck's folder, 17 are pixel for pixel identical (the first screens, `today`, and `values` at 375, where the label is off screen). The other 68 differ only where the words changed: the 126 by 12 px box at the end of the redirect label (all section states), and the boxes of the secret dialogs and of the Helpdesk row behind `reveal-other`.
- **States, all 20:** `today`, `open`, `open-no-expiry`, `long`, `other`, `menu`, `extending`, `extend-failed`, `extended`, `confirm-secret`, `confirm-remove`, `values`, `registering`, `register-failed`, `reveal`, `reveal-values`, `reveal-other`, `registered`, `empty`, `error`, each scrolled to the section. Also the first screen as it opens for every state where the line could differ (`first-*`), the tall pages, "Go to it" by mouse and keyboard (Enter and Space, red and amber, then Tab and Shift+Tab), Register enabling, both fields typed and read back, Escape on every dialog, Tab inside the dialog after New secret, the closed row after New secret opened by a click, a browser that refuses the clipboard, the add form's labels, every dialog help line on its own, first focus in every dialog, and text scans.
- **Widths:** 1440, 700 and 375, device scale 1, viewport height 900.
- **Task area for the budgets:** `[data-testid="app-registrations-row"]`; with a dialog open, the dialog; for the first screen, `[data-testid="app-registrations-notice"]`.
- **What is real and what is not:** the section is static. Each `?s=` value is one state; its buttons do nothing. "Go to it" works and was driven. The name and redirect fields respond (typed and read back). The closed row in the secret dialog opens on a click. The two confirms close on Escape; the secret dialog and "Show setup values" do not (the first by design, the second because the mock gives it no close handler). A refused copy was simulated by withholding the clipboard permission.
- **Who audited:** a fresh reviewer who did not build the screen and did not write the earlier audits. Read: the sixth recheck, `STATUS.md`, the builder's cold reads N1 to N4, the code of the section, the mock entry and the Deployment page's admin branch. Every capture in this folder was taken by this reviewer.
- **Files:** `plan.json` retakes every state scrolled to the section; `plan-page.json` the first screens and the tall pages (both copied from the sixth recheck, with the redirect field found by its new label). `check-behaviour.mjs`, `check-geometry.mjs` and `check-lines.mjs` are the sixth recheck's, copied with their output path changed. `check-words.mjs` is the sixth recheck's with its output path changed, the closed row after New secret found by its new words, and the scan counting the portal's address and links in the dialog. `check-extra.mjs` is new: the closed row after New secret opened by a click, both fields typed and read back, Tab inside the dialog. They wrote `measures/behaviour.json`, `geometry.json`, `words.json`, `lines.json` and `extra.json`. `annotate-spec.json` draws the marked pictures. Run with Node where `playwright` resolves.

## 3. Status per finding

Status words: fixed and verified; fixed but unverified; fixed but the fix broke something (the new finding named); partly fixed; open; decided by the owner; out of scope; no longer applies.

| ID | Priority | Status now | Acceptance check, as written | Result this round |
| --- | --- | --- | --- | --- |
| F01 | P1 | Fixed and verified | `area.toCopy` is 1 when the secret dialog opens; focus opens on "Copy client secret"; a reader says all but the secret can be got again | 1 to copy in `reveal` and `reveal-other` at three widths. Focus on "Copy client secret" in all three secret dialogs at three widths (`lines.json`). T1, T2, T3 say the other values are under the row's ⋯ menu |
| F02 | P2 | Fixed and verified | First registration above the name field and within 16px of the hint; in `error` the banner is first under the hint | 16px under the hint at three widths; in `error` the banner 16px under the hint (`geometry.json`) |
| F03 | P2 | No longer applies | | The switch is gone |
| F04 | P2 | Fixed and verified | A reader of `extended` answers "no" to changing anything in Copilot; a reader of `open` no longer asks | R3, R4, R5: nothing to change, "extending keeps the same secret". Words unchanged |
| F05 | P2 | Fixed and verified | No sideways scroll at 375; the name ends before the Extend button at 1440 and 700 | 789 and 801 (1440); 463 and 475 (700); no overflow at 375 |
| F06 | P2 | Fixed and verified | `lowContrast` holds no "Secret expires…" and no "expires soon" | Only the "⋯" glyph (F12) and the page's own "WHAT AGENTS ARE TOLD" |
| F07 | P3 | Fixed and verified | Register disabled in `open`, enabled once a name is typed | Driven at three widths |
| F08 | P3 | Fixed and verified | Three icons in one line; the last item names what it removes | Icons on x 752 (1440); "Remove registration…"; opens 5px under its button, inside the window at three widths |
| F09 | P3 | Fixed and verified | No reader of `open` asks what the count means | No reader asks (R3, R4, R5) |
| F10 | P3 | No longer applies as written | Dates in one style | All from the product's formatter |
| F11 | P2 | Fixed and verified | Each state opens by URL at three widths | 60 captures, 0 failed |
| F12 | P3 | Out of scope: the product's shared more-button | `lowContrast` lists no "⋯" | Still 2.61 to 1 |
| F13 | P3 | No longer applies | | No segmented control |
| F14 | P2 | No longer applies | | External agent access is unchanged from 0.44.0 |
| F15 | P3 | Out of scope: the product's shared closed row | `smallTargets` empty in the dialog | Still listed: the closed row, 18px tall |
| F16 | P1 when raised | Decided by the owner | | 5 to copy in `values`, 6 in `reveal-values` and in the closed row after New secret when opened. Not counted |
| F17 | P1 when raised | Fixed and verified | The hint says where the secret goes; a reader of `reveal` does not ask | R6, R7, R8 name the Teams Developer Portal; none asks where it is |
| F18 | P3 | Fixed and verified | In `extend-failed` the list starts where it does in `open`; the failure inside the first registration | Rows at 106, 180, 254 below the section top in both at 1440 and 700 |
| F19 | P3 | Fixed and verified | In `extended` the second Extend sits where it does in `open` | 202px below the section top in `open`, `extending` and `extended` at 1440 and 700; 339, 339, 340 at 375 |
| F20 | P3 | Fixed and verified | In `long` at 375 both names show two lines, no sideways scroll | Two lines, then cut, whole name in the title (pixel for pixel the sixth recheck's) |
| F21 | P2 when raised | Decided by the owner and built as decided | | R8 asks whether Teams has a Base URL field: Microsoft's own label, decided |
| F22 | P1 when raised | Fixed and verified, both halves | A reader of `values` does not ask where the secret is; a reader of `reveal` says what to do if it is lost | R11 reads the note (close, then New secret in the row's ⋯ menu); T3 repeats "If you lose it, use New secret in that same ⋯ menu" |
| F23 | P2 | Fixed and verified (words unchanged) | The failure line ends in a next step; the list holds | "... Try again"; rows hold |
| F24 | P3 | Judged to hold | | Section hint 36px at 1440 and 700, one sentence per line |
| F25 | P3 | Fixed and verified | No "·"; one of "users" and "people" | No "·" in any state (scan); "people" throughout |
| F26 | P3 | Out of scope: the product's shared dialog | | The title still moves from y 326 to 149 when the closed row opens (1440) |
| F27 | P1 when raised | Fixed and verified | | No switch, no reader lists it |
| F28 | P1 when raised | Fixed and verified | | "14 people sign in with it"; no reader lists it |
| F29 | P2 | Fixed and verified | Focus at open reads "Copy client secret" in `reveal` and `reveal-values` at three widths | Passed, and in `reveal-other`. The address added for F43 is plain text and takes no focus (0 links in the dialog) |
| F30 | P3 | Fixed and verified | | No "·"; the second Extend holds its place |
| F31 | P2 | Fixed and verified | At 1440, 700 and 375: Tab once, Enter, Tab. Focus on the first "Extend 1 year"; the scroll position is the one the jump left. Under reduced motion the position is final within one frame | Passed at three widths: focus on "Extend 1 year" at (801, 529), (475, 528), (71, 363); scroll held at 2490, 2523, 3402. Space works the same. Reduced motion: final at once |
| F32 | P2 | **Fixed and verified** | Both fields carry a visible name that stays when filled; a fresh reader of `open` and one of `other` do not list the redirect URL | Labels stay when filled (typed and read back at 1440 and 375). R3 (`open`) and R5 (`other`) do not list it. A second reader of `open` (R4) asks where another agent keeps the value; the placeholder says "From the agent's settings", as exact as the page can be for an agent it does not know. T4 reads the label right: blank for Copilot, the value from the other agent's settings |
| F33 | P3 | Fixed and verified | The text of `reveal-other` holds no "portal"; `reveal` names the Teams Developer Portal once | Scan: 0 in `reveal-other`, 1 in `reveal` |
| F34 | P3 | Fixed and verified | A fresh reader of `reveal` repeats what to do if the secret is lost after one reading | T3 repeats it |
| F35 | P3 | Fixed and verified | In `extended` at 375 the line's last line holds more than one word | "12 days, then sign‑ins fail." |
| F36 | P1 by the bar's rule when raised | Fixed and verified | Fresh readers of `reveal` and `reveal-values` do not list the place and say which page; the hint at most two lines at 1440 and 700, no word alone | R6, R7, R8 say which page; none asks where. Two lines at 1440 and 700; at 375 the first line takes three lines, each a phrase, last line "OAuth client registration." |
| F37 | P1 by the bar's rule when raised | Fixed and verified for where | Q2-style reader names the ⋯ menu on the row; readers do not list the row; one line at 1440 and 700 | T1, T2, T3 name the menu on the row. R6 and R7 list the row as easy to miss (the decided closed row). R7 doubts what "Also under" means: one reader, a hint. One line at 1440 and 700 |
| F38 | P2 | Fixed and verified | Fresh readers of `values` name the ⋯ menu on the row or do not list it; the note's last line holds more than one word | R11 reads the note right and cannot see the row behind the dialog (behind, not counted). Last line "on its row." at 1440 and 700 |
| F39 | P3 | Fixed and verified | The group label differs from the field labels and sits closer to them than to the list | 12.5 medium ink against 11.5 regular muted; 8px over the field labels, 16px under the list (`words.json`) |
| F40 | P3 | Fixed and verified | A fresh reader of `first-extended` says what happens when the secret runs out and does not list the line | The amber line still ends "then sign‑ins fail" (pixel for pixel). R2 calls it urgent and lists it only as "out of place" on this page: the decided line, not what happens |
| F41 | P2 | **Fixed and verified** | Two fresh readers of `reveal-other` asked Q3's question answer that only the secret goes into the agent; fresh readers of `reveal-other` with the four questions do not list the row | T1 and T2: "No, only the client secret." R9 and R10, asked it as a fifth question: "No". R9 and R10 do not list the row (R9 would skip it "since it says nothing changed": the row doing its job). The row behind shows the new expiry, Dec 6, 2027 ([before and after](annotated/pair-f41-reveal-other-1440.png)) |
| F42 | P3 | **Fixed and verified** | In `reveal-other` at 375 the first hint line's last line holds more than one word (`check-lines.mjs`) | Last line "is there." ([before and after](annotated/pair-f42-reveal-other-375.png)) |
| F43 | P3 | **Fixed and verified** | Two fresh readers of `reveal` or `reveal-values` do not ask where the portal is; focus still opens on "Copy client secret"; the line is one line at 1440 and 700 with no word alone at 375 | R6, R7, R8 do not ask; T3 gives the address. Focus on Copy at three widths. One line at 1440 and 700; at 375 three lines, "For Teams Developer Portal" / "(dev.teams.microsoft.com)," / "OAuth client registration.", no word cut off from its phrase ([before and after](annotated/pair-f43-reveal-1440.png)) |

No new findings. The last ID stays F43.

## 4. The three most important conclusions

### 4.1 The four repairs did what their checks asked, and nothing else moved

F41, F42, F43 and F32 each pass their acceptance check as written, by measurement and in fresh reads. The rest of the screen is pixel for pixel the build the sixth recheck passed, so its measured results (keyboard, layout, contrast, focus, positions) carry over and were rerun anyway.

### 4.2 After New secret the dialog now fits its moment

Four fresh readers asked whether to paste anything besides the secret all said only the secret, and two of them gave the reason the page gives ("Not changed"). The list behind shows the new expiry, so nobody asks why a secret valid until 2027 was replaced.

### 4.3 What is left is a hint, not a fix

One reader of `reveal` doubted that "Also under ⋯ on its row" means the values can be found again; three others in this round read it right. One reader of `open` asked where another agent keeps its redirect URL, which the admin registering that agent knows. Neither comes back in a second reader.

## 5. Task map

The earlier task maps stand for the section's own states. These rows are the ones this round touched.

| Surface / state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Deployment as it opens, secret expired (`first-open`) | Admin | Learn that a secret expired, get there | The red line | "Go to it" (mouse or keyboard) | The section in view, focus on its heading | The setup form | None |
| After "Go to it" (`open`) | Admin | Get sign-ins working again | The form's "Save and continue" at 1440 and 700 (the place), then the red line in the section | "Extend 1 year", one Tab away | `extended` | What agents are told | None the builder owns |
| Section, add form (`open`, `other`) | Admin | Register an agent | The name field | Register | The secret dialog | The list | None |
| Secret dialog after Register (`reveal`, `reveal-values`) | Admin | Save the secret and paste the values | The secret | Copy, then "Done: I've saved it" | `registered` | The closed row | None |
| Secret dialog after New secret (`reveal-other`) | Admin | Put the new secret in the agent | The secret | Copy, then Done | Sign-ins work again | The closed row, "Not changed" | None |
| Show setup values (`values`) | Admin | Paste the values into the portal | The values | Copy each, Done | None | The hint | None |

## 6. New findings

None. Numbering would start at F44.

## 7. The look: colour, spacing, type, separation

![The first screen at 1440, blurred](annotated/squint-first-open-1440.png)

On the first screen the eye lands on the page title and then the red band, the only colour on the screen: the task map's first focus.

![The view after "Go to it" at 1440, blurred](annotated/squint-open-1440.png)

After the jump, at 1440 and 700, the eye lands first on the form's blue "Save and continue" above the section, then on the section's title, its red status and the expired registration's red line. The blue button follows from the decided place, as in every recheck since the move.

![The secret dialog after Register, blurred](annotated/squint-reveal-1440.png)

In the secret dialogs the eye goes to the blue "Done: I've saved it" and the secret's field; the hint lines and the closed row are the faintest text, as help should be ([after New secret](annotated/squint-reveal-other-1440.png)). The address made the first hint line longer (one line, about 480 of 542px) without changing its weight.

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale; with a dialog open most of the picture is the scrim, "other"):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `first-today` | 44.0% | 54.8% | 0.0% | none |
| `first-open` | 41.6% | 57.1% | 0.0% | red 0.04 (the line's text) |
| `first-extended` | 41.6% | 57.0% | 0.0% | none counted; the amber band is pale |
| `open` (the view after the jump) | 49.5% | 48.7% | 0.4% | blue 0.37 (Save and continue), red 0.02, amber dot |
| `other` | 49.3% | 48.7% | 0.4% | blue 0.37, red 0.02, amber dot |
| `reveal` | 8.5% | 2.8% | 0.7% | blue 0.68 (Done) |
| `reveal-other` | 8.6% | 2.7% | 0.7% | blue 0.65 (Done) |
| `values` | 15.9% | 9.8% | 0.3% | blue 0.29 (the scrimmed Save and continue) |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Red | A secret expired (the line, the status, the row), a load or an action failed, a destructive item | One meaning: a problem or a loss |
| Amber | The line's band and the dot before "expires soon" | One meaning: runs out soon |
| Green | "Extended to ..., nothing to change in the agent" | One meaning: it worked |
| Blue | The form's "Save and continue"; the secret dialog's "Done" | The main action; two owners in one view after the jump (the place) |
| Ink | Names, the section title, "New registration" | Text that names a thing |
| Grey `#73706a` | Hints, meta, field labels, placeholders, the new address | Passes contrast |
| Faint grey `#a3a099` | The more-button glyph; the page's "WHAT AGENTS ARE TOLD" | 2.61 to 1 (F12, shared; the label is the existing page) |

What to change: nothing in colour.

**Spacing by relationship** (read from the boxes at 1440; unchanged from the sixth recheck):

| Relationship | Expected | In use | On the page's own cards |
| --- | --- | --- | --- |
| Title row to the line; the line to the first card | the page's own | 33; 32 | 40 between cards |
| Inside one registration (name, state, facts) | 4 to 8 | 0 to 2, the lines touch | About 4, label to field |
| Hint to list; list to "New registration" | 8 to 16 | 16; 16 | Blurb to first field 24 |
| "New registration" to field labels; field label to field | 4 to 8 | 8; 3 | Label to field about 4 |
| Padding of the card | 24 | 24 | 24 |

**Type:** the line: 13.5 (the product's banner text) and 11.5 (its tiny button). The section: 15 semibold (title), 13 medium (names, Register), 12.5 (hint, buttons, field text, and "New registration" in medium ink), 11.5 (state and facts lines, field labels), 14 (only the "⋯" glyph), 13.5 (only the failure banners). The secret dialogs: 13, 12.5, 11.5. The smallest text a reader must read is 11.5 in the muted colour, which passes. Change: none.

**Separation.** The line is one tinted band with no border. The section is one card with an outlined list, dividers and outlined controls: 6 bordered boxes in `open`. The section adds no shadow to the page.

**Proportion.** On the first screen the line takes 49px of 900 at 1440 (5%), 80 at 375. After the jump the section takes 451px of 900 at 1440 and 700 and 700 of 900 at 375, all of it in view.

## 8. Craft

- **Lines:** fine. The line's edges match the form's cards (313 to 985 at 1440). Both Extend buttons on x 801; more-buttons on one line; menu icons on x 752; field labels on the fields' left edges.
- **Matching sizes:** fine. Name field, redirect field and Register 36 high and bottom-aligned; Extend 28 and more-button 28; "Go to it" 61 by 25.
- **Menus:** fine. Every item has an icon; the destructive one names what it removes; it opens 5px under its button, inside the window at three widths.
- **Nothing left behind:** the confirms close on Escape. The menu is static (not reached). "Show setup values" stays open on Escape in the mock (no close handler); not judged.
- **Words at the edges:** fine. Every dialog line ends with more than one word at every width (`lines.json`): "is there." (F42), "OAuth client registration.", "on its row.". At 375 the place in the dialog after Register breaks into three phrases: name, address, page.
- **Hover and focus:** one ring per Tab stop. Inside the dialog after New secret, Tab cycles Copy, the closed row, Done, and back to Copy, never leaving the dialog.
- **Reachable without scrolling:** from the first screen, one click or one key. Inside the section, yes at every width. In `reveal-values` at 375 "Done" is in view.

**Measured, no finding:**

- No sideways scroll and no cut text in any state at any width, the line included (60 state captures, 36 page captures).
- No em dash or en dash, and no "·", in any text of the line, the section or its dialogs, in any state (scanned).
- The secret dialogs hold no link (0 `a` elements); the address is text. "Show setup values" keeps its one link to the portal: different on purpose, so the secret dialog's first focus belongs to Copy.
- No control without an accessible name. No control under 24px in the section or the line; in the secret dialogs the closed row is 18px tall (F15).
- The closed row after New secret opens on a click and shows the five values with a copy button each (6 to copy with the secret): the decided values, a state the reader opened on purpose ([picture](screenshots/x-reveal-other-opened-1440.png)).
- The line shows only while a secret has expired or expires soon. The first screens of `empty`, `error` and `open-no-expiry` are pixel for pixel today's; those of `extend-failed` and `registered` are `open`'s (the copies were removed).
- The keyboard jump lands on exactly the view the plan's own scroll reaches, at all three widths (pixel for pixel; the copies were removed).
- A refused copy says "Your browser did not allow copying. The text is selected: press ⌘C or Ctrl+C." with the secret selected, still there after 2.9 seconds ([picture](screenshots/x-reveal-copy-refused-1440.png)).

## 9. What our principles lack

The earlier tables stand. Nothing new this round. One line worth adding to the audit skill's recheck guidance, from how this round went: when the builder's change is small, compare every capture pixel for pixel with the last recheck's; the unchanged ones then carry their measured results with proof, and the review can spend its time on the changed parts and the cold reads.

## 10. What to try with real people

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "People say Copilot stopped signing them in this morning. Fix it." (from the app's home, keyboard only) | Do they use the line? Where is focus after "Go to it"? |
| "Register a Copilot for the EU tenant and finish its setup in Microsoft's portal." | Do they open the closed row before Done? Do they reach the portal from the address? |
| "The helpdesk agent's secret leaked. Replace it." | After New secret, do they paste only the secret? How long are sign-ins down? |
| "Register a helpdesk agent that is not Copilot." | Do they fill the redirect field, and do they know where their agent shows that value? |

The audit cannot answer these. It names them.

## 11. Ranked work

**Pass 1, structure:** none.

**Pass 2, truth:** none.

**Pass 3, words:** none needed. Two hints, if the builder wants one more small round (not needed for the verdict): "Also under ⋯ on its row" could say outright that the values can be shown again (one reader doubted it); the redirect placeholder could name where agents usually show the value (one reader asked).

**Pass 4, craft:** none.

**Outside the mock, report only:** F12, F15, F26.

## 12. Decisions for the owner

**Decided, and not counted against any row:** the place (the Deployment page, after "What agents are told", admins only); the line at the top, only while a secret has expired or expires soon, naming the registration, with "Go to it"; the five setup values with one copy button each, in the order and with the labels of Microsoft's form (Teams Developer Portal, OAuth client registration) (F16, F21), held in "Show setup values" and in the secret dialog's closed row; the name "App registrations"; expiry of one year with "Extend 1 year". Things that follow only from the place, such as the form's "Save and continue" in view after the jump, are not counted.

**For the record, not counted, no action asked:**
- Two readers of the secret dialog (R6, R7) do not know what "OAuth client registration" means. It is Microsoft's name for its page, inside the decision.
- Readers of the secret dialogs again say the closed row is easy to miss (R6, R7, R8); each also read what it holds. The closed row is part of the decision on F16.
- Six readers ask what "Save and continue" saves, as in every recheck since the move. Nobody would press it instead of "Extend 1 year".
- R2 says the amber line "feels out of place" on a page about the repository. It follows from the decided line.

**Still open and the owner's, not a finding:** which existing clients the list shows. No reader raised it.

No decision is needed for the verdict.

## 13. Limits

- This is an expert inspection of a mock. It is not a user test.
- The mock is static. Not reached, and so not passed: that the clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…", "Remove registration…" and Retry; the page after a removal; whether the green line stays; whether the line updates the moment a secret is extended; Undo; where focus goes when the menu or a dialog closes after a real click; Escape and arrow keys in the menu; Escape in "Show setup values"; a highlight left behind after the menu closes. The mock now shows a new secret starting a new year of expiry (the Helpdesk row behind `reveal-other`); whether the server does that was not read. "Go to it" is the one action that works, and it was driven by mouse, Enter and Space.
- Rows 6 and 8 are passed on what the drawn states say and measure, a judgment from pictures. Row 5's verdict rests on cold reads, a proxy for first-time readers, counted per reader as the earlier rechecks did (section 1 says what the other count would give). Which reader items count as the builder's, the owner's or not at all is a judgment, made by the rules the earlier rechecks wrote down and printed per reader.
- Cold reads R1 to R12 and T1 to T4 were run by this reviewer with fresh models (the local `claude` command, new empty home folder, new empty working folder holding only the picture, standard input closed, no instructions file, no MCP servers). N1 to N4 were run by the builder before this recheck and are used as raw evidence; their pictures show an older redirect label. Nobody read `extended`, `extend-failed`, `menu`, the confirms or `registered` in this build; they are pixel for pixel the sixth recheck's, apart from the redirect label.
- The fact behind "Extending keeps the same secret" was not read again; the words are unchanged and the third and fourth rechecks read it in the sign-in library's code.
- The line is placed by the mock through a portal at the top of the page's content. In the product the page would render it there; the place and gaps measured here are the mock's.
- In the mock "What agents are told" shows no Edit button (no workspace context). Readers took the description for read-only. Outside the task area, not a finding.
- The mock page has no app top bar and no sidebar, so how an admin reaches Deployment was not judged.
- Contrast figures are computed from the page's styles.
- Chromium only. No Firefox, no Safari, no real phone, no screen reader, no zoom, no dark theme.
- The capture script is the skill's, run from a scratch copy whose only change is a 150 ms wait for a box that is not on the page.
- Captures identical to another capture were removed after the check (the first screens of `empty`, `error`, `open-no-expiry`, `extend-failed` and `registered`; the keyboard landing; the click landing at 700 and 375); their measures are kept. The tall captures of `today` and `extended` at 700 and 375 were removed to keep the folder small; their measures are kept. Pictures were recompressed without loss.
- The reviewer changed no code, did not build the screen, and saw none of the builder's notes or pictures beyond the cold-read answers and their pictures.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.
