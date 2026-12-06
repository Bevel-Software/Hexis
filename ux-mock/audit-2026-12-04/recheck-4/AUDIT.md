# UX audit, fourth recheck: Hexis, Deployment page, proposed "App registrations" section and the line at the top (mock)

**tl;dr:** The owner's line at the top of the Deployment page does its job for a mouse user: it is the only coloured thing on the first screen, it names the section, the registration and what fails, and "Go to it" brings the whole section into view. Every earlier repair holds. One row still fails: "Go to it" moves the view but not the keyboard focus, so the next Tab throws a keyboard user back to the top of the page (F31). The builder can repair that in the mock in a few lines. Nothing that fails a row is the owner's.

**Verdict:** Not done, 7 of 8. Rows 1 to 6 and 8 pass. Row 7 (the edges hold) fails on F31, a P2 the builder can repair. The third recheck scored 5 of 8.

**The one thing:** An admin sees which outside agents sign in with a client ID and secret, sees when a secret runs out, and repairs or replaces it without database access.

**The aim:** "A proper interface ... where an admin can set these registrations up, see when a secret expires, extend it or issue a new one", as a section on the Deployment page after "What agents are told", admins only, with one line at the top of the page while a secret has expired or expires soon (the owner's decisions). **Met?** Yes. All four jobs are drawn with their confirm, waiting, failure and result states, and the first screen now says what needs the admin and how to get there.

**Keep:**
- The line: one sentence that starts with the section's name, names the registration and the consequence, one action, red for expired and amber for soon, and nothing at all when all is well (the first screen of `empty`, `error` and `open-no-expiry` is pixel for pixel the page of today).
- The section as it is: the list first, the add form last, no choice before the action, two lines of plain facts under each name, no "·".
- "Extending keeps the same secret." and "Extended to ..., nothing to change in the agent". Every reader of `open`, `extended` and `extend-failed` used them.
- The secret dialog: focus on "Copy client secret", the secret alone, the rest in one closed row.
- "Show setup values": the secret's line now says how to get a new one, and reader R4 followed it.

**Cut list:** Nothing.

**Move list:** Nothing.

**Fix list:**
1. F31: "Go to it" moves focus into the section, so the next Tab reaches the first "Extend 1 year". The only change needed for the verdict.
2. F32: the redirect URL field says where its value comes from and keeps a visible name once it is filled. Five readers asked what it is.
3. F33: the secret dialog for an agent that is not Copilot says "for the portal"; name the place from the registration.
4. F34: put the verbs back in the "Lost?" lines.
5. F35: keep "12 days" together in the amber line.

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | Readers of the section (R3, R6, Z2, Z5, Z6) name the purpose and the first action the task map expects for their state: "Extend 1 year" on Acme Copilot, or on Acme Copilot (test) once the first is extended. Readers of the red first screen (R1 now, Z1 on older words) name the purpose of the page and click the line's button first. The amber reader (R2) names the page's purpose and would test the connection or "might click Go to it first", which fits a secret with 12 days left. |
| 2 | Aim met | Pass | Set up, see expiry, extend and new secret are drawn with confirm, waiting, failure and result, at three widths. The line is built as the owner decided: only while a secret has expired or expires soon, naming the registration, one action ([red and amber](annotated/pair-first-red-amber-1440.png)). Only the three mock files differ from 0.44.0 (git diff from the 0.44.0 commit): External agent access and the Deployment page are unchanged. |
| 3 | One reader, one job | Pass | The section and its line render only in the page's admin branch (read in `DeploymentPage.tsx` and the section's code). The line names one job; the section leads with it; adding waits last. |
| 4 | One focus | Pass | First screen: the line is the only coloured element and the only action in it; no filled action is in view ([blurred](annotated/squint-first-open-1440.png), [before and after](annotated/pair-first-today-open-1440.png)). One click brings the whole section into view with its lead action at y 553 (1440), 552 (700), 408 (375). Inside the section: 0 choices, 0 to copy, 0 filled, 2 kinds of outlined action. In the view after the jump, the form's own "Save and continue" sits above the section at 1440 and 700 and leads the blurred picture; that follows from the place the owner chose and is not counted ([landing](annotated/landing-open-1440.png), section 12). Five and six things to copy in the two decided states are not counted. |
| 5 | Little to read | Pass | 22 words of help in the section, one hint line per dialog at 1440 and 700, 11 or 12 words in the line. On the current words no reader lists more than one thing inside the area that they did not understand (table below). The item that comes back most is the redirect URL field (F32), one per reader. |
| 6 | Actions tell the truth | Pass, on drawn states | "Go to it" goes to the section (driven, three widths). Register is off until a name is typed (driven). Both costly menu actions have a named confirm that says what stops working. "Extending keeps the same secret" is true at the token endpoint (the sign-in library refuses a secret only while its expiry date lies in the past, read in its code). The Extend failure says "Try again" and reader R6 would. A refused copy keeps its message and selects the secret (driven). One label is wrong in a state no reader saw: "for the portal" for an agent that is not Copilot (F33, P3). |
| 7 | The edges hold | **Fail, the builder can repair it** | Keyboard: Enter on "Go to it" scrolls to the section, but focus stays on the button, now 2365px above the view at 1440. The next Tab goes to the repository address at the top and the page jumps back to the top, at 1440, 700 and 375. The first "Extend 1 year" is then 19 Tab presses away ([before and after the Tab](annotated/pair-f31-keyboard-1440.png)). F31, P2. Everything else holds: no sideways scroll and no cut text in any state at any width; the long-name sample wraps inside the line (five lines at 375) and inside the list; empty and error are clean; focus opens on "Copy client secret" in all three secret dialogs at all widths. |
| 8 | Craft and consistency | Pass, polish only | The line is the product's own banner, in the form's column (672 wide at 1440), 33px under the title row and 32px above the first card; its button is the same tiny outlined button as the section's Retry. Both Extend buttons on x 801, all more-buttons on one line, menu icons in one column. Polish: "days." alone on the amber line's last line at 375 (F35), shorthand in two dialog lines (F34). |

This is a review rubric, not a usability score or a customer verdict.

