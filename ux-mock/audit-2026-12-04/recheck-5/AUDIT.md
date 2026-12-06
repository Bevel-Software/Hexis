# UX audit, fifth recheck: Hexis, Deployment page, proposed "App registrations" section and the line at the top (mock)

**tl;dr:** The keyboard repair holds: "Go to it" now takes focus to the section, and the next Tab lands on the first "Extend 1 year" at all three widths. Every other earlier repair holds too. But the last wording round broke two lines in the secret dialog: the place no longer names the page in the portal, and the closed row now says "Shown again later", which readers take as "skip these" without knowing where they come back. Two of the four readers of that dialog each list both, so row 5 fails. The repair is two lines of text in the mock. Nothing that fails a row is the owner's.

**Verdict:** Not done, 7 of 8. Row 5 (little to read) fails on F36 and F37, both caused by the last wording round, both the builder's to repair. Rows 1 to 4 and 6 to 8 pass. Row 7, which failed the fourth recheck, now passes.

**The one thing:** An admin sees which outside agents sign in with a client ID and secret, sees when a secret runs out, and repairs or replaces it without database access.

**The aim:** "A proper interface ... where an admin can set these registrations up, see when a secret expires, extend it or issue a new one", as a section on the Deployment page after "What agents are told", admins only, with one line at the top of the page while a secret has expired or expires soon (the owner's decisions). **Met?** Yes. All four jobs are drawn with their confirm, waiting, failure and result states. The gap is two lines of words in the secret dialog, not the shape.

**Keep:**
- The line at the top, as decided, and "Go to it" moving focus to the section heading (F31's repair). Nothing shows when all is well.
- The section: the list first, the add form last, no choice before the action, two lines of plain facts under each name.
- "Extending keeps the same secret." Every reader of `open` and `other` used it to say nothing changes in Copilot.
- The secret dialog's "Lost it? Use New secret in the ⋯ menu on its row." A fresh reader repeated the recipe after one reading.
- The visible field labels (F32's repair): the filled form still says what each field is.

**Cut list:** Nothing.

**Move list:** Nothing.

**Fix list:**
1. F36: name the page again in the secret dialog: "Teams Developer Portal, OAuth client registration", not only "Teams Developer Portal".
2. F37: replace "Shown again later" in the closed row with where the values are (for example "Also under ⋯ on its row"), so it no longer reads as "skip these".
3. F38: in "Show setup values", say which menu ("the ⋯ menu on its row"), not "the same ⋯ menu", and keep "menu." off a line of its own.
4. F32, still open: the redirect field. Four readers still ask which agents need it, or read "not for Copilot" two ways.
5. F39, F40: polish (two label levels in one style; the amber line says when but not what happens).

Items 1 and 2 are the whole path to 8 of 8. Items 3 to 5 are cheap and worth the same round.

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | Readers of the red first screen (V1 at 1440, V11 at 375) name a deployment settings page with an urgent sign-in problem and click "Go to it" first. Readers of the section (V3 `open`, V4 `other`) click "Extend 1 year" on Acme Copilot and expect nothing to change in Copilot. Readers of the secret dialog (V5 to V8) copy the secret first. Matches the task map. |
| 2 | Aim met | Pass | Set up, see expiry, extend and new secret are drawn with confirm, waiting, failure and result at three widths. The line is built as the owner decided ([red and amber](annotated/pair-first-red-amber-1440.png)). Only the mock files differ from 0.44.0 (`git diff` from the 0.44.0 commit: `mock-app-reg.html`, `mock-app-reg.tsx`, `AppRegistrationsSection.tsx`). |
| 3 | One reader, one job | Pass | The section and its line render only in the page's admin branch (read in `DeploymentPage.tsx`). The line names one job; the section leads with it; adding waits last. |
| 4 | One focus | Pass | First screen: the line is the only coloured element and the only action ([blurred](annotated/squint-first-open-1440.png)). Section: 0 choices, 0 to copy, 0 filled, 2 kinds of outlined action. Secret dialog: 1 to copy, 1 filled. After the jump the form's "Save and continue" leads the blurred view at 1440 and 700 ([blurred](annotated/squint-open-1440.png)); that follows from the place and is not counted. Five and six things to copy in the two decided states are not counted. |
| 5 | Little to read | **Fail, the builder can repair it** | Help words are inside the budget (22 in the section, 30 counted in the secret dialog, 11 or 12 in the line). But two readers of the secret dialog each list two things in it they did not understand, both from the last wording round: which page of the portal the secret goes to (F36; V5, V7, and K3 on the same words) and whether the five values are needed now and where they come back (F37; V5, V7, V8, and the targeted reader Q2: "The page doesn't say where they'll be shown again"). The bar fails a reader who lists more than one ([picture](annotated/f36-f37-reveal-1440.png)). |
| 6 | Actions tell the truth | Pass, on drawn states | "Go to it" goes to the section and takes focus there (driven, mouse and keyboard, three widths). Register is off until a name is typed (driven). Both costly menu actions have a named confirm that says what stops working. "Extending keeps the same secret" is true at the token endpoint (checked by the third and fourth rechecks in the sign-in library's code; the words are unchanged). "Shown again later" is true ("Show setup values" shows them) but vague (F37). A refused copy keeps its message and selects the secret (driven). |
| 7 | The edges hold | Pass | Keyboard: Tab, Enter (or Space) on "Go to it", Tab lands on the first "Extend 1 year" at 1440, 700 and 375, and the page stays where the jump left it ([before and after the Tab](annotated/pair-f31-keyboard-1440.png)). Under reduced motion the scroll is final in the first frame. No sideways scroll and no cut text in any state at any width. Long names wrap in the line (five lines at 375) and in the list. Empty and error are clean. Focus opens on "Copy client secret" in all three secret dialogs at all widths. "12 days." stays together at 375. |
| 8 | Craft and consistency | Pass, polish only | The line is the product's banner in the form's column (313 to 985 at 1440), 33px under the title and 32px above the first card. Both Extend buttons on x 801, more-buttons on one line, menu icons on x 752, Register bottom-aligned with the fields (all 36 high). Polish: "menu." alone on its line in "Show setup values" at 1440 and 700 (F38); "New registration" and the new field labels share one style (F39). |

This is a review rubric, not a usability score or a customer verdict.

| Budget (worst state named per line) | Here | Sibling card on this page (Marketplace, read from the picture) | "What agents are told" (read from the picture) | Pass at |
| --- | --- | --- | --- | --- |
| Reading load, words of help (`open`; `reveal`; `values`; the line) | 22 in the section (hint 20, "New registration" 2; 86 counted, the rest list data and the two field labels); 30 counted in the secret dialog; 51 counted in "Show setup values", most of them the labels of the decided values; 11 or 12 in the line | about 60 (a 48-word blurb and a 12-word status line) | 33 in its blurb | 40 |
| Sentences of help per group (`open`, `reveal`, `values`) | 2 in the section, one per line at 1440 and 700; one hint line in the secret dialog with two short sentences; "Show setup values": one hint line plus the secret's two-line note; 1 in the line | 3 in the blurb, 1 status line | 2 | 1 |
| Choices before the action (`open`) | 0 | 0 | 0 | 1 |
| Things to copy in view (`reveal`; `values`, `reveal-values`) | 0 in the section, 1 in the secret dialog. 5 and 6 in the two decided states, not counted | 0 | 0 | 1 (fails at 3) |
| Kinds of filled action (`reveal`; first screen; view after the jump) | 0 in the section and the line; 1 in the secret dialog. The form's "Save and continue" is in view above the section at 1440 and 700 after "Go to it" (outside the area, the place) | 0 | 0 | 1 |
| Outlined actions competing (`open`, `extending`, `error`) | 2 kinds (Extend 1 year, Register; Retry and Register in `error`). `extending` adds "Extending…", the waiting state of the same action. The line: 1 | 1 ("Mark as not registered") | 0 | 2 |
| Text sizes (`register-failed`) | 4 in every list state (15, 13, 12.5, 11.5) plus the 14px "⋯" glyph; 5 with the Register failure banner (13.5). The line: 2. Secret dialog: 3 | not measured here | not measured here | 4 |
| Screenfuls for the lead job (`open`) | One click on the first screen, then the section is 0.50 of a screen at 1440 and 700, 0.77 at 375, all of it in view. The page is 3.76, 3.80 and 4.78 screens (3.17, 3.20, 3.87 today) | part of the same page | same | 1 (fails above 1.5) |

Between pass and fail the auditor decides. Two sentences of help, one per line, hold, as in the earlier rechecks: the page's own cards carry longer blurbs. Five text sizes with the Register failure banner hold: the fifth is the product's own banner. The section grew 21px at 1440 (42 at 375) with the field labels; it still fits the view after the jump at every width.

**What fails, and who can repair it.** Row 5 holds two of the builder's findings, F36 and F37, in the mock's own words. By the bar's rule a finding that fails row 1 to 5 is P1; by their own weight both are P2 (they confuse and slow, nothing is lost: the values can be shown again). Nothing that fails a row is a decided design.

**The shortest path to Ready to show:**
1. F36. In the secret dialog's hint, name the page again. For Copilot: "Teams Developer Portal, OAuth client registration", as the "Show setup values" hint already does and as the fourth recheck's build did. With the verbs F34 put back the hint no longer fits one line at 1440, so let it take two short lines, one sentence each (for example "Paste it in Teams Developer Portal, OAuth client registration." and "Lost it? Use New secret in the ⋯ menu on its row."). For another agent: "Paste it in the agent's OAuth settings."
2. F37. In the closed row, replace "Shown again later" with the place: for example "Paste these too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row". One line at 1440 and 700 (the current summary is 74 characters and fits with room for about 12 more).
3. Check: retake `plan.json` for `reveal`, `reveal-values`, `reveal-other` and `values`; then four fresh readers (`reveal`, `reveal-values`, `reveal-other`, `values`, one picture each, the four questions), plus the targeted question of Q2 on `reveal`. Pass when no reader lists either line, and Q2's reader answers "now" and names the ⋯ menu on the row.
4. Then a full recheck, because the bar is judged again from nothing.

Neither change needs the owner. F38 (the same kind of line in "Show setup values") is worth the same round: two of two readers did not know which menu.

### Cold reads

Two sets. **This recheck's readers, V1 to V11, and two targeted readers, Q1 and Q2:** fresh models started with the local `claude` command in an empty folder with an empty home folder, no instructions file, one picture copied to a neutral path (`screen.png`), and the bar's four questions, nothing else (Q1 and Q2 got one question each instead, written in section 3's acceptance checks). They read this build (commit `ab2a7116`). A first run of these readers was thrown away unread for the verdict: the runner fed them the list of state names through standard input by mistake, and several said so; they were run again with standard input closed, and only the second run is used. **The earlier readers, K1 to K4:** given to this reviewer, read the build one small wording round back; printed as they came, with what has changed since.

**Reader V1: the page's first screen, a secret expired (`open`, not scrolled, 1440)**

1. **What is this page for?** It's a settings page for a deployment. It links the app to a git repository that holds its knowledge, skills and tools. It also has a red warning: the secret for the "Acme Copilot" app registration has expired, so people can't sign in.

2. **What would you do first?** I'd click "Go to it" on the red banner. Nobody can sign in, so that's the most urgent problem. The repository settings already look filled in and saved.

3. **What do you expect to happen after that?** I expect it to take me to the App registrations section, either on this page or on another one. There I'd find a way to enter or create a new secret for Acme Copilot. After I save it, the red banner should go away and sign-ins should work again.

4. **What don't I understand, or would skip?**
   - I'd leave the Repository address, Knowledge folder and Skills folder alone. The page itself says to change them only in special cases.
   - I'd skip the Access token. It already says "Saved", so I don't need to touch it.
   - I'd probably skip "Test connection", though I might press it to check that things work. The text says it "fills in the versions", but I don't know what versions it means.
   - The helper text under the Skills folder is cut off. It seems to say the folder names must be different from each other, but I can't read it all.
   - The red banner doesn't tell me where the secret comes from. It could be from Azure/Entra or somewhere else, so I'm not sure what I'll need when I get there.

**Reader V2: the page's first screen, a secret expires soon (`extended`, not scrolled, 1440)**

1. **What is this page for?** It's a settings page for a deployment. It connects the app to one git repository that stores its knowledge, skills and tools. It also warns that the secret for "Acme Copilot (test)" expires in 12 days.

2. **What would you do first?** I would click "Test connection." The address and token are already filled in, so I want to check that they still work. I'd also deal with the expiring secret soon, using "Go to it."

3. **What do you expect to happen after that?** I expect a success or error message. The page says the test also finds the folders and "fills in the versions," so I'd expect version numbers to appear somewhere, probably further down.

4. **What do you not understand, or would skip?**
   - I don't know what "the versions" means, and I can't see where they would show up.
   - I don't know what "open change requests" are here. Are they pull requests the app makes?
   - "Go to it" is vague, and I can't tell if the expiring secret affects this page.
   - I'd leave the Knowledge and Skills folder fields alone, since the hints say to change them only in special cases.
   - The bottom of the page is cut off, so I can't read the rest of the Skills folder hint. It seems to mention a third folder name.

**Reader V3: the section, one secret expired, one expiring (`open`; the view "Go to it" lands on)**

1. **What is this page for?** It's a settings page for letting AI agents connect to a knowledge source, here Acme Engineering's processes, runbooks and playbooks. You write what agents are told when they connect. You also manage the apps that sign in with a client ID and secret, such as Microsoft Copilot.

2. **What would you do first?** I'd click "Extend 1 year" on Acme Copilot. Its secret expired 5 days ago, sign-ins are failing, and 14 people use it.

3. **What do you expect to happen after that?** I expect the red "expired" warning to go away and the 1-year extension to show a new expiry date. Copilot sign-ins should work again without changing the secret in Copilot, since the page says "Extending keeps the same secret." The "1 secret expired" notice at the top of the card should also disappear.

4. **What on this page do you not understand, or would you skip?**
   - I'm not sure whether "Extend 1 year" takes effect right away or only after I click "Save and continue." That button sits above the App registrations card, so it may not cover it.
   - "Redirect URL, not for Copilot" is unclear. I don't know which agents need it or where in "the agent's settings" to find it.
   - I don't know what the "…" menus contain. Probably rotate or delete, but I can't tell.
   - "Mark as not registered" at the top is cut off, so I don't know what it applies to. I'd leave it alone.
   - I'd skip the collapsed "Platform message (fixed, sent first)" since I can't change it.
   - I'd probably also extend "Acme Copilot (test)", which expires in 12 days. It's less urgent.

**Reader V4: a registration form filled for another agent (`other`)**

1. **What is this page for?** It's a settings page for a knowledge base or repository ("Acme Engineering") that AI agents connect to. It controls what agents are told at the start of each session. It also manages the app registrations, meaning the client IDs and secrets that agents like Microsoft Copilot use to sign in.

2. **What would you do first?** I'd click "Extend 1 year" on Acme Copilot. Its secret expired 5 days ago and sign-ins are failing for 14 people. It's the only thing in red, so it's the urgent fix.

3. **What do you expect to happen after that?** The secret stays the same but gets a new expiry date a year from now. Acme Copilot sign-ins should work again without anyone changing their setup. The red "1 secret expired" label should go away. Next I'd probably extend "Acme Copilot (test)" too, since it expires in 12 days.

4. **What don't you understand, or would you skip?**
   - "Save and continue" sits above the agent description and the app registrations. I can't tell if it saves those sections too, or if Extend and Register take effect right away.
   - "Mark as not registered" at the top is cut off, so I don't know what it applies to.
   - "Redirect URL, not for Copilot" is unclear. Does it mean "leave this empty for Copilot apps"? I'd have to guess.
   - The New registration form is already filled in ("Helpdesk assistant (EU)"). I can't tell if those are real values someone typed or just placeholder examples.
   - I'd skip the collapsed "Platform message" because it's fixed and I can't change it. I'd also skip the "⋯" menus unless I needed to delete something or rotate a secret.

**Reader V5: the secret dialog after Register (`reveal`)**

1. **What is this page for?** It's a settings page for apps that let AI agents (like Copilot) connect to a repository. The popup is giving me a new client secret for the "Acme Copilot (EU)" app, and it's only shown once. I'm supposed to copy it into the Teams Developer Portal.

2. **What would I do first?** I'd click the copy button next to the secret. Then I'd paste it somewhere safe or straight into the Teams Developer Portal.

3. **What do I expect to happen next?** I'd click "Done: I've saved it" and the popup would close. After that, the "Secret expired" warning on Acme Copilot (EU) should go away, and the 14 people using it should be able to sign in again.

4. **What don't I understand, or would I skip?**
   - The "Paste these too" line confuses me. Do I need the Base URL, Client ID, endpoints and Scope right now, or can I skip them because they're "shown again later"? I'd probably skip it and then get stuck in the portal.
   - "For Teams Developer Portal" is short and assumes I already know where to paste it.
   - Behind the popup, I'd skip the "What agents are told" section and the platform message. They don't relate to this task.
   - I don't know if "Save and continue" at the top also needs a click after this.
   - "Redirect URL, not for Copilot" is unclear. Not for Copilot, then for what?

**Reader V6: the secret dialog after Register, a second reader (`reveal`)**

1. **What is this page for?** It's a settings page for connecting AI agents to a repository. In the app registrations section you register an app, such as Acme Copilot, and manage its sign-in secrets. Right now a popup is showing a new client secret for "Acme Copilot (EU)". It's only shown once, so you have to save it now.

2. **What would you do first?** I'd click the copy icon next to the secret and paste it somewhere safe, probably the Teams Developer Portal as the popup says. I'd also open "Paste these too" to get the Base URL, Client ID, endpoints and Scope.

3. **What do you expect to happen after that?** I'd click "Done: I've saved it" and the popup would close. The secret would then be hidden for good. I expect the "Secret expired" warning on the Acme Copilot (EU) row to go away and show a new expiry date.

4. **What don't I understand, or would skip?**
   - It isn't clear whether "Done" applies the new secret or whether I still need "Save and continue" at the top.
   - I'm not sure the old secret stops working right away. That matters for the 14 people who use this app.
   - "Redirect URL, not for Copilot" is confusing. I don't know which agents need it.
   - I'd skip the "Platform message" section and "Mark as not registered".
   - "Shown again later" under "Paste these too" is a bit unclear. I think it means those values aren't secret and can be found again, but I'd still copy them now to be safe.

**Reader V7: the secret dialog with its closed row opened, the busiest state (`reveal-values`)**

**1. What is this page for?**
It's a pop-up that appears after you register an app called "Acme Copilot (EU)". It shows a client secret one time only. It also lists the connection details (Base URL, Client ID, endpoints, scope) you need to enter in the Teams Developer Portal.

**2. What would you do first?**
I'd click the copy icon next to the client secret, since the page says it is "shown only now". Then I'd paste it into the Teams Developer Portal or a password manager.

**3. What do you expect to happen after that?**
I'd copy the other fields into the Teams Developer Portal one at a time. Then I'd click "Done: I've saved it". I expect the pop-up to close and the new registration to show up in the App registrations list without a "Secret expired" warning. I wouldn't expect to see the secret again.

**4. What I don't understand or would skip:**
- "For Teams Developer Portal" is short. It doesn't tell me which page or field in that portal I'm filling in.
- "Token endpoint, also the Refresh endpoint" is confusing. I'm not sure if the portal has two fields where I paste the same URL.
- "Paste these too… Shown again later" makes the extra fields look optional. I might skip them now, but the portal probably needs them.
- "Lost it? Use New secret in the ··· menu on its row" doesn't make clear which row it means. I'd guess the registration list behind the pop-up.
- I'd skip "Scope: mcp" because I don't know what it means. I'd just copy it as it is.
- Nothing stops me from clicking "Done" before I've copied the secret. I'd worry about losing it by accident.

**Reader V8: the secret dialog for an agent that is not Copilot (`reveal-other`)**

1. **What is this page for?** It's a settings page for connecting AI agents to a repository. The pop-up shows a new client secret for the "Helpdesk assistant" app, and it will only be shown this once.

2. **What would you do first?** I'd click the copy icon next to the secret and paste it into the agent's OAuth settings.

3. **What do you expect to happen after that?** I'd open "Paste these too" to get the Base URL, Client ID, endpoints and Scope, and paste those as well. Then I'd click "Done: I've saved it". I expect the pop-up to close and the secret to stay hidden from then on.

4. **What don't I understand, or would skip?**
   - I'm not sure if I have to paste the extra details now, since the line says they're "Shown again later". I'd probably skip them, and the setup might then fail.
   - The pop-up covers the text explaining "App registrations" and "Extending", so I can't tell what extending does.
   - I don't know if clicking "Done" also saves the page, or if I still need "Save and continue" at the top.
   - The "Mark as not registered" button at the top isn't explained.
   - "Redirect URL, not for Copilot" is confusing, and I'd leave it blank.
   - I'd skip "What agents are told" and the platform message for now.

**Reader V9: "Show setup values" (`values`)**

1. **What is this page for?** It shows the setup values for a registered app called "Acme Copilot (test)". I'd copy these values into the OAuth client registration in the Teams Developer Portal so the agent can sign people in.

2. **What would you do first?** I'd open the Teams Developer Portal in another tab. Then I'd use the copy buttons to paste each value into the field with the same name, starting with Base URL and Client ID.

3. **What do you expect to happen after that?** I'd fill in the authorization endpoint, token endpoint, refresh endpoint and scope the same way. Then I'd click Done, and the registration should work in Teams.

4. **What do you not understand, or would skip?**
   - The client secret isn't shown, so I can't finish the setup from this dialog alone. The note says to use "New secret" in "the same ··· menu", but I don't know which menu that is. I'd have to close the dialog and look for it.
   - The background list shows "Acme Copilot" with "Secret expired". I'm not sure if that's the same app as this test one. If it is, I'd need a new secret anyway.
   - I'm not sure what "Base URL" maps to in the Teams portal, because I don't know if Teams has a field with that exact name.
   - "Token endpoint, also the Refresh endpoint" took me a second read, but I understand it: paste the same URL into both fields.
   - I'd skip the "Redirect URL, not for Copilot" field at the bottom. It seems to apply only to other agents.

**Reader V10: "Show setup values", a second reader (`values`)**

1. **What is this page for?** It's a pop-up that shows the setup values for an app called "Acme Copilot (test)". You copy these values into the Teams Developer Portal to set up OAuth sign-in. Behind it is a settings page where you register agents and manage their secrets.

2. **What would you do first?** I'd open the Teams Developer Portal in another tab. Then I'd click the copy button next to Base URL and paste it into the matching field there. I'd do the same for each field, top to bottom.

3. **What do you expect to happen after that?** Once every field is filled in the portal, I'd click Done here. Then I'd expect Acme Copilot to let people sign in through this service.

4. **What I don't understand or would skip:**
   - The client secret isn't shown, and the portal needs it. The note says to close this and use "New secret" in the "same ··· menu", but I can't tell which menu that is. I'd also worry that making a new secret breaks the old one, and the list behind the pop-up already says "Secret expired" for Acme Copilot.
   - "Token endpoint, also the Refresh endpoint" is a bit unclear. I guess it means I paste the same URL into both fields, but I'm not sure.
   - I don't know what the scope "mcp" means. I'd just copy it without thinking about it.
   - The page says "(test)", so I'm not sure whether I should use it for my real setup.
   - In the background, "Redirect URL, not for Copilot" confuses me. I'd leave it empty.
   - I'd skip "Mark as not registered" and the "Platform message" section.

**Reader V11: the page's first screen, a secret expired, at 375 (`open`, not scrolled)**

1. **What is this page for?** It's a settings page for a deployment called "Acme Copilot". Here you connect it to a git repository that holds its knowledge, skills and tools. The repository address and access token look like they're already filled in.

2. **What would you do first?** I'd click "Go to it" in the red banner. It says sign-ins are failing because a secret expired, which sounds like the most urgent problem. It also seems to be a different issue from the repository settings below it.

3. **What do you expect to happen after that?** I expect it to take me to an "App registrations" page where I can make a new secret or paste one in. After that, sign-ins should work again. Then I might come back and click "Test connection" to check the repository link still works.

4. **What don't I understand, or would skip?**
   - I'd leave the repository address alone. The bold warning says to change it only if the repository moved or was renamed.
   - I'd skip the access token field. It says "Saved", so I'd only touch it if the test failed.
   - "Fills in the versions" isn't clear. Versions of what?
   - The text mentions "the folders below", but the screenshot cuts off before showing them.
   - I don't know what "open change requests" means here. Are they the same as pull requests?
   - "The rest fills itself in" is vague. I can't tell what will be filled in, or where.

**Reader Q1: the secret dialog (`reveal`), one question: "If you lost the secret shown in the pop-up, what would you do, going only by what this page says?"**

I couldn't get it back, because the pop-up says the client secret is "shown only now." I'd make a new one instead. In the App registrations list, I'd find the row for Acme Copilot (EU) and open the ··· menu on the right of that row. Then I'd choose "New secret." Then I'd paste the new secret into the Teams Developer Portal, since the pop-up says that's where it goes. I wouldn't need to worry about the Base URL, Client ID, endpoints and Scope, because the page says those are "shown again later."

**Reader Q2: the secret dialog (`reveal`), one question: "Do you need the values under 'Paste these too' right now? If you skipped them, where would you find them later, going only by what this page says?"**

No, you don't need them right now. The line says "Paste these too: Base URL, Client ID, endpoints, Scope. Shown again later." Only the client secret is "shown only now."

The page doesn't say where they'll be shown again. It only says "later." My best guess is the Acme Copilot (EU) row in the App registrations list, or its ··· menu. But nothing on the page says so.

**The earlier readers, K1 to K4, as they came.** K1 and K2 saw the current words. K3 and K4 saw the secret dialog's closed row as "The other 5 values you paste, shown again in its ⋯ menu" (now "Paste these too: Base URL, Client ID, endpoints, Scope. Shown again later"), and the redirect field behind the dialog as "Redirect URL, from the agent's settings. Empty for Copilot" (now the label "Redirect URL, not for Copilot" with the placeholder "From the agent's settings"). Their hint "For Teams Developer Portal" is the current one.

**Reader K1: the section, one secret expired, one expiring (`open`)**

1. It is an admin settings page for agents that connect to this product. The top part sets the text every agent gets when a session starts: a fixed platform message, then your own description. The bottom part manages app registrations, which are client ID and secret pairs that outside agents like Microsoft Copilot use to sign in.

2. I would click "Extend 1 year" on Acme Copilot. Its secret expired 5 days ago, and sign-ins fail for the 14 people who use it. That is the only urgent thing on the page. Next I would extend Acme Copilot (test), which runs out in 12 days.

3. I expect the expiry date to move a year out and the red warnings to go away, both on the row and the "1 secret expired" at the top. The 14 people should be able to sign in again right away. The page says "Extending keeps the same secret", so I expect nobody has to change anything on the Copilot side. I would like a short confirmation that shows the new date.

4. Things I do not understand or would skip:
- "Redirect URL, not for Copilot": I do not know what it is, when I need it, or which agents need it. "From the agent's settings" does not tell me where to look.
- I see no client ID or secret anywhere. After I register, I do not know where to get them.
- I do not know what is behind the "..." menus (maybe rotate, delete or show ID).
- I cannot tell whether "Your description" can be edited. The gray box looks read-only, and I see no Save button, although the character count suggests I can type there.
- "whatever it may read in the repository": I do not know what repository means here.
- I would skip the collapsed "Platform message", since I cannot change it.
- Helpdesk assistant has no Extend button. That is probably because its expiry is far off, but the page does not say so.

**Reader K2: a registration form filled for another agent (`other`)**

1. It is an admin settings page for AI agents that connect to a company knowledge base. The top part sets the text every agent gets when it starts a session. The bottom part manages the sign-in credentials (client ID and secret) for agents like Microsoft Copilot, and shows when each secret runs out.

2. I would click "Extend 1 year" on Acme Copilot. Its secret expired 5 days ago, sign-ins fail, and 14 people use it, so that is the urgent problem.

3. I expect the red "Secret expired" line and the "1 secret expired" warning to go away, and a new expiry date a year from now to show. Because the page says "Extending keeps the same secret," I expect the 14 people to sign in again without anyone changing settings in Copilot. After that I would probably extend Acme Copilot (test) too, since it runs out in 12 days.

4. I don't understand or would skip:
- "Platform message (fixed, sent first)": I would skip it because I can't change it.
- "whatever it may read in the repository": I don't know what repository this means.
- The description box: it is grey, and I see no Save button, so I can't tell if I can edit it or how changes get saved.
- Helpdesk assistant has no "Extend 1 year" button, and the page doesn't say why. I guess because it doesn't expire until 2027.
- The "..." menus: I can't tell what is in them, maybe delete or new secret.
- "Redirect URL, not for Copilot": does that mean I leave it empty for a Copilot agent?
- The New registration fields already show "Helpdesk assistant (EU)" and a URL. I can't tell if those are example hints or real entries, so I would be careful about clicking Register.
- The page never shows where to find the client ID or secret.
- I don't see why agent instructions and sign-in credentials are on the same page. They feel like two separate jobs.

**Reader K3: the secret dialog after Register (`reveal`), older closed-row words**

1. It is a settings page for agents that connect to a company knowledge base. You set what agents are told at the start of each session, and you manage app registrations that agents sign in with. Each registration has a secret that expires. A popup is open showing a new client secret for "Acme Copilot (EU)". The popup says this is the only time the secret will be shown.

2. I would click the copy icon next to the secret and paste it somewhere safe, or straight into the Teams Developer Portal. Then I would open "The other 5 values you paste" to see what else I need. Only after that would I click "Done: I've saved it".

3. I expect the popup to close and the secret to be hidden for good. The Acme Copilot (EU) row should then show a fresh secret with a new expiry date. After that I might click "Save and continue" at the top, but I am not sure I need to.

4. Things I do not understand or would skip:
- I can't tell which row Acme Copilot (EU) is. The popup covers the names, and two rows start with "Acme Copilot". One of them says "Secret expired". Is this a new registration or a new secret for the expired one?
- "For Teams Developer Portal" is too short. I don't know what that is or what to do there.
- "The other 5 values you paste, shown again in its ··· menu" reads awkwardly. Paste where? Do I need them now? It is collapsed, so I might click Done without ever seeing them. Since it says they come back later, I would probably skip it.
- I don't know what "Save and continue" saves. Is it the description, the registrations, or a setup step? It is also far from the parts I changed.
- I would skip "Platform message (fixed, sent first)".
- "Redirect URL, from the agent's settings. Empty for Copilot" is confusing. Where are the agent's settings, and what counts as "Copilot"?
- I don't understand how "Extend 1 year" differs from getting a new secret. The text that explains "Extending keeps..." is hidden behind the popup.

**Reader K4: the secret dialog for an agent that is not Copilot (`reveal-other`), older closed-row words**

1. It is an admin page for connecting AI agents to a company knowledge base. You set the text every agent gets when it connects, and you register apps (OAuth clients) that agents use to sign in. The pop-up shows a new client secret for the "Helpdesk assistant" app, and it will only be shown once.

2. I would click the copy icon next to the secret and paste it into the Helpdesk assistant's OAuth settings, or into a password manager. Then I would click "Done: I've saved it".

3. I expect the pop-up to close and the secret to be hidden for good. The Helpdesk assistant row should show a fresh expiry date, and the agent should keep signing in with the new secret. If I lose it, I would use "New secret" in the row's "..." menu.

4. Things I don't understand or would skip:
- "The other 5 values you paste, shown again in its ... menu" is unclear. I don't know what the 5 values are, where they go, or whether I need them now. I would probably skip it, which could be a mistake.
- I can't tell if this is a new app or a replaced secret. The Helpdesk assistant row already has 31 users, was last used 5 minutes ago, and expires Sep 2, 2027, so it looks like it already existed.
- If the secret was replaced, I'm worried the old one stopped working and those 31 people are now locked out. Nothing on the page says.
- Two rows are both called "Acme Copilot", so I can't tell them apart.
- I don't see how "Extend 1 year" differs from "New secret".
- "Empty for Copilot" under the redirect URL is jargon I don't understand.
- I would skip the "Platform message (fixed, sent first)" box.
- The "Save and continue" button is far above the registrations. I can't tell whether it saves only the description or the whole page, or whether this is one step of a setup flow.

**How the answers compare with the task map.** Purpose and first action match for every reader of the red first screen, the section and the dialogs, so row 1 passes. For row 5, counted inside the task area only (the line on the first screen, the section, or the open dialog) and only what was not understood. Not counted, as in the earlier rechecks: a closed menu the reader would skip; the page behind a dialog; context the admin has from their own click (which registration the dialog is for, whether it is new); what a button shows when it is pressed; the existing page outside the section; values the admin typed. Kept apart: the owner's decided designs and the place.

| Reader | State | Not understood, the builder's | Decided design or place | Not counted |
| --- | --- | --- | --- | --- |
| V1 | first screen, red, 1440 | 1: what fixing it takes ("where the secret comes from"); the section answers it once there | 0 | The form (versions, cut help) |
| V2 | first screen, amber, 1440 | 1: whether the expiring secret affects anything (F40) | 1, decided: "Go to it" is vague (the owner's words) | The form (versions, change requests, folders) |
| V3 | `open` | 1: the redirect field (F32) | 1, place: whether Extend needs "Save and continue" | Menus (would leave them). "Mark as not registered", platform message (existing page) |
| V4 | `other` | 1: the redirect field, "not for Copilot" read two ways (F32) | 1, place: "Save and continue" | Filled values (own typing). Menus. Existing page |
| V5 | `reveal` | **2**: "Paste these too ... shown again later", needed now? (F37); "For Teams Developer Portal" does not say where (F36) | 1, place: "Save and continue" | Behind: what agents are told, the redirect field. Which row it is (own click) |
| V6 | `reveal` | 0. "Shown again later" "a bit unclear", then read right | 1, place: Done against "Save and continue" | Whether the old secret stops (own click: it is a new registration). Behind |
| V7 | `reveal-values` | **2**: "For Teams Developer Portal" does not say which page (F36); "Shown again later" makes the values look optional (F37). Also guessed "which row" right (a hint) | 1, decided: "Token endpoint, also the Refresh endpoint" | Scope (would copy it). Nothing stops Done before copying (a worry, not a gap) |
| V8 | `reveal-other` | 1: whether the values are needed now, "Shown again later" (F37) | 1, place: "Save and continue" | Behind: extending text, the redirect field, Mark as not registered |
| V9 | `values` | 1: "the same ⋯ menu", which menu (F38) | 1, decided: which field Base URL goes into | Which row is which (behind). Token and refresh, understood |
| V10 | `values` | 1: "the same ⋯ menu", which menu (F38) | 1, decided: token and refresh label | Whether New secret breaks the old one (its confirm says so on the click). Scope. "(test)" is data |
| V11 | first screen, red, 375 | 0 | 0 | Misnames the deployment "Acme Copilot". The form |
| K1 | `open`, current words | 1: the redirect field (F32) | 0 | Where the ID and secret show after Register (on the click). Menus. Existing page. Helpdesk has no Extend (guessed right) |
| K2 | `other`, current words | 1: the redirect field (F32) | 1, place: two jobs on one page | Filled values. Where the ID and secret show (on the click). Menus. Existing page |
| K3 | `reveal`, older closed row | 2: "For Teams Developer Portal" (F36, current words); the older closed row (F37's earlier form) | 1, place: "Save and continue" | Which row (own click). Behind |
| K4 | `reveal-other`, older closed row | 1: the older closed row (F37's earlier form) | 1, place: "Save and continue" | New or replaced (own click). Behind |

Two readers of the current words list two of the builder's items in the secret dialog (V5 and V7), so row 5 fails. Both items come back across readers: F36 for V5, V7 and K3; F37 for V5, V7, V8, Q2, and K3 and K4 on its earlier form. F38 is listed by both readers of `values`. F32 is listed by every reader of the add form (V3, V4, K1, K2), one item each. The question that comes back most outside the area is still what "Save and continue" saves (V3 to V6, V8, K3, K4): the form's button above the section, the place. It is a proxy for a first-time reader, not a user test.

**The best version.** Repairs, not a redesign. The shape is right and built.

- **First screen:** as drawn. The amber line may say what happens when the secret runs out (F40).
- **The section:** as drawn, with the redirect field's label saying when it is needed in words nobody reads two ways (F32), and one label style per level (F39).
- **The secret dialog:** as drawn, with the hint naming the page ("Teams Developer Portal, OAuth client registration", F36) and the closed row saying where the values are later, not "later" (F37).
- **Show setup values:** as the owner decided, with the secret's note naming the menu on the row (F38).

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `ab2a7116`, on version 0.44.0, with a clean working tree. The mock page `mock-app-reg.html?s=<state>` on the dev server that was already running (not restarted). The page is the product's real Deployment page on a stubbed `fetch`; the section is mounted through the page's `deploymentPanel` slot; the line is placed by the mock through a portal at the top of the page's content and is treated as part of the page.
- **What changed since the fourth recheck** (read in `git diff 31f84cff ab2a7116`): "Go to it" focuses the section's heading and scrolls without animation under reduced motion (F31); the add form has visible labels "Name" and "Redirect URL, not for Copilot" (F32); the secret dialog's hint reads "For Teams Developer Portal. Lost it? Use New secret in the ⋯ menu on its row." and its closed row "Paste these too: Base URL, Client ID, endpoints, Scope. Shown again later" (F33, F34); the note in "Show setup values" reads "Lost it? Close this and use New secret in the same ⋯ menu." (F34); "12 days" never splits (F35).
- **States, all 20:** `today`, `open`, `open-no-expiry`, `long`, `other`, `menu`, `extending`, `extend-failed`, `extended`, `confirm-secret`, `confirm-remove`, `values`, `registering`, `register-failed`, `reveal`, `reveal-values`, `reveal-other`, `registered`, `empty`, `error`, each scrolled to the section. Also the first screen as it opens for every state where the line could differ (`first-*`), the whole page tall, "Go to it" by mouse and by keyboard (Enter and Space, red and amber, then Tab and Shift+Tab), Register enabling, Escape on every dialog, a browser that refuses the clipboard, the add form's labels, wrapped dialog lines and text scans.
- **Widths:** 1440, 700 and 375, device scale 1, viewport height 900.
- **Task area for the budgets:** `[data-testid="app-registrations-row"]`; with a dialog open, the dialog; for the first screen, `[data-testid="app-registrations-notice"]`.
- **What is real and what is not:** the section is static. Each `?s=` value is one state; its buttons do nothing. "Go to it" works and was driven. The name and redirect fields respond. The two confirms close on Escape; the secret dialog and "Show setup values" do not (the first by design, the second because the mock gives it no close handler). A refused copy was simulated by withholding the clipboard permission.
- **Who audited:** a fresh reviewer who did not build the screen and did not write the earlier audits. Read: the fourth recheck, `STATUS.md`, the earlier cold-read answers given (K1 to K4), the code of the section, the mock entry and the Deployment page. Every capture in this folder was taken by this reviewer.
- **Files:** `plan.json` retakes every state scrolled to the section; `plan-page.json` the first screens and the tall pages (both copied from the fourth recheck with the name and redirect fields found by their visible labels, and a `title` box added). `check-behaviour.mjs` and `check-geometry.mjs` are the fourth recheck's, copied with their output path and the name field changed; `check-behaviour.mjs` adds the amber line, Space and Shift+Tab. `check-words.mjs` is new (the form's labels, the last line of wrapped dialog lines, text scans). They wrote `measures/behaviour.json`, `measures/geometry.json` and `measures/words.json`. `annotate-spec.json` redraws the marked pictures. Run with Node where `playwright` resolves.

## 3. Status per finding

Status words: fixed and verified; fixed but unverified; fixed but the fix broke something (the new finding named); partly fixed; open; decided by the owner; out of scope; no longer applies.

| ID | Priority | Status now | Acceptance check, as written | Result |
| --- | --- | --- | --- | --- |
| F01 | P1 | Fixed and verified | `area.toCopy` is 1 when the secret dialog opens; focus opens on "Copy client secret"; a reader says all but the secret can be got again | 1 to copy in `reveal` and `reveal-other` at three widths. Focus on "Copy client secret" in all three secret dialogs at three widths. Q2: "Only the client secret is 'shown only now.'" (where the rest is, is F37) |
| F02 | P2 | Fixed and verified | First registration above the name field and within 16px of the hint; in `error` the banner is first under the hint | 16px under the hint at three widths; name field 282px lower at 1440. In `error` the banner is 16px under the hint |
| F03 | P2 | No longer applies | No reader answers that the switch changes the list | The switch is gone |
| F04 | P2 | Fixed and verified | A reader of `extended` answers "no" to changing anything in Copilot; a reader of `open` no longer asks | V3: "without changing the secret in Copilot". V4: "without anyone changing their setup". K1, K2 the same. No reader of `extended` this round; the words are unchanged |
| F05 | P2 | Fixed and verified | No sideways scroll at 375; the name ends before the Extend button at 1440 and 700 | 789 and 801 (1440); 463 and 475 (700); no overflow at 375 |
| F06 | P2 | Fixed and verified | `lowContrast` holds no "Secret expires…" and no "expires soon" | Only the "⋯" glyph (F12) and the page's own "WHAT AGENTS ARE TOLD" |
| F07 | P3 | Fixed and verified | Register disabled in `open`, enabled once a name is typed | Driven at three widths (the name field found by its label) |
| F08 | P3 | Fixed and verified | Three icons in one line; the last item names what it removes | Icons on x 752 (1440); "Remove registration…"; opens 5px under its button, inside the window at three widths |
| F09 | P3 | Fixed and verified | No reader of `open` asks what the count means | No reader asks (V3, V4, K1, K2) |
| F10 | P3 | No longer applies as written | Dates in one style | All from the product's formatter |
| F11 | P2 | Fixed and verified | Each state opens by URL at three widths | 60 captures, 0 failed |
| F12 | P3 | Out of scope: the product's shared more-button | `lowContrast` lists no "⋯" | Still 2.61 to 1 |
| F13 | P3 | No longer applies | | No segmented control |
| F14 | P2 | No longer applies | | External agent access is unchanged from 0.44.0 |
| F15 | P3 | Out of scope: the product's shared closed row | `smallTargets` empty in the dialog | Still 542 by 18 at 1440 and 700 |
| F16 | P1 when raised | Decided by the owner | | 5 to copy in `values`, 6 in `reveal-values`. Not counted |
| F17 | P1 when raised | **Fixed, then broken by F34's fix: see F36** | The hint is one line at 1440; a reader of `reveal` does not ask where the secret goes | One line (19px) at 1440 and 700, but V5 and V7 (and K3) ask where in the portal it goes. The fourth recheck's build named "OAuth client registration"; this one dropped it |
| F18 | P3 | Fixed and verified | In `extend-failed` the list starts where it does in `open`, 4 text sizes, the failure inside the first registration | Rows at 106, 180, 254 below the section top in both at 1440 and 700; 4 sizes plus the glyph |
| F19 | P3 | Fixed and verified | In `extended` the second Extend sits where it does in `open` | 202px below the section top in `open`, `extending` and `extended` at 1440 and 700; 339, 339, 340 at 375 |
| F20 | P3 | Fixed and verified | In `long` at 375 both names show two lines, no sideways scroll | Two lines, then cut, whole name in the title |
| F21 | P2 when raised | Decided by the owner and built as decided | | V9 asks which field Base URL goes into: Microsoft's own label, decided |
| F22 | P1 when raised | **Half holds. The `values` half was broken by F34's fix: see F38** | A reader of `values` does not ask where the secret is; a reader of `reveal` says what to do if it is lost | Q1 (`reveal`) gives the recipe after one reading. V9 and V10 (`values`) know to make a new secret but not which menu |
| F23 | P2 | Fixed and verified (words unchanged) | The failure line ends in a next step; the list holds; a reader would press Extend again | "... Try again"; rows hold. No reader this round; the fourth recheck's reader verified the same words |
| F24 | P3 | Judged to hold | | 36px at 1440 and 700, one sentence per line |
| F25 | P3 | Fixed and verified | No "·"; one of "users" and "people" | No "·" in any state (scan); "people" throughout |
| F26 | P3 | Out of scope: the product's shared dialog | | Title still moves from y 336 to 159 when the closed row opens (1440) |
| F27 | P1 when raised | Fixed and verified; its follow-up is F32 | | No switch, no reader lists it |
| F28 | P1 when raised | Fixed and verified | | "14 people sign in with it"; no reader lists it |
| F29 | P2 | Fixed and verified | Focus at open reads "Copy client secret" in `reveal` and `reveal-values` at three widths | Passed, and in `reveal-other` |
| F30 | P3 | Fixed and verified | | No "·"; the second Extend holds its place |
| F31 | P2 | **Fixed and verified** | At 1440, 700 and 375: Tab once, Enter, Tab. Focus on the first "Extend 1 year"; the scroll position is the one the jump left. Under reduced motion the position is final within one frame | Passed at all three widths: focus on "Extend 1 year" at (801, 532), (475, 532), (71, 367); scroll held at 2487, 2519, 3398. Space works the same. Under reduced motion the scroll is final when first read. After Enter focus is on the heading "App registrations" |
| F32 | P2 | **Partly fixed, open** | Both fields carry a visible name that stays when filled; a fresh reader of `open` and one of `other` do not list the redirect URL | First half passed (labels stay in `other` at three widths). Second half failed: V3 (`open`) and V4 (`other`) list it, as do K1 and K2 on the same words. V4 and K2 read "not for Copilot" as "leave it empty for Copilot?" |
| F33 | P3 | Fixed and verified. The same round's closed-row words caused F37 | The text of `reveal-other` holds no "portal"; `reveal` names the Teams Developer Portal once | Scan: 0 in `reveal-other`, 1 in `reveal` |
| F34 | P3 | **Fixed and verified as written; the fix broke F17 (F36) and the `values` half of F22 (F38)** | A fresh reader of `reveal` repeats what to do if the secret is lost after one reading; both hints are 19px at 1440 and 700 | Q1 repeats it. The `reveal` hint and the `values` hint are 19px at 1440 and 700 |
| F35 | P3 | Fixed and verified | In `extended` at 375 the line's last line holds more than one word | "12 days." |
| F36 | P1 by the bar's rule, P2 by its weight | New, caused by F34's fix | See F36 | |
| F37 | P1 by the bar's rule, P2 by its weight | New, caused by F33's fix (the closed row's new words) | See F37 | |
| F38 | P2 | New, caused by F34's fix | See F38 | |
| F39 | P3 | New, caused by F32's fix | See F39 | |
| F40 | P3 | New (a hint in the fourth recheck, now a second reader) | See F40 | |

## 4. The three most important conclusions

### 4.1 The keyboard now follows the line

Measured at three widths: Tab from the page's top reaches "Go to it" first; Enter or Space scrolls to the section and puts focus on its heading; the next Tab lands on the first "Extend 1 year" and the page does not move. Under reduced motion the jump is instant. The one row the fourth recheck failed now passes, and the repair broke nothing around it (`behaviour.json`).

### 4.2 The last wording round traded one gap for two

To put the verbs back (F34) and drop "portal" for other agents (F33), the secret dialog's hint lost the page ("OAuth client registration") and the closed row swapped "also under ⋯ on its row" for "Shown again later". Readers now ask where in the portal the secret goes (V5, V7, K3) and take "Shown again later" as "skip these", with no idea where they come back (V5, V7, V8, Q2). In "Show setup values" the same round brought back "the same ⋯ menu", words that failed in the second recheck; both readers ask which menu (V9, V10). The rule broken is the team's own: a fix's blast radius is checked on cold reads of every state it touches before a recheck. Each repair is one line of text (F36, F37, F38).

### 4.3 The redirect field has a name, and still a question

The visible labels work: the filled form says what each field is. But every reader of the add form still lists the redirect field, now for two reasons: which agents need it and where its value comes from, and "not for Copilot" read as either "leave it empty for Copilot" or "this will not work with Copilot". Nobody is blocked (all would leave it empty for Copilot), so it does not fail a row, but three rounds of words have not settled it (F32).

## 5. Task map, with the line

The earlier task maps stand for the section's own states. These rows are new or changed.

| Surface / state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Deployment as it opens, secret expired (`first-open`) | Admin | Learn that a secret expired, get there | The red line | "Go to it" (mouse or keyboard) | The section in view, focus on its heading | The setup form | None |
| Deployment as it opens, secret expires soon (`first-extended`) | Admin | Learn that one runs out soon | The amber line | "Go to it", now or later | The section in view | The setup form | Says when, not what happens (F40) |
| After "Go to it" (`open`) | Admin | Get sign-ins working again | The form's "Save and continue" at 1440 and 700 (the place), then the red line in the section | "Extend 1 year", one Tab away | `extended` | What agents are told | None the builder owns |
| Section, add form (`open`, `other`) | Admin | Register an agent | The name field | Register | The secret dialog | The list | Redirect field still asked about (F32); two label levels in one style (F39) |
| Secret dialog (`reveal`, `reveal-values`, `reveal-other`) | Admin | Save the secret and paste the values | The secret | Copy, then "Done: I've saved it" | `registered` | The closed row | The page in the portal is not named (F36); the closed row reads as optional and names no place (F37) |
| Show setup values (`values`) | Admin | Paste the values into the portal | The values | Copy each, Done | None | The hint | Which menu for a new secret (F38) |

## 6. New findings

Numbered after the last ID, F35. All are in the mock's own code.

### F36. The secret dialog no longer names the page in the portal: "For Teams Developer Portal." (P1 by the bar's rule, P2 by its weight; Observed in three cold reads; caused by F34's fix)

*Scope: the secret dialog for a Copilot registration (`reveal`, `reveal-values`), all widths. Breaks F17's verified acceptance.*

![The secret dialog at 1440, both lines marked](annotated/f36-f37-reveal-1440.png)

![The same with the closed row open](annotated/f36-f37-reveal-values-1440.png)

V5: "'For Teams Developer Portal' is short and assumes I already know where to paste it." V7: "It doesn't tell me which page or field in that portal I'm filling in." K3, on the same words: "I don't know what that is or what to do there." The fourth recheck's build said "For Teams Developer Portal, OAuth client registration." and its readers did not list it. When F34 put the verbs back in "Lost it? Use New secret in the ⋯ menu on its row.", the place was cut to its first three words (`<Place short />`, read in the code) to keep the hint on one line. "Show setup values" still says "Teams Developer Portal, OAuth client registration", and its readers (V9, V10) knew where to paste.

**Smallest change:** name the page again, as "Show setup values" does: "Teams Developer Portal, OAuth client registration". Both sentences do not fit one line at 1440, so let the hint take two short lines, one sentence each, for example "Paste it in Teams Developer Portal, OAuth client registration." and "Lost it? Use New secret in the ⋯ menu on its row." For another agent the first line stays "the agent's OAuth settings". No new element.

**Acceptance:** fresh readers of `reveal` and `reveal-values` (one picture each, the four questions) do not list the place under question 4, and say which page in the portal the secret goes to. The hint is at most two lines at 1440 and 700, with no word alone on a line (`check-words.mjs`, `reveal-hint`).

### F37. The closed row says "Shown again later": readers take it as "skip these" and nothing says where they come back (P1 by the bar's rule, P2 by its weight; Observed in four reads and a targeted read; caused by F33's fix)

*Scope: the closed row in the secret dialog (`reveal`, `reveal-values`, `reveal-other`), all widths.*

V5: "Do I need the Base URL, Client ID, endpoints and Scope right now, or can I skip them because they're 'shown again later'? I'd probably skip it and then get stuck in the portal." V7: "'Paste these too… Shown again later' makes the extra fields look optional." V8: "I'm not sure if I have to paste the extra details now ... I'd probably skip them, and the setup might then fail." Q2, asked directly: "No, you don't need them right now ... The page doesn't say where they'll be shown again." Q1 even concluded "I wouldn't need to worry about the Base URL, Client ID, endpoints and Scope". K3 and K4 said the same of the round before. The fourth recheck's words, "also under ⋯ on its row", said where; F33's fix replaced them with "Shown again later". The values are not lost ("Show setup values" has them), so nobody is stuck for good; but the admin pasting the secret into the portal needs them in the same form, and is sent away from them.

**Smallest change:** replace "Shown again later" with where they are: "Paste these too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row" (about 80 characters; the current 74 leave room for about 12 more on one line at 1440 and 700). Keep the row closed.

**Acceptance:** the targeted question of Q2 on `reveal`, to a fresh reader, is answered with "now" (or "with the secret") and names the ⋯ menu on the registration's row; fresh readers of `reveal` and `reveal-other` do not list the row under question 4. The summary is one line at 1440 and 700 (`check-words.mjs`, `reveal-summary`).

### F38. "Show setup values" says "use New secret in the same ⋯ menu": both readers cannot tell which menu, and "menu." wraps alone (P2, Observed in two cold reads and Measured; caused by F34's fix)

*Scope: the Client secret note in "Show setup values" (`values`), all widths. Breaks the `values` half of F22.*

![Show setup values at 1440, the note marked](annotated/f38-values-1440.png)

V9: "The note says to use 'New secret' in 'the same ··· menu', but I don't know which menu that is. I'd have to close the dialog and look for it." V10: "I can't tell which menu that is." The dialog opens from a menu the reader no longer sees, so "the same" points at nothing on screen. The second recheck's reader (Z3) said the same of the same words; the fourth recheck's words, "Close this, then ⋯ on its row, New secret.", were followed by its reader. Measured: the note takes two lines at 1440 and 700 with "menu." alone on the second (`words.json`, `valuesSecretLine`), the kind of break the team's rule forbids.

**Smallest change:** name the place as the secret dialog does: "Shown only once, when it was made. Lost it? Close this and use New secret in the ⋯ menu on its row." and break it where it reads well (one line, or two lines with more than one word on the last).

**Acceptance:** two fresh readers of `values` name the ⋯ menu on the registration's row under question 4 or not at all; in `values` at 1440 and 700 the note's last line holds more than one word (`check-words.mjs`).

### F39. The add form shows two levels of label in one style (P3, Measured; caused by F32's fix)

*Scope: the add form in every list state, all widths.*

![The add form at 1440, filled](annotated/f32-f39-form-1440.png)

"New registration" (the group) and "Name" and "Redirect URL, not for Copilot" (the fields) are all 11.5px, regular, `#73706a`, and the field labels sit 6px under the group label (`words.json`, `form`). Read top down it is three grey labels in a stack: "New registration / Name". The team's rule: type carries rank, one style per kind. No reader listed it.

**Smallest change:** drop "New registration" now that the fields have labels and the button says Register, keeping the 16px gap under the list; or keep it and give it the rank of a group (the page's own sub-heading style, with more space above than below). No new element.

**Acceptance:** in `open` at 1440 the add form has one label style, or the group label differs from the field labels in size or weight and sits closer to them than to the list.

### F40. The amber line says when, not what happens; two readers cannot tell whether it matters (P3, Observed in two cold reads across two rechecks)

*Scope: the line at the top when a secret expires soon (`first-extended`), all widths.*

![The red and the amber line at 1440](annotated/pair-first-red-amber-1440.png)

V2: "I can't tell if the expiring secret affects this page." The fourth recheck's reader R2: "I can't tell if it's urgent or how it relates to anything here." The red line says the consequence ("so sign‑ins fail"); the amber one only "expires in 12 days". Both readers still plan to use "Go to it" soon, so nobody is misled; this is polish. "Go to it" itself is the owner's word and not counted.

**Smallest change:** add the consequence in a few words, for example "... expires in 12 days, then sign‑ins fail." (it may take two lines at 1440; keep "12 days" together).

**Acceptance:** a fresh reader of `first-extended` says what happens when the secret runs out, and does not list the line under question 4.

## 7. The look: colour, spacing, type, separation

![The first screen at 1440, blurred](annotated/squint-first-open-1440.png)

On the first screen the eye lands on the page title and then the red band, the only colour on the screen: the task map's first focus. The amber band does the same, more quietly ([blurred](annotated/squint-first-extended-1440.png)).

![The view after "Go to it" at 1440, blurred](annotated/squint-open-1440.png)

After the jump, at 1440 and 700, the eye lands first on the form's blue "Save and continue" above the section, then on the section's title, its red status and the red line of the expired registration. The add form with its new labels stays quiet. The blue button is the place, as in the fourth recheck.

![The secret dialog, blurred](annotated/squint-reveal-1440.png)

In the secret dialog the eye goes to the blue "Done: I've saved it" and the secret's field. The two lines F36 and F37 are in the faintest text in the dialog, which is right for help, and is why they must say enough in few words.

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale; with a dialog open most of the picture is the scrim):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `first-today` | 44.0% | 54.8% | 0.0% | none |
| `first-open` | 41.6% | 57.1% | 0.0% | red 0.04 (the line's text) |
| `first-extended` | 41.6% | 57.0% | 0.0% | none counted; the amber band is pale |
| `open` (the view after the jump) | 49.5% | 48.7% | 0.4% | blue 0.37 (Save and continue), red 0.02, amber dot |
| `other` | 49.3% | 48.7% | 0.4% | blue 0.37, red 0.02, amber dot |
| `reveal` | 8.0% | 2.4% | 0.7% | blue 0.65 (Done) |
| `values` | 16.0% | 9.8% | 0.3% | blue 0.29 (the scrimmed Save and continue) |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Red | A secret expired (the line, the status, the row), a load or an action failed, a destructive item | One meaning: a problem or a loss |
| Amber | The line's band and the dot before "expires soon" | One meaning: runs out soon |
| Green | "Extended to ..., nothing to change in the agent" | One meaning: it worked |
| Blue | The form's "Save and continue"; the secret dialog's "Done" | The main action; two owners in one view after the jump (the place) |
| Grey `#73706a` | Hints, meta, the new field labels, placeholders | Passes contrast. Also the group label: see F39 |
| Faint grey `#a3a099` | The more-button glyph; the page's "WHAT AGENTS ARE TOLD" | 2.61 to 1 (F12, shared; the label is the existing page) |

What to change: nothing in colour.

**Spacing by relationship** (read from the boxes at 1440):

| Relationship | Expected | In use | On the page's own cards |
| --- | --- | --- | --- |
| Title row to the line; the line to the first card | the page's own | 33; 32 | 40 between cards |
| Inside one registration (name, state, facts) | 4 to 8 | 0 to 2, the lines touch | About 4, label to field |
| Hint to list; list to "New registration" | 8 to 16 | 16; 16 | Blurb to first field 24 |
| "New registration" to field labels; field label to field | 4 to 8 | 6; 3 | Label to field about 4 |
| Padding of the card | 24 | 24 | 24 |

A group label 6px over field labels that are 3px over their fields: the two levels sit almost as close as one item (F39).

**Type:** the line: 13.5 (the product's banner text) and 11.5 (its tiny button). The section: 15 semibold (title), 13 medium (names, Register), 12.5 (hint, buttons, field text), 11.5 (state and facts lines, "New registration", the field labels), 14 (only the "⋯" glyph), 13.5 (only the Register failure banner). The smallest text a reader must read is 11.5 in the muted colour, which passes. Change: give the group label a different rank or drop it (F39).

**Separation.** The line is one tinted band with no border. The section is one card with an outlined list, dividers, and outlined controls: 6 bordered boxes in `open`. The labels add no boxes. The section adds no shadow to the page.

**Proportion.** On the first screen the line takes 49px of 900 at 1440 (5%), 80 at 375. After the jump the section takes 448px of 900 at 1440 and 700 and 696 of 900 at 375, all of it in view.

## 8. Craft

- **Lines:** fine. The line's edges match the form's cards (313 to 985 at 1440). Both Extend buttons on x 801; more-buttons on one line; menu icons on x 752; the field labels start on the fields' left edges.
- **Matching sizes:** fine. Name field, redirect field and Register 36 high and bottom-aligned; Extend 28 and more-button 28; "Go to it" 61 by 25.
- **Menus:** fine. Every item has an icon; the destructive one names what it removes; it opens 5px under its button, inside the window at three widths.
- **Nothing left behind:** the confirms close on Escape. The menu is static (not reached). "Show setup values" stays open on Escape in the mock (no close handler); not judged.
- **Same kind, same style:** the group label and the field labels share one style (F39).
- **Hover and focus:** one ring per Tab stop. After "Go to it" the heading takes focus without a ring (a heading made focusable only to receive focus; it is not a control), and the next Tab shows the ring on "Extend 1 year".
- **Words at the edges:** "menu." alone in "Show setup values" at 1440 and 700 (F38). At 375 the dialog hints and the closed row take two lines with more than one word on the last. "12 days." together at 375.
- **Reachable without scrolling:** from the first screen, one click or one key. Inside the section, yes at every width.

**Measured, no finding:**

- No sideways scroll and no cut text in any state at any width, the line included. The long-name sample wraps in the line (two lines at 1440 and 700, five at 375) and in the list.
- No em dash or en dash, and no "·", in any text of the line, the section or its dialogs, in any state (scanned).
- No control without an accessible name. The fields' names now come from their visible labels ("Name", "Redirect URL, not for Copilot"). No control under 24px in the section or the line; in the secret dialogs the closed row is 18px tall (F15).
- Tab order in `open` follows the picture. From the page's top, "Go to it" is the first stop. In `extended` the next Tab after the jump lands on the green registration's more-button, then the amber one's "Extend 1 year": the list's own order. Shift+Tab from the section goes back up the page.
- The line shows only while a secret has expired or expires soon. The first screen of `empty`, `error` and `open-no-expiry` is pixel for pixel today's (checksums equal; the copies were removed).
- The keyboard jump lands on exactly the view the plan's own scroll reaches, at all three widths (checksums equal).
- A refused copy says "Your browser did not allow copying. The text is selected: press ⌘C or Ctrl+C." with the secret selected, still there after 2.9 seconds ([picture](screenshots/x-reveal-copy-refused-1440.png)).
- In the product's code only the mock files differ from 0.44.0.

## 9. What our principles lack

The earlier tables stand. Lines to add:

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| A wording fix gets cold reads of every state that shows the changed words, not only the state the finding was about, before a recheck | The team's UI heuristics, how to work (beside "check every fix's blast radius") | F36, F37, F38 |
| Words that a reader once failed on stay retired: keep a short list of tried-and-failed phrasings per screen and check new words against it | The audit skill, section 8 (the status file) | F38 |
| "Shown again later" names where | The team's UI heuristics, words ("an instruction names the exact place") | F37 |
| A group label and a field label never share one style | The team's UI heuristics, restraint, or the product's UX principles page | F39 |

Each is a proposal for its own change, after asking the owner.

## 10. What to try with real people

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "People say Copilot stopped signing them in this morning. Fix it." (from the app's home, keyboard only) | Do they use the line? Where is focus after "Go to it"? |
| "Register a Copilot for the EU tenant and finish its setup in Microsoft's portal." | Do they paste the five values with the secret, or close the dialog first? Do they find the OAuth client registration page? |
| "You lost the secret. Get the agent working again." | Do they find New secret from the words alone? |
| "Register a helpdesk agent that is not Copilot." | Do they know whether to fill the redirect field and where to get its value? |

The audit cannot answer these. It names them.

## 11. Ranked work

**Pass 1, structure:** none.

**Pass 2, truth and words that fail row 5:** F36 (name the page), F37 (say where the values are). The only changes the verdict needs.

**Pass 3, words:** F38 (which menu, in "Show setup values"), F32 (the redirect field), F40 (the amber line's consequence).

**Pass 4, craft:** F39 (one label style per level), the widow in F38.

**Outside the mock, report only:** F12, F15, F26.

After the repairs: retake `plan.json` for the four dialog states, run `check-words.mjs`, then fresh readers of `reveal`, `reveal-values`, `reveal-other` and `values` and the targeted question of Q2. When those are clean, a full recheck.

## 12. Decisions for the owner

**Decided, and not counted against any row:** the place (the Deployment page, after "What agents are told", admins only); the line at the top, only while a secret has expired or expires soon, naming the registration, with "Go to it"; the five setup values with one copy button each, in the order and with the labels of Microsoft's form (F16, F21); the name "App registrations"; expiry of one year with "Extend 1 year". Things that follow only from the place, such as the form's "Save and continue" in view after the jump, are not counted.

**For the record, not counted.** Five readers this round (V3 to V6 and V8) asked whether "Save and continue" covers the section, as readers did in every recheck since the move. Nobody would press it instead of "Extend 1 year". No action is asked of the owner; it is the form's own button and the place.

**Still open and the owner's, not a finding:** which existing clients the list shows. No reader raised it.

No new decision is needed for the verdict.

## 13. Limits

- This is an expert inspection of a mock. It is not a user test.
- The mock is static. Not reached, and so not passed: that the clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…", "Remove registration…" and Retry; the page after a removal; whether the green line stays; whether the line updates the moment a secret is extended; Undo; where focus goes when the menu or a dialog closes after a real click; Escape and arrow keys in the menu; Escape in "Show setup values"; a highlight left behind after the menu closes. "Go to it" is the one action that works, and it was driven by mouse, Enter and Space.
- Rows 6 and 8 are passed on what the drawn states say and measure, a judgment from pictures. Row 5's verdict rests on cold reads, a proxy for first-time readers.
- Cold reads V1 to V11, Q1 and Q2 were run by this reviewer with fresh models (the local `claude` command, empty home folder, empty working folder, no instructions file, one picture each). A first run of V1 to V10 was set aside because its prompt carried the list of state names by mistake; only the clean rerun is used. K1 to K4 were run before this recheck by others and are used as raw evidence. Nobody read `extended`, `extend-failed`, `menu`, the confirms or `registered` in this build; their words are unchanged since the fourth recheck.
- The fact behind "Extending keeps the same secret" was not read again; the words are unchanged and the third and fourth rechecks read it in the sign-in library's code.
- The line is placed by the mock through a portal at the top of the page's content. In the product the page would render it there; the place and gaps measured here are the mock's.
- In the mock "What agents are told" shows no Edit button (no workspace context). Readers took the description for read-only. Outside the task area, not a finding.
- The mock page has no app top bar and no sidebar, so how an admin reaches Deployment was not judged.
- Contrast figures are computed from the page's styles.
- Chromium only. No Firefox, no Safari, no real phone, no screen reader, no zoom, no dark theme.
- The capture script is the skill's, run from a scratch copy whose only change is a 150 ms wait for a box that is not on the page.
- Captures identical to another capture were removed after the check (the first screen of `empty`, `error` and `open-no-expiry` against `today`; of `extend-failed` and `registered` against `open`; the keyboard landing against `open`; the click landing at 375); their measures are kept. The tall captures of `extended` and `today` at 700 and 375 were removed to keep the folder small; their measures are kept. Pictures were recompressed without loss.
- The reviewer changed no code, did not build the screen, and saw none of the builder's notes or pictures.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.