| Budget (worst state named per line) | Here | Sibling card on this page: Audit log (third recheck's count) | "What agents are told" | Pass at |
| --- | --- | --- | --- | --- |
| Reading load, words of help (`open`; `values`; the line) | 22 in the section (hint 20, "New registration" 2; 80 counted, the rest list data); 28 counted in the secret dialog; 48 counted in "Show setup values", most of them the labels of the decided values; 11 or 12 in the line | 60 counted | 58 counted | 40 |
| Sentences of help per group (`open`, `reveal`) | 2 in the section, one per line at 1440 and 700; one hint line per dialog at 1440 and 700, two short sentences in it; 1 in the line | 2 in the blurb, 3 under the field | 2 | 1 |
| Choices before the action (`open`) | 0 (was 1: the agent switch is gone) | 0 | 0 | 1 |
| Things to copy in view (`reveal`; `values`, `reveal-values`) | 0 in the section, 1 when the secret dialog opens. 5 and 6 in the two decided states, not counted | 0 | 0 | 1 (fails at 3) |
| Kinds of filled action (`reveal`; first screen; view after the jump) | 0 in the section and the line; 1 in the secret dialog. The form's "Save and continue" is in view above the section at 1440 and 700 after "Go to it" (outside the area, the place) | 0 | 0 | 1 |
| Outlined actions competing (`open`, `error`, `extending`) | 2 kinds (Extend 1 year, Register; Retry and Register in `error`). `extending` adds "Extending…", the waiting state of the same action. The line: 1 ("Go to it") | 0 | 0 | 2 |
| Text sizes (`register-failed`) | 4 in every list state (15, 13, 12.5, 11.5) plus the 14px "⋯" glyph; 5 with the Register failure banner (13.5). The line: 2 | 3 | 2 | 4 |
| Screenfuls for the lead job (`open`) | One click on the first screen, then the section is 0.47 of a screen at 1440 and 700, 0.73 at 375, all of it in view. Without the line: 3.21 screens down at 1440, 3.25 at 700, 3.95 at 375. The page is 3.74, 3.78 and 4.73 screens (3.17, 3.20, 3.87 today) | part of the same page | same | 1 (fails above 1.5) |

Between pass and fail the auditor decides. Two sentences of help, one per line, hold, as in the third recheck: the form's own cards on this page carry two- and three-sentence blurbs at this width. Five text sizes with the Register failure banner hold: the fifth is the product's own banner. The screenfuls pass now: the owner's line turns 3.2 screens of scrolling into one click from the first screen, and the lead action is in view where the click lands.

**What fails, and who can repair it.** Row 7 holds one builder's item, F31. The fix is in the mock's own code (the line's click handler). Nothing that fails a row is a decided design.

**The shortest path to Ready to show:**
1. In the line's click handler, after scrolling, move focus into the section: give the section's heading `tabIndex={-1}` and focus it (a screen reader then reads "App registrations"), or focus the first "Extend 1 year". Use an instant scroll when the reader asks for reduced motion.
2. Check: at 1440, 700 and 375, Tab once from the page's top, press Enter, press Tab. Focus is on the first "Extend 1 year" and the page has not moved back to the top.
3. A quick check with one fresh reader of `open` and one of the first screen, to see that nothing else moved.

That gives 8 of 8. F32 to F35 do not fail a row; they are cheap, and doing F32 in the same round takes away the one question five readers asked.

### Cold reads

Two sets. **This recheck's readers, R1 to R6:** fresh models with no context and no instructions file, started by this reviewer, one picture each at 1440 copied to a neutral path, and the bar's four questions, nothing else. They read this build (commit `31f84cff`). R1 and R2 saw the page as it opens; R3 and R6 the view where the section is; R4 and R5 the whole window with a dialog open. **The earlier readers, Z1 to Z6:** given to this reviewer, read one small wording round before this commit; their answers are printed as they came, with what has changed since.

**Reader R1: the page's first screen, a secret expired (`open`, not scrolled)**

1. **What is this page for?** It's a settings page for a deployment. It connects the deployment to a git repository that stores its knowledge, skills and tools. The repository is already connected and the token is saved.

2. **What would you do first?** I'd click "Go to it" in the red banner. It says sign-ins are failing because the Acme Copilot secret expired, which sounds like the most urgent problem. The repository settings look fine, so I'd leave them alone.

3. **What do you expect to happen after that?** I expect to land on an "App registrations" page where I can create or paste a new secret for Acme Copilot. After I save it, I expect sign-ins to work again and the banner to go away. Later I might come back and click "Test connection" to check the repository is still OK.

4. **What don't you understand, or would you skip?**
   - I don't know what "Acme Copilot" is or where the new secret comes from. The banner doesn't say who can fix it.
   - "Fills in the versions" isn't clear. I can't see any versions on this part of the page.
   - "Open change requests" isn't explained. I guess it means pull requests.
   - I'd skip the Knowledge folder and Skills folder fields. The help text says to change them only for a repository someone else set up.
   - The help text under "Skills folder" is cut off, so I can't read it.

**Reader R2: the page's first screen, a secret expires soon (`extended`, not scrolled)**

1. **What is this page for?** It's a settings page for a deployment called "Acme Copilot." It connects the app to a git repository where its knowledge, skills and tools are stored.

2. **What would you do first?** The repository address and access token are already filled in, so I would click "Test connection" to check that they work. The yellow banner says a secret expires in 12 days, so I might click "Go to it" first.

3. **What do you expect to happen after that?** I expect a success or error message. The help text says it will also look for the folders and "fill in the versions," so I'd expect some fields lower on the page to fill in by themselves.

4. **What on this page do you not understand, or would you skip?**
   - The banner talks about an "app registration secret." That isn't the access token on this page, so I can't tell if it's urgent or how it relates to anything here.
   - I don't know what "fills in the versions" means. I can't see any version fields in the visible part of the page.
   - I would leave "Knowledge folder" and "Skills folder" alone. The help text says to change them only for a repository someone else set up.
   - The warning about changing the repository address is clear but a bit scary. I wouldn't touch that field.
   - "Open change requests will stop working" is unclear. I don't know what a change request is in this app.
   - The help text under "Skills folder" is cut off, so I can't read it.

**Reader R3: the section, one secret expired, one expiring (`open`; the same view "Go to it" lands on)**

1. **What is this page for?** It's an admin settings page for letting outside AI agents into a company knowledge repository ("Acme Engineering"). It sets what agents are told when they connect, and it manages the app registrations that agents like Microsoft Copilot use to sign in.

2. **What would you do first?** I'd click "Extend 1 year" on Acme Copilot. Its secret expired 5 days ago and sign-ins are failing, which affects 14 people.

3. **What do you expect to happen after that?** The red warning should go away and those 14 people should be able to sign in again. The page says extending keeps the same secret, so I don't expect to have to paste anything new into Copilot. After that I'd probably extend "Acme Copilot (test)" too, since its secret expires in 12 days.

4. **What on this page do you not understand, or would you skip?**
   - It's not clear whether "Save and continue" saves the description and the registrations or only the section above it. The button sits above "What agents are told", so I'm not sure an edit to the description gets saved.
   - The description box is grey and looks read-only. I can't tell if I'm allowed to edit it.
   - I'd skip the collapsed "Platform message". It's fixed, so there's nothing to do there.
   - The text cut off at the top ("Everyone sees the Cowork and claude.ai steps on External agent access") and the "Mark as not registered" button make no sense without the part above.
   - Under "New registration" I don't know what a redirect URL is or when I'd need one. It only says to leave it empty for Copilot.
   - I don't know what's behind the "⋯" menus. I'd guess delete or rotate the secret, but I'd leave them alone.

**Reader R4: "Show setup values" (`values`)**

1. **What is this page for?** It's an admin page for connecting an AI agent, "Acme Copilot (test)", to Microsoft Teams with OAuth. The popup lists the values to copy into the Teams Developer Portal's OAuth client registration form.

2. **What would you do first?** I'd open the Teams Developer Portal link in a new tab. Then I'd copy each field across with its copy button: Base URL, Client ID, Authorization endpoint, Token endpoint and Scope.

3. **What do you expect to happen after that?** I'd get stuck at the Client secret, because the popup doesn't show it. I'd have to close the popup and make a new secret from the "···" menu on the app's row. After that, I expect clicking Done and then "Save and continue" to finish setup so people can sign in.

4. **What do you not understand, or would skip?**
   - **Client secret:** I'm not sure if making a new secret breaks sign-in for the people already using it. One row says "14 people sign…", so I'd be nervous to do it.
   - **Which row is the test app:** There are two "Acme Copilot" rows behind the popup, one with "Secret expired" and one with a yellow warning dot. Neither one clearly says "(test)", so I can't tell which row this popup belongs to.
   - **Base URL:** I don't know which Teams field this goes into. The OAuth form doesn't obviously have a "Base URL" field.
   - **Scope "mcp":** I'd copy it without knowing what it means.
   - **Done vs. "Save and continue":** I can't tell if Done saves anything, or if I still need to click "Save and continue" behind the popup.
   - **"Mark as not registered":** I'd skip this button at the top. I don't know what it does.

**Reader R5: the secret dialog with its closed row opened, the busiest state (`reveal-values`)**

1. **What is this page for?** It's an admin settings page for registering an app called "Acme Copilot (EU)" so it can connect to an agent service. The pop-up gives me a new client secret plus the other OAuth values I need to paste into the Teams Developer Portal. The secret is only shown once.

2. **What would you do first?** I'd click the copy button next to the client secret and paste it into the Teams Developer Portal or a password manager. Then I'd copy the other five values (Base URL, Client ID, Authorization endpoint, Token endpoint, Scope) the same way.

3. **What do you expect to happen after that?** I'd click "Done: I've saved it", the pop-up would close, and I'd be back on the settings page. I'd expect the Acme Copilot (EU) row to show a valid secret now instead of "Secret expired". Then I'd probably click "Save and continue".

4. **What don't you understand, or would you skip?**
   - The first line, "Lost? ··· on its row, New secret.", is too short. I had to read it twice to work out that it means "if you lose it, open the ··· menu on that row and choose New secret."
   - "Token endpoint, also the Refresh endpoint" is a bit confusing. I'm not sure if the portal has a separate Refresh field where I paste the same URL.
   - I'd probably skip "Scope: mcp" at first because I don't know what it means. I'd only fill it in if the portal asked for it.
   - In the background, "Redirect URL, empty for Copilot" and "Mark as not registered" aren't clear to me. But they're hidden behind the pop-up, so I'd ignore them for now.

**Reader R6: a failed "Extend 1 year" (`extend-failed`)**

1. **What is this page for?** It's an admin settings page for a shared company knowledge base ("Acme Engineering") that AI agents connect to. You set the message agents get at the start of each session, and you manage the app logins (client ID and secret) for agents like Microsoft Copilot. The screenshot starts partway down the page, so I can't see the top.

2. **What would you do first?** I'd fix "Acme Copilot." Its secret has expired, and the red text says sign-ins are failing for 14 people. I'd click "Extend 1 year" on that row again.

3. **What do you expect to happen after that?** I expect the red error to go away and the row to show a new expiry date about a year out. The "1 secret expired" warning should disappear, and those 14 people should be able to sign in again without changing anything on their end, since extending keeps the same secret. If it fails again, I'd look in the "…" menu for another option, such as making a new secret.

4. **What on this page do you not understand, or would you skip?**
   - I'm not sure what "Save and continue" saves. It sits above the agent description, so I can't tell whether it covers the description and the app registrations too.
   - The cut-off line at the top mentions "Cowork and claude.ai steps" and "Mark as not registered." I don't know what that means without the rest of that section.
   - I'd skip the collapsed "Platform message," because it's fixed and I can't change it.
   - I'd skip "Acme Copilot (test)" for now. It still has 12 days left, though I'd extend it soon.
   - I'd skip "Helpdesk assistant," which is fine until 2027.
   - I'd skip "New registration," since I don't need a new app. I also don't know what a "Redirect URL" is for, apart from the hint to leave it empty for Copilot.

**The earlier readers, Z1 to Z6, as they came.** What they saw differs from this build in a few words, changed after them because of what they wrote: Z1 saw the line as "Acme Copilot: secret expired, so sign-ins fail." with a "Show" button (now "App registrations: the secret of Acme Copilot expired, so sign-ins fail." with "Go to it"); Z3 and Z4 saw "the ⋯ menu" and "the same ⋯ menu" (now "⋯ on its row"); Z4 saw the closed row end "also shown later" (now "also under ⋯ on its row"); Z5 and Z6 saw the redirect field as "Redirect URL, not for Copilot" (now "Redirect URL, empty for Copilot"; Z2 saw the current words).

**Reader Z1: the page's first screen, a secret expired (`first`)**

1. It is a settings page for a deployment. It mainly connects the git repository where the product keeps its knowledge, skills and tools. It also warns that something called "Acme Copilot" is broken right now: an expired secret is making sign-ins fail.

2. I would click "Show" on the red banner first. It is the only urgent thing on the page, and nobody can sign in until it is fixed. The repository already looks set up: the address is filled in and the token says "Saved".

3. I expect "Show" to open details about which secret expired and how to fix it. Ideally it gives me a field to paste a new secret, or a link to where I renew it. After that, I might click "Test connection" to check the repository still works.

4. I don't know what "Acme Copilot" is or which "secret" is meant. It seems unrelated to the repository section below it, so I can't tell where on this page I would fix it. "Show" is a vague label: show what? In the Test connection text, "fills in the versions" is unclear, because I see no versions anywhere. "Open change requests" means nothing to a newcomer. I would skip the Knowledge folder and Skills folder fields, since the help text says to change them only in an unusual case. I also can't see a Save button, so I'm not sure how changes are kept.

**Reader Z2: the section, one secret expired, one expiring (`open`)**

1. It is a settings page for how outside AI agents connect to a knowledge base. The top part sets the text every agent reads when it starts. The bottom part manages the sign-in apps (client ID and secret) that agents such as Microsoft Copilot use to get in.

2. I would click "Extend 1 year" on Acme Copilot. Its secret expired 5 days ago, sign-ins are failing, and 14 people use it. The red "1 secret expired" label points me there too.

3. I expect the expiry date to move a year ahead without the secret changing, since the page says "Extending keeps the same secret." The red warning should go away and those 14 people should be able to sign in again without anyone updating Copilot. After that I would probably extend "Acme Copilot (test)" too, because it runs out in 12 days.

4. I don't know what the "Platform message (fixed, sent first)" says, and I would skip it because I can't change it anyway. "Redirect URL, empty for Copilot" is unclear: I don't know what URL other apps would need or where I would find it. I can't tell what is behind the "..." menus. I would guess rotate, delete, or show the client ID, and I wouldn't know where to find the client ID otherwise. "Whatever it may read in the repository" is confusing, because I don't know which repository it means or why it matters. Last, I'm not sure whether the description box saves by itself or needs a save button that is off screen.

**Reader Z3: "Show setup values" (`values`)**

1. The page connects an outside AI assistant (here a Copilot built in Microsoft Teams) to this product, so people can sign in to the product from that assistant. The open dialog lists the values I need to type into the Teams Developer Portal for the "Acme Copilot (test)" registration.

2. I would open the Teams Developer Portal in another tab. Then I would use the copy buttons to paste each value (Base URL, Client ID, Authorization endpoint, Token endpoint, Scope) into the field with the same name there.

3. Once the portal has all the values, I expect the Copilot to be able to sign people in to this product and use it. I would click Done. I'd expect the registration in the list behind the dialog to show as working, with a count of the people who sign in through it.

4. Things I don't understand or would skip:
- The client secret has no value. I'm told to use "New secret in the same ... menu", but I can't tell which menu that is or where it is on the page.
- The first item in the list says "Secret expired" in red. I can't tell if that is the same "test" Copilot I'm setting up, or if I have to make a new secret before any of this works.
- I don't know what the scope "mcp" means. I would copy it without understanding it.
- I can't tell if Done is enough or if I also need to click "Save and continue" at the top.
- The "Redirect URL, empty for Copilot" box is confusing. I'd leave it empty and hope that's right.
- I'd skip the "What agents are..." section, "Platform message" and "Your description" behind the dialog. They don't look related to this step.

**Reader Z4: the secret dialog with its closed row opened, the busiest state (`reveal-values`)**

1. It is an admin page for registering apps, so an agent like "Acme Copilot (EU)" can connect and sign people in. The dialog gives me the client secret and the other connection values to put into the Teams Developer Portal. The secret is shown only this once.

2. I would click the copy icon next to the client secret and paste it straight into the Teams Developer Portal, or somewhere safe. Then I would copy the Base URL, Client ID, the two endpoints and the scope the same way.

3. Once everything is pasted into the portal, I would click "Done: I've saved it". I expect the dialog to close and "Acme Copilot (EU)" to show up in the App registrations list with a secret expiry date. After that, people in Teams should be able to sign in through Copilot.

4. These are the parts I don't understand or would skip:
- "Use New secret in the ··· menu": I can't see a ··· menu, because the dialog covers the list behind it.
- "Also shown later": I don't know where later. Because of that line I'd skip the other 5 values for now and come back when the portal asks for them.
- The "Save and continue" button behind the dialog: I can't tell if I still have to click it after Done, or if the registration is already saved.
- I don't know what Scope "mcp" means. I would just copy it.
- I don't know why Base URL is listed separately from the two endpoints.
- I'm not sure if "Token endpoint, also the Refresh endpoint" means I paste the same URL into two fields in the portal.
- In the list behind, one Acme Copilot shows "Secret expired" in red. I can't tell if this new EU one replaces it or is separate.

**Reader Z5: a registration form filled for another agent (`other`)**

1. It is an admin settings page for agents that connect to a knowledge base or workspace. The top part sets the text every agent gets at the start of a session. The bottom part manages the app registrations that agents like Microsoft Copilot use to sign in with a client ID and secret.

2. I would click "Extend 1 year" on "Acme Copilot". Its secret expired 5 days ago, sign-ins are failing, and 14 people use it. It is the only thing shown in red.

3. I expect the secret to get a new expiry date a year out, without the secret itself changing. The red "Secret expired" line and the "1 secret expired" warning should go away, and the 14 people should be able to sign in again without anyone updating their setup. After that I would probably extend "Acme Copilot (test)" too, since it expires in 12 days.

4. Things I don't understand or would skip:
- "Extend 1 year" on an expired secret. "Extending keeps the same secret" helps, but I am not sure a secret that has already expired can be brought back, or whether I need to make a new one. I also don't know if this is safe from a security point of view.
- The "..." menus. I can't tell what is in them (maybe new secret, copy client ID, delete). I would only open them if extending failed.
- "Platform message (fixed, sent first)". I can see it is fixed and I can't change it, so I would skip it.
- The "New registration" form. It is already filled in with "Helpdesk assistant (EU)" and a callback URL, so I can't tell if those are placeholders or real values someone typed. Nothing says what the URL field is for (I guess a redirect URL), and after I press Register I don't know where the client ID and secret will be shown. I would skip it for now.
- "Your description" looks greyed out, so I can't tell if I can edit it or how to save it.
- Helpdesk assistant has no Extend button. I guess that is because its secret is still good until 2027, but the page doesn't say so.

**Reader Z6: after "Extend 1 year", the success state (`extended`)**

1. It is a settings page for agents. You write a short description that every connecting agent is told at the start of a session, and you manage "app registrations": logins (client ID and secret) for outside agents like Microsoft Copilot. It shows when each secret expires and how many people use it.

2. I would click "Extend 1 year" on "Acme Copilot (test)", since its secret expires in 12 days and the badge at the top warns about it.

3. I expect that row to turn green and say something like "Extended to Dec 2027, nothing to change in the agent", the same as the first Acme Copilot row. The "1 secret expires soon" warning should go away. Nothing else should need changing, because the text says extending keeps the same secret.

4. 
- "Redirect URL, not for Copilot": I don't know what a redirect URL is, or when I would need one. I would leave it empty.
- I don't know what is behind the "..." menus. Delete? Show the secret? I would skip them.
- "Platform message (fixed, sent first)" is collapsed, so I don't know what it says. I'd probably skip it too.
- The description box is grey and looks read-only, so I can't tell if I can edit it here.
- After clicking Register, I'm not sure where I would find the client ID and secret, or whether they are shown only once.
- "Whatever it may read in the repository" is unclear. Which repository?

**How the answers compare with the task map.** Purpose and first action match for every reader of the section and of the red first screen, so row 1 passes. For row 5, counted inside the task area only (the line on the first screen, the section, or the open dialog) and only what was not understood. Not counted, as in the earlier rechecks: a closed menu the reader would skip; the page behind a dialog; context the admin has from their own click; what a button shows when it is pressed; the existing page outside the section; the name of a registration the admin made. Kept apart: the owner's decided designs and the place.

| Reader | State | Not understood, the builder's | Decided design or place | Not counted |
| --- | --- | --- | --- | --- |
| R1 | first screen, red | 1: what fixing it takes ("where the new secret comes from"); the section answers it once there | 0 | "Acme Copilot" is the admin's own registration (data). The form: versions, change requests, folders, cut help (existing page) |
| R2 | first screen, amber | 1: whether it is urgent and how it relates to the page (the amber line names no consequence) | 0 | Misnames the deployment "Acme Copilot". The form (existing page) |
| R3 | `open` | 1: the redirect URL field (F32) | 1, place: what "Save and continue" saves | "⋯" menus (would leave them). Description box, cut text at the top (existing page) |
| R4 | `values` | 0. Follows "close, then ⋯ on its row" | 1, decided: which field "Base URL" goes into. Place: Done against "Save and continue" | Whether New secret breaks sign-ins (its confirm says so on the click). Which row is which (behind). Scope (would copy it) |
| R5 | `reveal-values` | 0. Read "Lost? ⋯ on its row, New secret." twice, then understood it (F34) | 1, decided: "Token endpoint, also the Refresh endpoint" | Scope (would fill it if asked). Behind: redirect field, Mark as not registered |
| R6 | `extend-failed` | 1: the redirect URL field (F32) | 1, place: "Save and continue" | Would press Extend again (F23 verified). Cut text at the top |
| Z1 | first screen, older words | 2: what "Acme Copilot" and the secret are; "Show" is vague. Both addressed by the later words (the line now starts "App registrations:" and its button says "Go to it"); R1 on the new words keeps one | 0 | The form |
| Z2 | `open` | 1: the redirect URL field (F32) | 0 | Menus, description, "repository" |
| Z3 | `values`, older words | 1: which menu. Addressed by "Close this, then ⋯ on its row"; R4 on the new words follows it | 0 | Behind: which row, Save and continue, the redirect field. Scope |
| Z4 | `reveal-values`, older words | 2: the menu it cannot see; where "later" is. Both addressed by "⋯ on its row" and "also under ⋯ on its row"; R5 on the new words lists neither as not understood | 2, decided: Base URL apart from the endpoints; the token and refresh label | Save and continue (place). Which row it replaces (own click). Scope |
| Z5 | `other` | 1: once filled, nothing says what the URL field holds (F32) | 1, decided: whether reviving an expired secret is safe (the expiry design) | Filled values (own typing). Where the values show after Register (on the click). Menus |
| Z6 | `extended`, older words | 1: the redirect URL field (F32) | 0 | Where the values show after Register (on the click). Menus, description |

On the current words no reader lists more than one builder's item, so row 5 passes. The two readers who listed two (Z1, Z4) read words that have since changed, and the readers of the new words (R1, R5) no longer list them. The item that comes back is the redirect URL field: R3, R6, Z2, Z6 and Z5, one each (F32). Four readers of four states ask what "Save and continue" saves (R3, R4, R6 and earlier Z3, Z4); it is the form's button above the section, the place. It is a proxy for a first-time reader, not a user test.

**The best version.** Repairs, not a redesign. The shape is right and built.

- **First screen:** as drawn. The line, only while a secret needs the admin; "Go to it" also moves focus into the section (F31). The amber line keeps "12 days" together (F35).
- **The section:** as drawn, with the redirect field saying where its value comes from and keeping a visible name when filled (F32).
- **The secret dialog:** as drawn, with "Lost?" written as a short sentence (F34) and the closed row naming the right place for the agent (F33).
- **Show setup values:** as the owner decided.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `31f84cff`, on version 0.44.0. The mock page `mock-app-reg.html?s=<state>` on the dev server that was already running. The page is the product's real Deployment page on a stubbed `fetch`; the section is mounted through the page's `deploymentPanel` slot; the line is placed by the mock through a portal at the top of the page's content and is treated as part of the page.
- **States, all 20:** `today`, `open`, `open-no-expiry`, `long`, `other`, `menu`, `extending`, `extend-failed`, `extended`, `confirm-secret`, `confirm-remove`, `values`, `registering`, `register-failed`, `reveal`, `reveal-values`, `reveal-other`, `registered`, `empty`, `error`, each scrolled to the section. Also the first screen as it opens for every state where the line could differ (`first-*`), the whole page tall (`tall-open`, `tall-today`), "Go to it" by mouse and by keyboard, Register enabling, Escape on every dialog, a browser that refuses the clipboard, and the Tab order inside the section.
- **Widths:** 1440, 700 and 375, device scale 1, viewport height 900.
- **Task area for the budgets:** `[data-testid="app-registrations-row"]`; with a dialog open, the dialog; for the first screen, `[data-testid="app-registrations-notice"]`.
- **What is real and what is not:** the section is static. Each `?s=` value is one state; its buttons do nothing. "Go to it" works and was driven. The name and redirect fields respond. The two confirms close on Escape; the secret dialog and "Show setup values" do not (the first by design, the second because the mock gives it no close handler). A refused copy was simulated by withholding the clipboard permission.
- **Who audited:** a fresh reviewer who did not build the screen and did not write the earlier audits. Read: the first audit, the three rechecks, `STATUS.md`, the earlier cold-read answers, the code of the section, the mock entry and the Deployment page, and the sign-in library's client check. Every capture in this folder was taken by this reviewer.
- **Files:** `plan.json` retakes every state scrolled to the section. `plan-page.json` takes the first screens and the tall pages. `measures/` holds one file per state and width, plus `behaviour.json` (the jump, the keyboard, Register, Escape, row positions, the line's lines, the refused copy) and `geometry.json` (F02, F05, hint heights, the menu, the line's gaps, reduced motion), written by `check-behaviour.mjs` and `check-geometry.mjs` in this folder (run with Node where `playwright` resolves). `annotate-spec.json` redraws the marked pictures. The scripts are the skill's, run from a scratch folder.

## 3. Status per finding

Status words: fixed and verified; fixed but unverified; fixed but the fix broke something (the new finding named); partly fixed; open; decided by the owner; out of scope; no longer applies.

| ID | Priority | Status now | Acceptance check, as written | Result |
| --- | --- | --- | --- | --- |
| F01 | P1 | Fixed and verified | `area.toCopy` is 1 when the secret dialog opens; focus opens on "Copy client secret"; a reader says all but the secret can be got again | 1 to copy in `reveal` and `reveal-other` at three widths. Focus on "Copy client secret" in `reveal`, `reveal-values` and `reveal-other` at three widths. R5: "The secret is only shown once" and copies the other five |
| F02 | P2 | Fixed and verified | First registration above the name field and within 16px of the hint; the list leads the blurred section; in `error` the banner is first under the hint | 16px under the hint at three widths; name field 262px lower at 1440. In `error` the banner is 16px under the hint |
| F03 | P2 | No longer applies | No reader answers that the switch changes the list | The switch is gone (F27's fix). No reader reads anything as a filter |
| F04 | P2 | Fixed and verified | A reader of `extended` answers "no" to changing anything in Copilot; a reader of `open` no longer asks | Z6 (`extended`): "Nothing else should need changing". R3 and Z2 (`open`): nothing to paste into Copilot. Z5 still doubts that an expired secret can be brought back; a hint, and part of the decided expiry |
| F05 | P2 | Fixed and verified | No sideways scroll at 375; the name ends before the Extend button at 1440 and 700 | Ends at x 789, button at 801 (1440); 463 and 475 (700); no overflow at 375. Checked on the mock's own `long` sample, not the first audit's injected one |
| F06 | P2 | Fixed and verified | `lowContrast` holds no "Secret expires…" and no "expires soon" | None in any list state at three widths |
| F07 | P3 | Fixed and verified | Register disabled in `open`, enabled once a name is typed | Driven at three widths. The redirect address is optional now, so a name is enough |
| F08 | P3 | Fixed and verified | Three icons in one line; the last item names what it removes | Icons on x 752 at 1440; "Remove registration…"; the menu opens 5px under its button, inside the window at three widths |
| F09 | P3 | Fixed and verified | No reader of `open` asks what the count means | No reader of the current words asks (R3, R6, Z2, Z5, Z6) |
| F10 | P3 | No longer applies as written | Dates in one style | "5d ago", "Sep 2, 2027", "Dec 6, 2027", all from the product's formatter |
| F11 | P2 | Fixed and verified | Each state opens by URL at three widths | All 19 section states and the line open at three widths |
| F12 | P3 | Out of scope: the product's shared more-button | `lowContrast` lists no "⋯" | Still 2.61 to 1 |
| F13 | P3 | No longer applies | `lowContrast` lists no segmented option | The section has no segmented control now |
| F14 | P2 | No longer applies | A cold read of External agent access in its own audit | That page is unchanged from 0.44.0 and not part of this mock |
| F15 | P3 | Out of scope: the product's shared closed row | `smallTargets` empty in the dialog | Still 542 by 18 in the three secret dialogs at 1440 and 700 |
| F16 | P1 when raised | Decided by the owner (widened by the F21 decision) | Recorded in `STATUS.md` | 5 to copy in `values`, 6 in `reveal-values`, at three widths. Not counted |
| F17 | P1 when raised | Fixed and verified | The hint is one line at 1440; a reader of `reveal` does not ask where the secret goes | 19px at 1440 and 700, 38 at 375. R5 and R4 both name the Teams Developer Portal |
| F18 | P3 | Fixed and verified | In `extend-failed` the list starts where it does in `open`, 4 text sizes, the failure inside the first registration | 106px below the section top in both; 4 sizes plus the glyph; the failure on the first registration |
| F19 | P3 | Fixed and verified | In `extended` at 1440 the second Extend sits where it does in `open` | 202px below the section top in `open`, `extending` and `extended` at 1440 and 700; 339, 339, 340 at 375 |
| F20 | P3 | Fixed and verified | In `long` at 375 both names show two lines, no sideways scroll | Two lines, then cut, whole name in the title |
| F21 | P2 when raised | Decided by the owner and built as decided | The values list every field of the form Hexis supplies | As in the third recheck. R4 asks which field Base URL goes into: Microsoft's own label, decided |
| F22 | P1 when raised | Fixed and verified | A reader of `values` does not ask where the secret is; a reader of `reveal` says what to do if it is lost; both hints one line at 1440 | R4 (`values`): "close the popup and make a new secret from the '···' menu on the app's row". R5: "open the ··· menu on that row and choose New secret", after two reads (F34). Hints 19px and 18px at 1440 |
| F23 | P2 | Fixed and verified | The failure line ends in a next step; the list starts where it does in `open`; a reader says to press Extend again | "... Try again"; list position held; R6: "I'd click 'Extend 1 year' on that row again" |
| F24 | P3 | Judged to hold, as in the third recheck | In `open` at 700 the hint is 19px | 36px at 1440 and 700, one sentence per line, like the form's own card blurbs on this page |
| F25 | P3 | Fixed and verified | No ". ·" anywhere; one of "users" and "people" | No "·" in any state; "people" in the list and in the remove confirm |
| F26 | P3 | Out of scope: the product's shared dialog | The title at one y with the closed row shut and open | Still moves 177px (y 336 in `reveal`, 159 in `reveal-values`, 1440) |
| F27 | P1 when raised | Fixed and verified as written. A narrower question took its place: F32, caused by this fix | No reader lists the switch | The switch is gone. No reader lists it. Readers now ask what the redirect URL field is |
| F28 | P1 when raised | Fixed and verified | No reader of `open` or `extended` lists the count; list and confirm use one phrase | No reader lists it. "14 people sign in with it" and "The 2 people who sign in with it" |
| F29 | P2 | Fixed and verified | Focus at open reads "Copy client secret" in `reveal` and `reveal-values` at three widths | Passed at 1440, 700 and 375 (`focus` in the measures files) |
| F30 | P3 | Fixed and verified | No registration line starts or ends with "·"; the second Extend holds its place at 1440 | No "·" at all; 202px in all three states |
| F31 | P2 | New. Open | See F31 | |
| F32 | P2 | New, caused by F27's fix. Open | See F32 | |
| F33 | P3 | New, caused by the wording round after the third recheck. Open | See F33 | |
| F34 | P3 | New, caused by the same wording round. Open | See F34 | |
| F35 | P3 | New. Open | See F35 | |

**F04, the fact behind the words, checked again.** The sign-in library the product uses (`@modelcontextprotocol/sdk` 1.30.0, `dist/esm/server/auth/middleware/clientAuth.js`) refuses a client secret only while `client_secret_expires_at` lies before the moment of the request. Moving the date forward makes the same secret valid again. Read in the code, not run against a server.

## 4. The three most important conclusions

### 4.1 The line answers the place question for a mouse user

Measured: on the first screen at every width the line is the only coloured element and holds the only action ([blurred](annotated/squint-first-open-1440.png)). It names the section, the registration and the consequence. Reader R1 clicked it first and expected to land on App registrations; "Go to it" lands there, with the whole section and its first "Extend 1 year" in view at all three widths. When all is well nothing shows: the first screen of `empty`, `error` and `open-no-expiry` is pixel for pixel today's. The third recheck failed row 4 because 3.2 screens of scrolling stood between the admin and the expired secret; now one click does.

### 4.2 For a keyboard user the line goes nowhere

Measured at three widths: Enter on "Go to it" scrolls the page, but focus stays on the button above the view. The next Tab goes to the repository address and the page jumps back to the top. The rule broken is the team's own: "focus returns to the control that opened a layer", and in general, the keyboard goes where the eye is sent. This is the one thing between the screen and Ready to show, and it is a few lines in the mock (F31).

### 4.3 One question moved instead of going away

The agent switch is gone and no reader asks about it. But five readers in five states now ask what the redirect URL field is, when it is needed, or (once filled) what it holds. They all know to leave it empty for Copilot, so nobody is blocked; the field just never says where its value comes from, and its only name is a placeholder that disappears when typed in (F32, caused by F27's fix). The other new findings are small words: shorthand "Lost? ⋯ on its row, New secret." (F34), "for the portal" in the dialog for an agent that has none (F33), and a word alone at 375 (F35).

## 5. Task map, with the line

The earlier task maps stand for the section's own states. These rows are new or changed.

| Surface / state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Deployment as it opens, secret expired (`first-open`) | Admin | Learn that a secret expired, get there | The red line | "Go to it" | The section in view | The setup form | Keyboard focus does not follow (F31) |
| Deployment as it opens, secret expires soon (`first-extended`) | Admin | Learn that one runs out soon | The amber line | "Go to it", now or later | The section in view | The setup form | "days." alone at 375 (F35) |
| Deployment as it opens, all well or list failed (`first-today`, `empty`, `error`) | Admin | Nothing here | The form | None | None | None | None. Identical to today |
| After "Go to it" (`open`) | Admin | Get sign-ins working again | The form's blue "Save and continue" at 1440 and 700, then the red line in the section | "Extend 1 year" | `extended` | What agents are told | The form's button is the place, decided. Focus left behind (F31) |
| Section, add form (`open`, `other`) | Admin | Register an agent | The name field | Register | The secret dialog | The list | The redirect field has no name once filled and says nowhere where its value comes from (F32) |
| Secret dialog (`reveal`, `reveal-other`) | Admin | Save the secret | The secret | Copy, then "Done: I've saved it" | `registered` | The closed row | Shorthand hint (F34); "for the portal" for a non-Copilot agent (F33) |

## 6. New findings

Numbered after the last ID, F30. All are in the mock's own code.

### F31. "Go to it" moves the view but leaves keyboard focus behind; the next Tab jumps back to the top of the page (P2, Measured)

*Scope: the line at the top of the Deployment page. States with the line (`open`, `extended`, and every state where a secret needs the admin), all three widths.*

![After Enter on "Go to it", and after the next Tab, at 1440](annotated/pair-f31-keyboard-1440.png)

Tab from the page's top lands on "Go to it" first, which is right. Enter scrolls the page's container to the section. But focus stays on the button, now far above the view (2365px above it at 1440). The next Tab goes to the repository address field and the page scrolls back to the top. From there the first "Extend 1 year" is 19 Tab presses away, past the whole setup form. A screen reader user hears nothing after Enter, since nothing new has focus. The scroll is also animated when the reader has asked the system for reduced motion (22px moved 60ms after the click, under `prefers-reduced-motion: reduce`). For a mouse user the line works; for a keyboard user it does nothing useful.

**Smallest change:** in the line's click handler, after the scroll, move focus into the section: make the section's heading focusable with `tabIndex={-1}` and focus it, or focus the first "Extend 1 year". Scroll without animation when reduced motion is asked. No new element.

**Acceptance:** at 1440, 700 and 375: Tab once from the page's top, press Enter, press Tab. Focus is on the first "Extend 1 year" (or on the heading after Enter and on the first "Extend 1 year" after Tab), and the page's scroll position is the one the jump left (`check-behaviour.mjs`, its `keyboardGo` result in `measures/behaviour.json`). Under reduced motion the scroll position is final within one frame.

### F32. Readers cannot tell what the redirect URL field is, and once it is filled nothing names it (P2, Observed in five cold reads, caused by F27's fix)

*Scope: the add form. Every state with it, all widths.*

![The field, empty, at 1440](annotated/f32-redirect-open-1440.png)

![The same field filled, at 1440](annotated/f32-redirect-other-1440.png)

R3: "Under 'New registration' I don't know what a redirect URL is or when I'd need one. It only says to leave it empty for Copilot." R6: "I also don't know what a 'Redirect URL' is for, apart from the hint to leave it empty for Copilot." Z2: "I don't know what URL other apps would need or where I would find it." Z6 (older words): "I don't know what a redirect URL is, or when I would need one." Z5, with the form filled for another agent: "Nothing says what the URL field is for (I guess a redirect URL)." Every reader knows to leave it empty for Copilot, so the lead job is not blocked. What is missing is where the value comes from (the other agent's own settings), and a name that stays when the field is filled: the only visible name is the placeholder. The field has an accessible name, so a screen reader is fine. Each reader lists it once, so row 5 still passes; it is the item that comes back most.

**Smallest change:** give the two fields visible labels above them, as the form cards on this page do, and let the redirect label say where its value comes from, for example "Redirect URL, from the agent's settings (not for Copilot)". Keep the field and its place; no new control.

**Acceptance:** in `open` and `other` at 1440, both fields carry a visible name that stays when the field is filled; a fresh reader of `open` and one of `other` do not list the redirect URL under question 4.

### F33. The secret dialog for an agent that is not Copilot says "for the portal" (P3, Observed by reading the page, caused by the wording round after the third recheck)

*Scope: the secret dialog, `reveal-other`, all widths.*

![The secret dialog for Helpdesk assistant at 1440](annotated/f33-reveal-other-1440.png)

For Helpdesk assistant the hint rightly says "For the agent's OAuth settings." The closed row under it says "The other 5 values for the portal, also under ⋯ on its row", but no portal applies to this agent: the Teams Developer Portal is Copilot's. The summary text is the same for every registration (read in the code). No reader saw this state. An admin registering another agent may go looking for a portal.

**Smallest change:** name the place from the registration in the closed row, as the hint already does, or drop "for the portal" ("The other 5 values, also under ⋯ on its row").

**Acceptance:** the text of `reveal-other` holds no "portal"; `reveal` still names the Teams Developer Portal once.

### F34. Two dialog lines are shorthand: "Lost? ⋯ on its row, New secret." (P3, Observed in one cold read, caused by the wording round after the third recheck)

*Scope: the secret dialog (`reveal`, `reveal-values`, `reveal-other`) and the secret's line in "Show setup values". All widths.*

![The secret dialog at 1440, the two lines marked](annotated/f34-reveal-1440.png)

R5: "The first line, 'Lost? ··· on its row, New secret.', is too short. I had to read it twice to work out that it means 'if you lose it, open the ··· menu on that row and choose New secret.'" R5 got there, and R4 followed the same recipe in "Show setup values", so this does not count against row 5. But the lines have lost their verbs: "Lost? ⋯ on its row, New secret.", "also under ⋯ on its row", "Lost? Close this, then ⋯ on its row, New secret." The house style asks for short plain sentences.

**Smallest change:** write each as a short sentence with its verb, for example "Lost it? Use New secret in the ⋯ menu on its row." Keep each hint to one line at 1440 and 700 (shorten "For Teams Developer Portal, OAuth client registration." to the portal's name if needed; the link in "Show setup values" carries the rest).

**Acceptance:** a fresh reader of `reveal` repeats what to do if the secret is lost after one reading; both hints are 19px tall at 1440 and 700.

### F35. At 375 the amber line leaves "days." alone on its last line (P3, Measured)

*Scope: the line, a secret expires soon (`extended`), 375.*

![The amber line at 375](annotated/f35-amber-375.png)

"App registrations: the secret of / Acme Copilot (test) expires in 12 / days." The team's rule: a phrase breaks only where it reads well, never leaving one word alone on its line. 375 is a stress test, so this is polish.

**Smallest change:** join the number and its unit with a non-breaking space ("12 days").

**Acceptance:** in `extended` at 375 the line's last line holds more than one word (`notice-extended` in `measures/behaviour.json`).

## 7. The look: colour, spacing, type, separation

![The first screen at 1440, blurred](annotated/squint-first-open-1440.png)

On the first screen the eye lands on the page title and then the red band of the line, the only colour on the screen. That is the task map's first focus for an admin with an expired secret. The amber band does the same, more quietly ([blurred](annotated/squint-first-extended-1440.png)). At 375 the line takes three lines and still leads ([blurred](annotated/squint-first-open-375.png)).

![The view after "Go to it" at 1440, blurred](annotated/squint-open-1440.png)

After the jump, at 1440 and 700, the eye lands first on the form's blue "Save and continue" above the section, then on the section's title and its red line. That button is the page's own, 272px above the section, and in view because the section is last on the page and the scroll stops there (the place, section 12). Inside the section the expired registration leads.

![The secret dialog, blurred](annotated/squint-reveal-1440.png) ![Show setup values, blurred](annotated/squint-values-1440.png)

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale; with a dialog open most of the picture is the scrim):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `first-today` | 44.0% | 54.8% | 0.0% | none |
| `first-open` | 41.6% | 57.1% | 0.0% | red 0.04 (the line's text) |
| `first-extended` | 41.6% | 57.0% | 0.0% | none counted; the amber band is pale |
| `open` (the view after the jump) | 49.3% | 48.8% | 0.4% | blue 0.37 (Save and continue), red 0.02, amber dot |
| `extended` | 49.3% | 48.8% | 0.4% | blue 0.37, amber dot |
| `reveal` | 8.0% | 2.4% | 0.7% | blue 0.65 (Done) |
| `values` | 15.2% | 9.7% | 0.3% | blue 0.29 (the scrimmed Save and continue) |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Red | A secret expired (the line, the section status, the row), a load or an action failed, a destructive item | One meaning: a problem or a loss |
| Amber | The line's band and the dot before "expires soon" | One meaning: runs out soon. Never a text colour |
| Green | "Extended to ..., nothing to change in the agent" | One meaning: it worked |
| Blue | The form's "Save and continue"; the secret dialog's "Done" | The main action, two owners in one view after the jump (the place) |
| Grey `#73706a` | Hints, meta, placeholders | Passes |
| Faint grey `#a3a099` | The more-button glyph; the page's "WHAT AGENTS ARE TOLD" | 2.61 to 1 (F12, shared; the label is the existing page) |

The line's text passes contrast in both tones (not in `lowContrast`). What to change: nothing.

**Spacing by relationship** (read from the boxes at 1440):

| Relationship | Expected | In use | On the page's own cards |
| --- | --- | --- | --- |
| Title row to the line; the line to the first card | the page's own | 33; 32 | 40 between cards |
| Inside one registration (name, state, facts) | 4 to 8 | 0 to 2, the lines touch | About 4, label to field |
| Hint to list; list to "New registration"; label to fields | 8 to 16 | 16; 16; 6 | Blurb to first field 24 |
| Padding of the card | 24 | 24 | 24 |
| Between cards | the page's own | 40 under "What agents are told" | 40 |

No change asked.

**Type:** the line: 13.5 (the product's banner text) and 11.5 (its tiny button). The section: 15 semibold (title, as the form's cards), 13 medium (names, Register), 12.5 (hint, buttons, dialog values), 11.5 (state and facts lines, "New registration", dialog labels), 14 (only the "⋯" glyph), 13.5 (only the Register failure banner). The smallest text a reader must read is the 11.5 facts line, in the muted text colour, which passes. No change asked.

**Separation.** The line is one tinted band with no border. The section is one card with an outlined list, dividers between registrations and outlined controls: 6 bordered boxes in `open` (the list, the two Extend buttons, the two fields and Register). The section adds no shadow to the page (2 shadows on the page with it and without it).

**Proportion.** On the first screen the line takes 49px of 900 at 1440 (5%), 80px at 375. After the jump the section takes 427px of 900 at 1440 and 700 and 654 of 900 at 375.

## 8. Craft

- **Lines:** fine. The line's left and right edges match the form's cards (313 to 985 at 1440). Both Extend buttons on x 801, all more-buttons on one line, menu icons on x 752.
- **Matching sizes:** fine. Name field, redirect field and Register 36 high; Extend 28 and more-button 28; "Go to it" 61 by 25.
- **Menus:** fine. Every item has an icon; the destructive one names what it removes; it opens 5px under its button and stays in the window at three widths.
- **Nothing left behind:** not reached for the menu (static). The confirms close on Escape. "Show setup values" stays open on Escape in the mock (no close handler); not judged.
- **Same kind, same style:** the line is the product's banner with the same tiny outlined button as the section's own Retry. The page's own load-failure banner uses a small outlined "Try again"; one size apart, both the product's.
- **Hover and focus:** one ring per Tab stop in the section. After "Go to it" focus is left behind (F31).
- **Words at the edges:** "days." alone at 375 (F35). In `extend-failed` at 375 the failure line wraps to two lines and the next Extend moves 16px down; the failure state, at phone width, noted only.
- **Reachable without scrolling:** from the first screen, one click. Inside the section, yes at every width.

**Measured, no finding:**

- No sideways scroll and no cut text in any state at any width, the line included. The long-name sample in the line wraps at its hyphens: two lines at 1440 and 700, five at 375.
- No em dash or en dash in any text of the line, the section or its dialogs, in any state (scanned).
- No control without an accessible name. No control under 24px in the section or the line; in the secret dialogs the closed row is 18px tall (F15).
- Tab order in `open` follows the picture: per registration the fix and the menu, then the name and the redirect field; Register is skipped while off. From the page's top, "Go to it" is the first stop.
- The line shows only while a secret has expired or expires soon. In `extending` and `extend-failed` it still says expired; after a successful extend (`extended`) it names the next one in amber. In `empty`, `error` and `open-no-expiry` the first screen is identical to today's.
- The line carries `role="status"`.
- A refused copy says "Your browser did not allow copying. The text is selected: press ⌘C or Ctrl+C." with the secret selected, still there after 2.9 seconds ([picture](screenshots/x-reveal-copy-refused-1440.png)).
- The name field takes at most 200 characters.
- In the product's code only the three mock files differ from 0.44.0.

## 9. What our principles lack

The earlier tables stand. Lines to add:

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| A control that sends the reader somewhere on the page also sends the keyboard focus there | The team's UI heuristics, actions and their results (beside "focus returns to the control that opened a layer") | F31 |
| A field keeps a visible name when filled; a placeholder may add an example, never be the only name | The team's UI heuristics, words | F32 |
| When a label names a place, it names it from the object, in every variant of the dialog | The product's UX principles page, words | F33 |
| Shortening a hint keeps its verb | The team's UI heuristics, words | F34 |

Each is a proposal for its own change, after asking the owner.

## 10. What to try with real people

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "People say Copilot stopped signing them in this morning. Fix it." (starting from the app's home) | Do they open Deployment? Do they use the line, or scroll? |
| The same, with the keyboard only | Where does focus go after "Go to it"? |
| "Register a helpdesk agent that is not Copilot." | Do they know what goes in the redirect URL field and where to get it? |
| "Your secret is lost. Get the agent working again." | Do they find New secret from the dialog's words alone? |

The audit cannot answer these. It names them.

## 11. Ranked work

**Pass 1, structure:** none.

**Pass 2, truth and the keyboard:** F31 (focus follows "Go to it"; the only change the verdict needs). F33 (the right place in the dialog for another agent).

**Pass 3, words:** F32 (the redirect field's name and source), F34 (verbs back).

**Pass 4, craft:** F35 ("12 days" together).

**Outside the mock, report only:** F12, F15, F26.

After the repairs: retake `plan.json` and `plan-page.json`, run the keyboard check in F31's acceptance at three widths, then a quick check with fresh readers of `open`, `other` and `reveal-other`. That quick check is enough for the verdict if F31 is the only change; a full recheck is not needed for one handler.

## 12. Decisions for the owner

**Decided, and not counted against any row:** the place (the Deployment page, after "What agents are told", admins only); the line at the top, only while a secret has expired or expires soon, naming the registration, with "Go to it"; the five setup values with one copy button each, in the order and with the labels of Microsoft's form (F16, F21); the name "App registrations"; expiry of one year with "Extend 1 year".

**For the record, once, not counted.** The view "Go to it" lands on at 1440 and 700 still holds the form's blue "Save and continue", 272px above the section, and it leads the blurred picture ([landing](annotated/landing-open-1440.png)). That follows from the place: the section is last on the page, so the scroll stops with the section in the lower half. Readers R3, R4 and R6 (and Z3, Z4 before them) asked whether "Save and continue" applies to the section. Nobody pressed it instead of "Extend 1 year". The third recheck raised the place with this evidence, and the owner chose the line. No action is asked; if it ever matters, the cheapest answer is outside the mock (the form's button says what it saves).

**A hint, not a finding.** R2, on the amber line: "I can't tell if it's urgent or how it relates to anything here." The red line says what fails; the amber one only says when. If the owner wants the amber line to carry its consequence too ("expires in 12 days, then sign-ins fail"), it is a few words. One reader only.

**Still open and the owner's, not a finding:** which existing clients the list shows. No reader raised it.

## 13. Limits

- This is an expert inspection of a mock. It is not a user test.
- The mock is static. Not reached, and so not passed: that the clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…", "Remove registration…" and Retry; the page after a removal; whether the green line stays for the session; whether the line updates the moment a secret is extended; Undo; where focus goes when the menu or a dialog closes after a real click; Escape and arrow keys in the menu; Escape in "Show setup values"; a highlight left behind after the menu closes. "Go to it" is the one action that works, and it was driven.
- Rows 6 and 8 are passed on what the drawn states say and measure, a judgment from pictures.
- Cold reads R1 to R6 were run by this reviewer with fresh models, no context and no instructions file, one picture each, the bar's four questions. Z1 to Z6 were run before this recheck by others and are used as raw evidence. Nobody read `other`, `reveal`, `reveal-other`, `extended` or the menu in this exact build; the first screen at 375 had no reader.
- The line is placed by the mock through a portal at the top of the page's content. In the product the page would render it there; the place and gaps measured here are the mock's.
- In the mock "What agents are told" shows no Edit button: the page offers it only with a workspace context, which the mock does not provide. Readers took the description for read-only. It is outside the task area and not a finding.
- The fact behind "Extending keeps the same secret" was read in the library's code, not run against a server. Microsoft's form was not opened in this recheck; the third recheck checked it.
- The mock page has no app top bar and no sidebar, so how an admin reaches Deployment was not judged.
- Contrast figures are computed from the page's styles.
- Chromium only. No Firefox, no Safari, no real phone, no screen reader, no zoom, no dark theme.
- The capture script is the skill's, with the earlier reviewers' local changes, run from a scratch copy whose only change is a 150 ms wait for a box that is not on the page. Two small scripts written for this recheck, `check-behaviour.mjs` and `check-geometry.mjs`, wrote `measures/behaviour.json` and `measures/geometry.json`.
- Captures identical to another capture (the first screen of `empty`, `error`, `open-no-expiry` and `today`; of `open`, `extend-failed` and `registered`; the view after the jump against `open`) were removed after the check; their measures are kept. Pictures were recompressed without loss.
- The reviewer changed no code, did not build the screen, and saw none of the builder's notes or pictures.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.
