# UX audit, sixth recheck: Hexis, Deployment page, proposed "App registrations" section and the line at the top (mock)

**tl;dr:** Ready to show. The last round's word repairs hold: the secret dialog names the page in the portal again, its closed row says where the values are, "Show setup values" names the menu on the row, and the two label levels differ. Every row of the bar passes on this build, measured and driven at three widths, with fresh cold reads. Two of the builder's word problems remain and are worth one short round, but neither fails a row: after New secret the closed row still says "Paste these too" for values that did not change (F41, P2), and the redirect field still raises a question (F32, P2). Nothing open is the owner's to decide.

**Verdict:** Ready to show, 8 of 8. Row 5, which failed the fifth recheck, passes: no fresh reader lists more than one of the builder's items, and the help words are inside the budget. Open findings: F41 and F32 (P2), F42 and F43 (P3). None fails a row.

**The one thing:** An admin sees which outside agents sign in with a client ID and secret, sees when a secret runs out, and repairs or replaces it without database access.

**The aim:** "A proper interface ... where an admin can set these registrations up, see when a secret expires, extend it or issue a new one", as a section on the Deployment page after "What agents are told", admins only, with one line at the top of the page while a secret has expired or expires soon (the owner's decisions). **Met?** Yes. All four jobs are drawn with their confirm, waiting, failure and result states.

**Keep:**
- The line at the top as decided, now with its consequence in amber too ("then sign‑ins fail"), and "Go to it" moving focus to the section, so the next Tab lands on "Extend 1 year".
- The section: the list first, the add form last, no choice before the action, two lines of plain facts under each name. "Extending keeps the same secret." (every reader of `open` and `other` used it).
- The secret dialog's two hint lines, one sentence each, and the closed row's "Also under ⋯ on its row": the targeted reader named the menu on the row.
- "Show setup values": "in the ⋯ menu on its row", followed by both readers.
- "New registration" as a group label (medium, ink), the field labels small and muted under it.

**Cut list:** Nothing.

**Move list:** Nothing.

**Fix list** (not needed for the verdict; all the builder's, none needs the owner):
1. F41: in the dialog after New secret, stop telling the admin to paste values that did not change.
2. F32: make the redirect field's label and placeholder say one thing, in words about what the admin has.
3. F42: keep "is there" together at 375.
4. F43: give the portal's address in the secret dialog, as plain text so focus still opens on Copy.

## 1. The bar

| # | Row | Result | Evidence |
| --- | --- | --- | --- |
| 1 | One thing | Pass | Readers of the red first screen (W1 at 1440, W11 at 375) name a deployment settings page with an urgent sign-in problem and take "Go to it" first; the amber reader (W2) deals with the warning first. Readers of the section (W3 `open`, W4 `other`) click "Extend 1 year" on Acme Copilot and expect nothing to change in Copilot. Readers of the secret dialogs (W5 to W8, W12) copy the secret first. Matches the task map. |
| 2 | Aim met | Pass | Set up, see expiry, extend and new secret are drawn with confirm, waiting, failure and result at three widths. The line is built as the owner decided ([red and amber](annotated/pair-first-red-amber-1440.png)). Only the mock files differ from 0.44.0 (`git diff cc0e5b43 3c59ae4b`, outside the audit folders: `mock-app-reg.html`, `mock-app-reg.tsx`, `AppRegistrationsSection.tsx`); since the fifth recheck only the section file changed. |
| 3 | One reader, one job | Pass | The section and its line render only in the page's admin branch (read in `DeploymentPage.tsx`). The line names one job; the section leads with it; adding waits last. |
| 4 | One focus | Pass | First screen: the line is the only coloured element and the only action ([blurred](annotated/squint-first-open-1440.png)). Section: 0 choices, 0 to copy, 0 filled, 2 kinds of outlined action. Secret dialogs: 1 to copy, 1 filled. Five and six to copy in the two decided states are not counted. The form's blue "Save and continue" in view after the jump is the place, not counted. |
| 5 | Little to read | Pass | Help words: 22 in the section, 33 to 36 counted in the secret dialogs (labels included), 11 or 15 in the line. No fresh reader lists more than one of the builder's items inside the task area (table below): W3 one (F32), W5 one (F43), W8 and W12 one each (F41), everyone else none. Counted per reader, as every earlier recheck did. |
| 6 | Actions tell the truth | Pass, on drawn states | "Go to it" goes to the section and takes focus there (driven, mouse, Enter and Space, three widths). Register is off until a name is typed (driven). Both costly menu actions have a named confirm that says what stops working. The new "Sign‑ins fail until it is there." agrees with the New secret confirm. "Also under ⋯ on its row" is true ("Show setup values" is in that menu). "Paste these too" after New secret asks for work that is not needed (F41): it misleads about effort, not about a consequence, and nothing is lost, so it is judged P2 and not a row failure. A refused copy keeps its message and selects the secret (driven). |
| 7 | The edges hold | Pass, polish only | Keyboard: Tab, Enter or Space on "Go to it", then Tab lands on the first "Extend 1 year" at 1440, 700 and 375, the scroll held ([before and after the Tab](annotated/pair-keyboard-1440.png)); under reduced motion the jump is final at once. No sideways scroll and no cut text in any of 60 state captures. Long names wrap in the line (five lines at 375) and clamp in the list. Empty and error are clean. Focus opens on "Copy client secret" in all three secret dialogs at all widths. Polish: "there." alone on its line at 375 in the dialog after New secret (F42). |
| 8 | Craft and consistency | Pass, polish only | The line is the product's banner in the form's column (313 to 985 at 1440), 33px under the title, 32px above the first card. Extend buttons on x 801, menu icons on x 752, fields and Register 36 high and bottom-aligned. The group label now differs from the field labels and sits 8px over them, 16px under the list (F39 repaired). Polish: F42. |

This is a review rubric, not a usability score or a customer verdict.

| Budget (worst state named per line) | Here | Sibling card on this page (Marketplace, read from the picture) | "What agents are told" (read from the picture) | Pass at |
| --- | --- | --- | --- | --- |
| Reading load, words of help (`open`; `reveal-other`; `values`; the line) | 22 in the section (hint 20, "New registration" 2; 87 counted with list data and field labels); 36 counted in the dialog after New secret (33 after Register), labels included; 53 counted in "Show setup values", most of them the labels of the decided values; 11 (red) or 15 (amber) in the line | about 60 | 33 | 40 |
| Sentences of help per group (`open`, `reveal`, `values`) | 2 in the section, one per line at 1440 and 700; 2 in the secret dialog, one per line; "Show setup values": one hint line plus the secret's two-line note; 1 in the line | 3, plus a status line | 2 | 1 |
| Choices before the action (`open`) | 0 | 0 | 0 | 1 |
| Things to copy in view (`reveal`; `values`, `reveal-values`) | 0 in the section, 1 in the secret dialogs. 5 and 6 in the two decided states, not counted | 0 | 0 | 1 (fails at 3) |
| Kinds of filled action (`reveal`; first screen; view after the jump) | 0 in the section and the line; 1 in the secret dialogs. The form's "Save and continue" is in view above the section after "Go to it" (outside the area, the place) | 0 | 0 | 1 |
| Outlined actions competing (`open`, `extending`, `error`) | 2 kinds (Extend 1 year, Register; Retry and Register in `error`); `extending` shows "Extending…", the waiting state of the same action. The line: 1 | 1 | 0 | 2 |
| Text sizes (`register-failed`) | 4 in every list state (15, 13, 12.5, 11.5) plus the 14px "⋯" glyph; 5 with the Register failure banner (13.5). The line: 2. Secret dialogs: 3 | not measured | not measured | 4 |
| Screenfuls for the lead job (`open`) | One click on the first screen, then the section is 451px of 900 at 1440 and 700 and 700px at 375, all of it in view. The page is 3.77, 3.80 and 4.78 screens | part of the same page | same | 1 (fails above 1.5) |

Between pass and fail the auditor decides. Two sentences of help, one per line, hold, as in every earlier recheck: the page's own cards carry longer blurbs. The fifth text size is the product's own failure banner, shown only in that state.

**How row 5 was counted, plainly.** The bar says more than one item not understood fails the row. The earlier rechecks counted that per reader, and so does this one. Counted across all readers instead, three distinct items of the builder's are each not understood by someone (F32, F41, F43), and the row would fail. The per-reader reading is the one that does not punish running more readers, and each of those three items is a finding with its own fix below.

### Cold reads

**This recheck's readers, W1 to W12, and targeted readers Q1, Q2, Q3a and Q3b:** fresh models started with the local `claude` command, each in a new empty working folder with a new empty home folder, no instructions file, standard input closed, extra-directory settings unset, one picture copied in as `screen.png`, and the bar's four questions, nothing else (the Q readers got one question each instead, written below). They read this build (commit `3c59ae4b`). A first run of W3 to W10, Q1 and Q2 was thrown away unread: its runner created each answer file inside the reader's own folder before the reader started, and the file names carried the state names. They were run again with every answer written outside the readers' folders; after the run each folder held only `screen.png`. Only the second run is used.

**The builder's readers, M1 to M6:** given to this reviewer, read the build one small round back; printed as they came. What differs from this build: M1 and M2 saw the list behind the dialog without the new registration; M3 saw the first hint line without "Sign‑ins fail until it is there."

**Reader W1: the page's first screen, a secret expired (`open`, not scrolled, 1440)**

1. **What is this page for?** It's a settings page for a deployment. You use it to connect one git repository that stores the app's knowledge, skills and tools. It also shows a red warning: the secret for "Acme Copilot" has expired, so sign-ins fail.

2. **What would you do first?** I'd click "Go to it" on the red banner. Broken sign-ins seem more urgent than anything else on the page.

3. **What do you expect to happen after that?** I expect to land on an App registrations page where I can create or paste a new secret for Acme Copilot. Then the banner should go away and sign-ins should work again. After that, I'd come back and click "Test connection" to check that the repository is still fine.

4. **What don't you understand, or would skip?**
   - I'm not sure how "App registrations" relates to this page. The banner seems to be about a different section.
   - "Fills in the versions" isn't clear. I don't see any versions field.
   - I'd skip the Knowledge and Skills folder fields. The help text says to change them only for a repository someone else set up.
   - I'd leave the repository address and access token alone. One is already filled in, the other is already saved, and the warning says changing the address can break things.
   - "Change requests" isn't explained. I'm guessing it means pull requests.
   - The text under the Skills folder is cut off, so I can't read the rest of it.

**Reader W2: the page's first screen, a secret expires soon (`extended`, not scrolled, 1440)**

1. **What is this page for?** It's a settings page for a deployment. It connects the app to the git repository where its knowledge, skills and tools are kept.

2. **What would you do first?** I'd deal with the yellow warning before anything else. It says a secret expires in 12 days and then sign-ins will fail, so I'd click "Go to it". If I only came here to set up the repository, I'd click "Test connection" first. The address and token already look filled in, so I'd want to check they still work.

3. **What do you expect to happen after that?** "Go to it" should take me to the app registration page, where I can renew the secret. "Test connection" should tell me whether the address and token work, and fill in the folders and versions. It might also tell me if something is missing.

4. **What on this page do you not understand, or would you skip?**
   - I'd skip the Knowledge folder and Skills folder fields. The help text says to change them only for a repository someone else set up.
   - I'd leave the repository address alone. The warning says changing it doesn't move anything over, and it could break open change requests. That makes me nervous to touch it.
   - "Fills in the versions" isn't clear. I don't know which versions it means, and I can't see where they appear.
   - The token field says "Saved", but I can't tell if the saved token still works or when it expires.
   - The warning is about "Acme Copilot (test)". I'm not sure if that's this deployment or a different one, and the page doesn't explain what an "app registration" is.
   - The text under the Skills folder is cut off at the bottom of the screenshot, so I couldn't read it.

**Reader W11: the page's first screen, a secret expired, at 375 (`open`, not scrolled)**

1. **What is this page for?** It sets up where the app keeps its knowledge, skills and tools. That place is a git repository. You give it the repository address and an access token, then test the connection.

2. **What would you do first?** I'd click "Go to it" on the red banner. It says sign-ins fail because the Acme Copilot secret expired, and that sounds more urgent than anything else on the page. If I were only here for the repository, I'd click "Test connection". The address and token already look filled in.

3. **What do you expect to happen after that?** "Go to it" should take me to the app registration page so I can renew the secret. "Test connection" should tell me whether the address and token work. Then it should show the folders it found and fill in version numbers below the button.

4. **What I don't understand or would skip:**
   - The red banner talks about "App registrations" and "Acme Copilot", which have nothing to do with this section. I'm not sure if it blocks this page or is just a general alert.
   - "The rest fills itself in" is vague. I don't know what "the rest" is.
   - "Looks for the folders below" points to folders I can't see. They must be further down the page.
   - "Fills in the versions" is unclear. Versions of what?
   - I'd leave the repository address alone. The warning says to change it only if the repository was moved or renamed.
   - I'd skip the access token field too. It says "Saved", so I don't need to touch it unless the test fails.

**Reader W3: the section, one secret expired, one expiring (`open`; the view "Go to it" lands on)**

1. **What is this page for?** It's a settings page for a shared knowledge base, like a company repository of processes and runbooks, that AI agents connect to. On it you set the description agents get at the start of each session, and you manage the app logins that agents like Microsoft Copilot use to sign in.

2. **What would you do first?** I'd click "Extend 1 year" on "Acme Copilot." It's the only thing marked urgent: the red text says its secret expired 5 days ago and sign-ins are failing for 14 people.

3. **What do you expect to happen after that?** The red warning should go away and show a new expiry date about a year out. Those 14 people should be able to sign in again, and I shouldn't have to change anything in Copilot, because the page says "Extending keeps the same secret." I'd probably extend "Acme Copilot (test)" next, since it expires in 12 days.

4. **What don't I understand, or would I skip?**
   - **"Save and continue"** sits above the agent description and the app registrations. I can't tell if it saves the sections below it or only the ones above. I also don't know if "Extend" takes effect right away or needs that button.
   - **The description box** is greyed out, so it looks read-only. I'm not sure if I can edit it here.
   - **The redirect URL field** says "leave empty for Copilot," but the grey hint text says "From the agent's settings." Those two seem to contradict each other.
   - **"Register"** looks disabled. I guess it turns on once I type a name, but nothing says so.
   - **The "…" menus** don't hint at what's inside. I'd guess delete or rotate the secret, but I'd skip them.
   - **"Platform message (fixed, sent first)"** is folded shut. I'd skip it, since I can't change it anyway.
   - **"Mark as not registered"** at the top is cut off, so I don't know what it applies to.

**Reader W4: a registration form filled for another agent (`other`)**

1. **What is this page for?** It's a settings page for a shared knowledge repository that AI agents connect to. It sets the description agents get at the start of each session, and it manages the app registrations (client ID and secret) that agents like Microsoft Copilot use to sign in.

2. **What would you do first?** I'd click "Extend 1 year" on Acme Copilot. Its secret expired 5 days ago, so sign-ins are failing for 14 people.

3. **What do you expect to happen after that?** The red "expired" warning should go away and show a new expiry date about a year out. Those 14 people should be able to sign in again without anyone changing settings, because the page says extending keeps the same secret. I'd then extend "Acme Copilot (test)" too, since it expires in 12 days.

4. **What don't I understand, or would skip?**
   - **"Save and continue" is in an odd place.** It sits above the description and the app registrations. I can't tell if it saves edits to the description below it, or only the section above.
   - **The description box looks greyed out.** I can't tell if I'm allowed to edit it.
   - **The "New registration" fields already have text in them** ("Helpdesk assistant (EU)" and a callback URL). I don't know if that's example text or real values someone typed. I'd worry about clicking Register by mistake.
   - **"Mark as not registered"** at the top is cut off, so I don't know what it does. I'd leave it alone.
   - **The "…" menus** hide options I can't see. I'd skip them unless I needed to delete or rotate a secret.
   - **"Platform message (fixed, sent first)"** is collapsed. I'd skip it because I can't change it anyway.

**Reader W5: the secret dialog after Register (`reveal`)**

1. **What is this page for?** It's a settings page for connecting AI agents, like a Copilot in Microsoft Teams, to a company knowledge repository. You set the description agents see and register apps that are allowed to sign in. Right now a popup is showing the client secret for a new app called "Acme Copilot (EU)", and it will only be shown once.

2. **What would I do first?** I'd click the copy icon next to the secret and paste it somewhere safe. Most likely that's the Teams Developer Portal, or a password manager if I'm not ready yet.

3. **What do I expect next?** I'd open "Paste these too" to get the Base URL, Client ID, endpoints and Scope, and copy those into the Teams portal as well. Then I'd click "Done: I've saved it". The popup should close and "Acme Copilot (EU)" should appear in the list as "Not used yet" until someone signs in through it.

4. **What I don't understand or would skip:**
   - The "Paste these too" line is easy to miss. It's small and collapsed, but you need it to finish the setup. I might click Done before seeing it, though it says I can find these again under the ··· menu.
   - "Teams Developer Portal, OAuth client registration" assumes I already know where to go. It doesn't link there or tell me which field the secret goes into.
   - It's not clear what happens if I click Done without copying the secret. I assume it's gone and I'd have to make a new one, but the popup doesn't warn me.
   - On the page behind the popup, I'd skip the "Platform message" dropdown for now. I'm also unsure whether "Save and continue" at the top also saves the app registrations, or only the description.

**Reader W6: the secret dialog after Register, a second reader (`reveal`)**

1. **What is this page for?** It's a settings page for apps that connect AI agents to a company knowledge base. Here it has just made a new app registration called "Acme Copilot (EU)", and the pop-up shows its client secret one time so you can copy it into the Teams Developer Portal.

2. **What would I do first?** I'd click the copy icon next to the secret. Then I'd paste it into the Teams Developer Portal, or somewhere safe like a password manager.

3. **What do I expect after that?** I'd open "Paste these too" to get the Base URL, Client ID, endpoints and Scope, and paste those into Teams as well. Then I'd click "Done: I've saved it". I expect the pop-up to close and the new registration to show in the list as "Not used yet". After that, people could sign in to the agent with it.

4. **What I don't understand or would skip:**
   - "Paste these too" is hidden behind a small arrow and is easy to miss, but you need it to finish the setup. I'd probably skip it by accident.
   - "Leave empty for Copilot" under Redirect URL is unclear. Does Copilot fill it in for me?
   - "Extending keeps…" in the background is cut off, so I don't know what extending a secret does.
   - I'd skip "What agents are told" and the platform message, since they have nothing to do with this pop-up.
   - Behind the pop-up there's a "Save and continue" button at the top. I'm not sure if I have to click it after "Done", or if the registration is already saved.

One note: the screenshot shows the whole secret. If it's a real one, don't share this image, and make a new secret.

**Reader W7: the secret dialog with its closed row opened, the busiest state (`reveal-values`)**

1. **What is this page for?** It's a one-time pop-up that appears after you register an app called "Acme Copilot (EU)". It shows the client secret and the other OAuth settings you need to set up the app in the Teams Developer Portal. The page behind it lists your app registrations and lets you add new ones.

2. **What would you do first?** I'd click the copy button next to the client secret and paste it into the Teams Developer Portal, or somewhere safe. The page says it's "shown only now", so that comes first.

3. **What do you expect to happen after that?** I'd copy the Base URL, Client ID, the two endpoints and the Scope into the same Teams form. Then I'd click "Done: I've saved it". I expect the pop-up to close, the secret to be hidden for good, and the new registration to show up in the list. Later, its status should change from "Not used yet" to show how many people sign in.

4. **What do I not understand, or would skip?**
   - Teams has no "Base URL" field that I know of, so I'm not sure where that one goes. I might skip it.
   - "Token endpoint, also the Refresh endpoint" is unclear. It seems to mean "paste the same URL in both boxes", but it took me a second read.
   - "Paste these too… Also under ··· on its row" is a dense line. I didn't realize at first that it's a section you can collapse, or that those values can be found again later.
   - "Scope: mcp" means nothing to me as a regular user. I'd copy it without understanding it.
   - The copy button has no visible "Copied" message here, so I can't tell whether my click worked.

**Reader W8: the secret dialog after New secret on an existing registration (`reveal-other`)**

1. **What is this page for?** It's an admin settings page where you control how AI agents connect to a repository. It sets what agents are told when a session starts, and it manages the OAuth "app registrations" they sign in with. The popup has just made a new client secret for the "Helpdesk assistant" registration. You can only see the secret once, right now.

2. **What would I do first?** I'd click the copy icon next to the secret and paste it into the Helpdesk assistant's OAuth settings.

3. **What happens next?** I'd click "Done: I've saved it" and the popup would close. Once the agent has the new secret, sign-ins should work again. If it doesn't, the 31 people who use it would probably have sign-in problems.

4. **What I don't understand or would skip:**
   - **"Paste these too":** It's collapsed, so I'd likely miss it. I can't tell if I need those values now or only for a brand-new setup.
   - **Old secret:** It doesn't say whether the old secret stopped working the moment this one was made. That decides how urgent this is.
   - **"Done: I've saved it":** Nothing checks that I actually saved it. I might click it too fast.
   - **Background page:** "What agents are told," "Platform message," and "Mark as not registered" are confusing. I'd skip them for this task.

One more thing: the screenshot shows the full secret in plain text. If it's a real secret, treat it as exposed and make a new one.

**Reader W12: the same, a second reader (`reveal-other`)**

1. **What is this page for?** It's a settings page where you connect AI agents to a repository and manage their sign-in (OAuth) app registrations. The pop-up in front is showing a new client secret for "Helpdesk assistant". It's a one-time chance to copy that secret into the agent's OAuth settings.

2. **What would you do first?** I'd click the copy button next to the secret and paste it into the Helpdesk assistant's OAuth settings right away.

3. **What do you expect to happen after that?** I'd click "Done: I've saved it". The pop-up would close and I could never see the secret again. Once the agent has the new secret, its 31 users should keep signing in without problems.

4. **What on this page do you not understand, or would you skip?**
   - "Paste these too: Base URL, Client ID, endpoints, Scope" is collapsed and easy to miss. I can't tell whether I need those values now or whether they're already set in the agent. I'd probably skip it, and that could be a mistake.
   - It isn't clear whether making this new secret has already broken the old one. "Sign-ins fail until it is there" suggests it has, and that's worrying, because the agent was used 5 minutes ago.
   - It's odd that the pop-up says "Lost it? Use New secret" for Helpdesk assistant. Its secret doesn't expire until 2027, while Acme Copilot's secret has already expired.
   - In the background, I'd skip the "Platform message" box and "Mark as not registered". I don't know what that button does.
   - I'm also not sure whether "Save and continue" saves the app registrations, or only the sections above it.

**Reader W9: "Show setup values" (`values`)**

1. **What is this page for?** It's a popup that lists the values you need to connect "Acme Copilot (test)" to this service through Microsoft Teams. Behind it is a settings page for registering apps and agents.

2. **What would you do first?** I'd open the Teams Developer Portal in another tab. Then I'd copy each value, starting with Base URL and Client ID, into the matching field there.

3. **What do you expect to happen after that?** Once I've pasted every value and saved in the Teams portal, I expect the Copilot to sign people in and work. Then I'd click Done here.

4. **What don't I understand, or would skip?**
   - **Client secret has no value.** It says it was shown only once. Since I don't have it, I'm stuck. I'd have to close this popup, find the "⋯" menu on the right row, and make a new secret. I'm not sure which row that is, because the list behind the popup has several similar "Acme Copilot" entries.
   - **"Token endpoint, also the Refresh endpoint"** is a little confusing. I'm guessing it means "paste this same URL into both fields," but it doesn't say so outright.
   - **Scope "mcp"** means nothing to me. I'd copy it without thinking about it.
   - **Behind the popup**, "Secret expired" in red worries me. I don't know if it affects this app. I'm also not sure what "Mark as not registered" does or whether I need to click "Save and continue." I'd skip those.

**Reader W10: "Show setup values", a second reader (`values`)**

1. **What is this page for?** It shows the values you need to connect an app called "Acme Copilot (test)" to this service through Microsoft Teams. The values are the base URL, client ID, endpoints and scope. You copy them into the OAuth client registration in the Teams Developer Portal.

2. **What would you do first?** I'd open the Teams Developer Portal link in another tab. Then I'd copy each value with its copy button, starting with Base URL and Client ID, and paste it into the field with the same name there.

3. **What do you expect to happen after that?** Once every field is filled in, I'd save the registration in Teams and click Done here. After that, I expect the Copilot agent to be able to sign people in and connect to this service.

4. **What don't I understand, or would skip?**
   - **Client secret:** There's no value, only a note saying it was shown once. I don't know if I ever saw it or saved it. If I didn't, I'd have to close this window, find the "⋯" menu on the right row, and make a new secret. That breaks my flow halfway through.
   - **"Token endpoint, also the Refresh endpoint":** I'm not sure if Teams has a separate Refresh field. I guess I'd paste the same URL into both.
   - **Scope "mcp":** I don't know what it means. I'd copy it without thinking about it.
   - **"(test)":** It isn't clear if this is a test version I shouldn't use for real setup.
   - **Behind the window:** The list shows "Secret expired" on one Acme Copilot entry. I can't tell if that's the one I'm setting up, which makes me worry it won't work.

**Reader Q1: the secret dialog (`reveal`), one question: "If you lost the secret shown in the pop-up, what would you do, going only by what this page says?"**

You can't get the same secret back. The pop-up says it is "shown only now."

Instead, you would make a new one. The pop-up says: "Lost it? Use New secret in the ··· menu on its row." So you would find the Acme Copilot (EU) row in the App registrations list, open its ··· menu, and choose New secret.

The page doesn't say whether making a new secret cancels the old one.

**Reader Q2: the secret dialog (`reveal`), one question: "Do you need the values under 'Paste these too' right now? If you skipped them, where would you find them later, going only by what this page says?"**

No, you don't have to copy them right now. The page only treats the client secret as urgent: it says "shown only now." The other values are Base URL, Client ID, endpoints and Scope. You still have to paste them into the Teams Developer Portal, but they don't disappear when you close this dialog.

If you skip them, open the "···" menu on the Acme Copilot (EU) row in the App registrations list. The line says "Also under ··· on its row."

**Reader Q3a: the dialog after New secret (`reveal-other`), one question: "Besides the client secret, do you need to paste anything else into the agent now? Why or why not, going only by what this page says?"**

Yes. The dialog's collapsed line says "Paste these too: Base URL, Client ID, endpoints, Scope."

They don't have to be copied right now, though. The page says they are "Also under ··· on its row," so you can get them later. Only the client secret is "shown only now," so that is the one thing you must save before closing this dialog.

There is one gap. Helpdesk assistant already has 31 people signing in and was last used 5 minutes ago, so the agent probably has those other settings already. The page doesn't say whether they changed with this new secret. It only says "Sign-ins fail until it is there," and that refers to the secret.

**Reader Q3b: the same question, a second reader (`reveal-other`)**

**Yes.** The page tells you to paste more than the secret. Under the secret field, the dialog says: "Paste these too: Base URL, Client ID, endpoints, Scope."

**You don't have to copy those right now, though.** The page labels only the client secret as "shown only now." The other values stay available under the ··· menu on the Helpdesk assistant row, so you can get them later.

So copy the secret first, before you click "Done: I've saved it." Then paste the Base URL, Client ID, endpoints and Scope into the agent's OAuth settings too. You can expand that line in the dialog or open the ··· menu later.

**The builder's readers, M1 to M6, as they came** (headings as given; the answers are word for word):

**Reader M1: the secret dialog after Register (`reveal`)**

1. It is an admin settings page for outside AI agents that connect to this product. You set what agents are told at the start of a session, and you register apps (like a Copilot) that people sign in through. The open dialog shows the new client secret for "Acme Copilot (EU)" one time, so I can paste it into the Teams Developer Portal's OAuth client registration.

2. I would click the copy icon next to the secret. Then I would paste it into the Teams Developer Portal, or into a password manager first.

3. Next I would open "Paste these too" to get the Base URL, Client ID, endpoints and Scope, and paste them into the portal as well. Then I would click "Done: I've saved it". I expect the dialog to close, the secret to be gone for good, and the Acme Copilot (EU) row to show a new expiry date.

4. I can't tell if this is a brand new registration or a new secret for one of the two "Acme Copilot..." rows behind the dialog. Their names are cut off, and one says "Secret expired". If it is a replacement, I don't know if the old secret stops working right away. "Endpoints" is vague: I don't know which ones or how many. I don't know if I still have to press "Save and continue" at the top after "Done". I would skip the "What agents are told" section and the platform message for now, because they have nothing to do with this task.

5. (Do you need the values in the collapsed row now or later, and where would you find them again?) I need them now. The portal form asks for them in the same sitting as the secret. They are not secret, though, and the dialog says they are also in the ··· menu on the registration's row, so I could get them there later. The risk is that the collapsed line is easy to miss. Someone could copy only the secret, click Done, and then have to look for the rest in the row menu.

**Reader M2: the secret dialog with its closed row opened (`reveal-values`)**

1. The page connects an outside agent to this product. This dialog shows up right after registering one, here "Acme Copilot (EU)". It gives you a one-time client secret and the other connection details to paste into the Teams Developer Portal, so people can sign in to the product from that agent.

2. I would click the copy icon next to the client secret and paste it somewhere safe or straight into the Teams portal, because it says it is shown only now. Then I would copy the Base URL, Client ID, the two endpoints and the Scope the same way.

3. I would click "Done: I've saved it". I expect the dialog to close and the registration to show up in the list behind it with a fresh secret. After that, the Teams app should let people sign in. I don't expect to see the secret again, but I could make a new one from the "..." menu on its row.

4. I don't know where the Teams Developer Portal is, or whether this dialog is only for Teams. "Scope: mcp" means nothing to me. I can't tell if Teams needs the Base URL or only the endpoints, and "Token endpoint, also the Refresh endpoint" reads like developer talk. The "Paste these too ... Also under ... on its row" line is long and hard to follow. Behind the dialog there are two "Acme Copilot" rows, one with an expired secret and one expiring soon, and I can't tell which one this is. I also don't know if I still have to click "Save and continue" after Done. I would skip the "What agents are..." section and the "Platform message" toggle behind the dialog. I don't know what they do.

**Reader M3: the dialog after New secret on an existing registration (`reveal-other`)**

1. It is a settings page for connecting outside AI agents to this product. You write what agents are told, and you register apps that people sign in through. A popup has just opened that shows a new client secret for "Helpdesk assistant". It is shown once only.

2. I would click the copy icon next to the secret. Then I would open "Paste these too", because I need the Base URL, Client ID, endpoints and Scope as well.

3. I would paste all of that into the agent's OAuth settings and click "Done: I've saved it". The popup closes and the secret is hidden for good. After that the agent should connect, and people can sign in through it.

4. Things I don't understand or would skip:
- "The agent's OAuth settings" assumes I know which tool that is and where those settings live.
- "Paste these too" is folded away, so it looks optional. It seems to be required.
- "Endpoints" and "Scope" are jargon to me.
- Helpdesk assistant already shows 31 people using it. I can't tell if this new secret replaces the old one. If it does, I don't know whether those people stop working until I paste it in.
- I don't see how "Extend 1 year" differs from "New secret".
- "Redirect URL, leave empty for Copilot" is unclear.
- I don't know what the "Save and continue" button at the top saves.
- I would skip the "What agents are told" section and the "Platform message (fixed, sent first)" box.

**Reader M4: "Show setup values" (`values`)**

1. This dialog gives me the values I need to connect an agent called "Acme Copilot (test)" to this product. I would paste them into the OAuth client registration form in Microsoft's Teams Developer Portal. Behind the dialog is an admin page that lists the agents registered to sign people in.

2. I would open the Teams Developer Portal link. Then I would use the copy buttons to paste each value into the field with the same name there: Base URL, Client ID, Authorization endpoint, Token endpoint (also pasted as the Refresh endpoint), and Scope.

3. Once I save it in Teams, people using Copilot should be able to sign in to this product and use it from there. Clicking Done just closes the dialog. Later I would expect the row for this registration to show people signing in.

4. The client secret isn't shown, so I can't finish the Teams form from this dialog alone. I would have to close it and find "New secret" in a menu, and I'm not sure whether that breaks anything that already uses the old secret. The list behind the dialog shows two rows called "Acme Copilot", one with an expired secret, and neither is clearly the "(test)" one, so I can't tell which row I'm working on. I don't know what the scope "mcp" means, so I would copy it without understanding it. I also don't know if the Teams form has a "Base URL" field, so that one might have nowhere to go. I'm unsure whether I need to click "Save and continue" on the page behind the dialog when I'm done. I would skip the "What agents are..." section, the platform message and "Your description", because they don't seem to matter for this step.

**Reader M5: the page's first screen, a secret expires soon (`first-soon`)**

1. This is a settings page for a deployment. Its main job is to connect the one git repository that holds the knowledge, skills and tools. A yellow banner at the top also warns that a secret for "Acme Copilot (test)" runs out in 12 days, and that sign-ins fail after that.

2. I would click "Go to it" on the banner first. It is the only urgent thing on the page. The repository address is already filled in and the token is already saved, so that part looks done. If I had come for the repository, I would press "Test connection" to check it still works.

3. I expect "Go to it" to take me to an app registrations section where I can renew the secret. I expect "Test connection" to tell me whether it worked or failed, and then fill in the folder fields and some "versions".

4. Things I do not understand or would skip:
- "Fills in the versions": I don't know which versions it means, and I can't see any on the page.
- The page doesn't show whether the repository is working right now. There is no status, only a button to test it.
- "Connect one ... and test it" reads like a first-time setup step, but the repository already looks connected.
- "Open change requests" is a term I don't know.
- "Acme Copilot (test)": I don't know what it is or how it ties to this page. The word "test" makes me unsure the warning matters.
- "Go to it" is vague. I can't tell where it leads.
- I would skip the Knowledge folder and Skills folder fields, because the help text says to leave them alone in most cases.
- I can't see a Save button, so I don't know whether my changes save by themselves.

**Reader M6: the section, one secret expired, one expiring (`open`)**

1. It is a settings page for the AI agents that connect to this workspace. You write the short description agents are given when they start, and you manage the "app registrations", the logins that apps like Microsoft Copilot use.

2. I would click "Extend 1 year" on "Acme Copilot". It is red, it says the secret ran out 5 days ago and sign-ins fail, and 14 people use it.

3. I expect the secret to work again for another year, so those 14 people can sign in, with nothing to change on the Copilot side because "Extending keeps the same secret". The red "1 secret expired" note should go away. Then I might extend "Acme Copilot (test)" too, since it runs out in 12 days.

4. "Client ID and secret" and "Redirect URL" are developer words. I would not know what to type in "From the agent's settings", or why it can stay empty for Copilot, so I would skip the "New registration" form. I don't know what the "..." menus hold. "Platform message (fixed, sent first)" is collapsed and I can't change it, so I would skip that as well. I also can't tell why "Helpdesk assistant" has no Extend button. My guess is that it doesn't need one yet.


**How the answers compare with the task map.** Purpose and first action match for every reader, so row 1 passes. For row 5, counted inside the task area only (the line, the section, or the open dialog) and only what was not understood. Not counted, as in the earlier rechecks: a closed menu the reader would skip; the page behind a dialog; context the admin has from their own click (which registration the dialog is for, that New secret stopped the old one); what a button shows when pressed; the existing page outside the section; values the admin typed; a right guess. Kept apart: the owner's decided designs and the place.

| Reader | State | Not understood, the builder's | Decided design or place | Not counted |
| --- | --- | --- | --- | --- |
| W1 | first screen, red, 1440 | 0 | 1, decided: how "App registrations" relates to this page | The form (versions, change requests, cut help) |
| W2 | first screen, amber, 1440 | 0. Says what happens: "then sign-ins will fail" (F40 holds) | 1, decided: what "Acme Copilot (test)" and an app registration are | The form |
| W11 | first screen, red, 375 | 0 | 1, decided: how the line relates to the section shown | The form |
| W3 | `open` | 1: the redirect label and its placeholder read as a contradiction (F32) | 1, place: "Save and continue" | Description box, menus, platform message, Mark as not registered. Register off until a name (guessed right) |
| W4 | `other` | 0 | 1, place: "Save and continue" | Filled values (own typing), menus, existing page |
| W5 | `reveal` | 1: the portal is named but "doesn't link there or tell me which field" (F43) | 0 | Closed row easy to miss, but read right ("I can find these again under the ··· menu"): the decided closed row. Done without copying (guessed right). Behind |
| W6 | `reveal` | 0 | 1, place: Done against "Save and continue" | Closed row easy to miss, read right (decided closed row). Behind: redirect field, extending text |
| W7 | `reveal-values` | 0. The summary line is "dense", then read right (a hint) | 2, decided: Base URL field, token and refresh label | Scope (would copy it). No "Copied" shown (on the click) |
| W8 | `reveal-other` | 1: "can't tell if I need those values now or only for a brand-new setup" (F41) | 0 | Whether the old secret stopped (own click; the new line implies it). Done not checked (a worry). Behind |
| W12 | `reveal-other` | 1: "can't tell whether I need those values now or whether they're already set in the agent" (F41) | 1, place: "Save and continue" | The old secret (read right from the new line). Why a secret valid to 2027 was replaced (own click; see F41's note on the list behind). Behind |
| W9 | `values` | 0. Names "the ⋯ menu on the right row" (F38 holds) | 1, decided: token and refresh label | Which row is which (behind). Scope |
| W10 | `values` | 0. Names the menu on the row (F38 holds) | 1, decided: token and refresh label | Whether it breaks the old secret (its confirm says so). "(test)" is data. Behind |
| M1 | `reveal`, list behind older | 0 | 1, place | New or replacement (changed since: the new row is now behind). "Endpoints" (shown when opened) |
| M2 | `reveal-values` | 1: "I don't know where the Teams Developer Portal is" (F43). The summary "long and hard to follow", read right (a hint) | 3, decided: Scope, Base URL, token label | Which row (behind) |
| M3 | `reveal-other`, hint older | 1: "Paste these too ... seems to be required" (F41) | 1, decided: endpoints and Scope words | "The agent's OAuth settings" (the admin knows their agent). Replaced or not (own click). Behind |
| M4 | `values` | 0 | 2, decided: Scope, Base URL | Which row (behind). Breaks the old secret (on the click) |
| M5 | first screen, amber | 0. Says sign-ins fail after | 2, decided: what "Acme Copilot (test)" is; "Go to it" vague | The form |
| M6 | `open` | 1: what to type in the redirect field, and why it can stay empty for Copilot (F32) | 0 | Menus, platform message. Helpdesk has no Extend (guessed right) |

No reader lists more than one of the builder's items, so row 5 passes. Items that come back across readers, each a finding: F41 (W8, W12, M3; and both targeted readers Q3a and Q3b answer "yes" to pasting the other values after New secret, which is not needed), F32 (W3, M6; behind the dialog also W6, M3), F43 (W5, M2). A hint, no finding: two readers of `reveal-values` call the closed row's summary dense, then read it right (W7, M2). The question that comes back most outside the area is still what "Save and continue" saves (W3, W4, W5, W6, W12): the place. Four readers of the first screen ask how the line about app registrations relates to the repository form (W1, W2, W11, M5); all still take "Go to it" first. It is a proxy for a first-time reader, not a user test.

**The best version.** Repairs, not a redesign. The shape is right and built.

- **First screen:** as drawn.
- **The section:** as drawn, with the redirect field saying in one voice when it is needed (F32).
- **The secret dialog after Register:** as drawn, with the portal's address in plain text (F43).
- **The secret dialog after New secret:** as drawn, with the closed row saying the other values did not change (F41), and "is there" kept together (F42).
- **Show setup values:** as drawn.

## 2. What was reviewed

- **Build:** Hexis, branch `mock/app-registrations`, commit `3c59ae4b`, on version 0.44.0. The mock page `mock-app-reg.html?s=<state>` on the dev server that was already running (not restarted). The page is the product's real Deployment page on a stubbed `fetch`; the section is mounted through the page's `deploymentPanel` slot; the line is placed by the mock through a portal at the top of the page's content and is treated as part of the page.
- **What changed since the fifth recheck** (read in `git diff ab2a7116 3c59ae4b -- packages apps`, one file, `AppRegistrationsSection.tsx`): the secret dialog's hint is two block lines, "For Teams Developer Portal, OAuth client registration." and "Lost it? Use New secret in the ⋯ menu on its row." (F36); after New secret the first line adds "Sign‑ins fail until it is there."; the closed row ends "Also under ⋯ on its row" (F37); "Show setup values" says "in the ⋯ menu on its row" (F38); "New registration" is 12.5 medium ink with 8px under it (F39); the amber line ends "then sign‑ins fail" (F40); the redirect label reads "Redirect URL, leave empty for Copilot" (F32); the list behind `reveal` and `reveal-values` shows the new registration first.
- **States, all 20:** `today`, `open`, `open-no-expiry`, `long`, `other`, `menu`, `extending`, `extend-failed`, `extended`, `confirm-secret`, `confirm-remove`, `values`, `registering`, `register-failed`, `reveal`, `reveal-values`, `reveal-other`, `registered`, `empty`, `error`, each scrolled to the section. Also the first screen as it opens for every state where the line could differ (`first-*`), the tall pages, "Go to it" by mouse and keyboard (Enter and Space, red and amber, then Tab and Shift+Tab), Register enabling, Escape on every dialog, a browser that refuses the clipboard, the add form's labels, every dialog help line on its own, first focus in every dialog, and text scans.
- **Widths:** 1440, 700 and 375, device scale 1, viewport height 900.
- **Task area for the budgets:** `[data-testid="app-registrations-row"]`; with a dialog open, the dialog; for the first screen, `[data-testid="app-registrations-notice"]`.
- **What is real and what is not:** the section is static. Each `?s=` value is one state; its buttons do nothing. "Go to it" works and was driven. The name and redirect fields respond. The two confirms close on Escape; the secret dialog and "Show setup values" do not (the first by design, the second because the mock gives it no close handler). A refused copy was simulated by withholding the clipboard permission.
- **Who audited:** a fresh reviewer who did not build the screen and did not write the earlier audits. Read: the fifth recheck, `STATUS.md`, the builder's cold reads M1 to M6, the code of the section, the mock entry and the Deployment page. Every capture in this folder was taken by this reviewer.
- **Files:** `plan.json` retakes every state scrolled to the section; `plan-page.json` the first screens and the tall pages (both copied from the fifth recheck, with the redirect field found by its new label). `check-behaviour.mjs`, `check-geometry.mjs` and `check-words.mjs` are the fifth recheck's, copied with their output path changed. `check-lines.mjs` is new: each dialog help line on its own (the hint is now two block lines, which `check-words.mjs` reads as one) and the first focus in each dialog. They wrote `measures/behaviour.json`, `geometry.json`, `words.json` and `lines.json`. `annotate-spec.json` draws the marked pictures. Run with Node where `playwright` resolves.

## 3. Status per finding

Status words: fixed and verified; fixed but unverified; fixed but the fix broke something (the new finding named); partly fixed; open; decided by the owner; out of scope; no longer applies.

| ID | Priority | Status now | Acceptance check, as written | Result this round |
| --- | --- | --- | --- | --- |
| F01 | P1 | Fixed and verified | `area.toCopy` is 1 when the secret dialog opens; focus opens on "Copy client secret"; a reader says all but the secret can be got again | 1 to copy in `reveal` and `reveal-other` at three widths. Focus on "Copy client secret" in all three secret dialogs at three widths (`lines.json`). Q2: "Only the client secret is 'shown only now'"; the rest "don't disappear" |
| F02 | P2 | Fixed and verified | First registration above the name field and within 16px of the hint; in `error` the banner is first under the hint | 16px under the hint at three widths; in `error` the banner is 16px under the hint (`geometry.json`) |
| F03 | P2 | No longer applies | | The switch is gone |
| F04 | P2 | Fixed and verified | A reader of `extended` answers "no" to changing anything in Copilot; a reader of `open` no longer asks | W3: "I shouldn't have to change anything in Copilot, because the page says 'Extending keeps the same secret.'" W4 the same. Words unchanged |
| F05 | P2 | Fixed and verified | No sideways scroll at 375; the name ends before the Extend button at 1440 and 700 | 789 and 801 (1440); 463 and 475 (700); no overflow at 375 |
| F06 | P2 | Fixed and verified | `lowContrast` holds no "Secret expires…" and no "expires soon" | Only the "⋯" glyph (F12) and the page's own "WHAT AGENTS ARE TOLD". The amber line's text is not listed |
| F07 | P3 | Fixed and verified | Register disabled in `open`, enabled once a name is typed | Driven at three widths |
| F08 | P3 | Fixed and verified | Three icons in one line; the last item names what it removes | Icons on x 752 (1440); "Remove registration…"; opens 5px under its button, inside the window at three widths |
| F09 | P3 | Fixed and verified | No reader of `open` asks what the count means | No reader asks (W3, W4, M6) |
| F10 | P3 | No longer applies as written | Dates in one style | All from the product's formatter |
| F11 | P2 | Fixed and verified | Each state opens by URL at three widths | 60 captures, 0 failed |
| F12 | P3 | Out of scope: the product's shared more-button | `lowContrast` lists no "⋯" | Still 2.61 to 1 |
| F13 | P3 | No longer applies | | No segmented control |
| F14 | P2 | No longer applies | | External agent access is unchanged from 0.44.0 |
| F15 | P3 | Out of scope: the product's shared closed row | `smallTargets` empty in the dialog | Still listed: the closed row, 18px tall |
| F16 | P1 when raised | Decided by the owner | | 5 to copy in `values`, 6 in `reveal-values`. Not counted |
| F17 | P1 when raised | Fixed and verified again, through F36's repair | The hint says where the secret goes; a reader of `reveal` does not ask | Every reader of `reveal` and `reveal-values` names the page (W5, W6, W7). W5 asks for the way there: F43 |
| F18 | P3 | Fixed and verified | In `extend-failed` the list starts where it does in `open`; the failure inside the first registration | Rows at 106, 180, 254 below the section top in both at 1440 and 700 |
| F19 | P3 | Fixed and verified | In `extended` the second Extend sits where it does in `open` | 202px below the section top in `open`, `extending` and `extended` at 1440 and 700; 339, 339, 340 at 375 |
| F20 | P3 | Fixed and verified | In `long` at 375 both names show two lines, no sideways scroll | Two lines, then cut, whole name in the title |
| F21 | P2 when raised | Decided by the owner and built as decided | | W7 and M4 ask where Base URL goes: Microsoft's own label, decided |
| F22 | P1 when raised | Fixed and verified, both halves | A reader of `values` does not ask where the secret is; a reader of `reveal` says what to do if it is lost | Q1 gives the recipe after one reading. W9 and W10 name the ⋯ menu on the row |
| F23 | P2 | Fixed and verified (words unchanged) | The failure line ends in a next step; the list holds | "... Try again"; rows hold. No reader this round |
| F24 | P3 | Judged to hold | | Section hint 36px at 1440 and 700, one sentence per line |
| F25 | P3 | Fixed and verified | No "·"; one of "users" and "people" | No "·" in any state (scan); "people" throughout |
| F26 | P3 | Out of scope: the product's shared dialog | | The title still moves from y 326 to 149 when the closed row opens (1440) |
| F27 | P1 when raised | Fixed and verified; its follow-up is F32 | | No switch, no reader lists it |
| F28 | P1 when raised | Fixed and verified | | "14 people sign in with it"; no reader lists it |
| F29 | P2 | Fixed and verified. Its plain-text place is the cause of F43 | Focus at open reads "Copy client secret" in `reveal` and `reveal-values` at three widths | Passed, and in `reveal-other` |
| F30 | P3 | Fixed and verified | | No "·"; the second Extend holds its place |
| F31 | P2 | Fixed and verified | At 1440, 700 and 375: Tab once, Enter, Tab. Focus on the first "Extend 1 year"; the scroll position is the one the jump left. Under reduced motion the position is final within one frame | Passed at three widths: focus on "Extend 1 year" at (801, 529), (475, 528), (71, 363); scroll held at 2490, 2523, 3402. Space works the same. Reduced motion: final at once |
| F32 | P2 | **Partly fixed, open** | Both fields carry a visible name that stays when filled; a fresh reader of `open` and one of `other` do not list the redirect URL | First half passed. Second half: W4 (`other`) does not list it; W3 (`open`) does, reading the label "leave empty for Copilot" and the placeholder "From the agent's settings" as a contradiction; M6 (`open`) does not know what to type. One item per reader: it does not fail a row |
| F33 | P3 | Fixed and verified | The text of `reveal-other` holds no "portal"; `reveal` names the Teams Developer Portal once | Scan: 0 in `reveal-other`, 1 in `reveal` |
| F34 | P3 | Fixed and verified. Its one-line check is replaced by F36's two-line repair | A fresh reader of `reveal` repeats what to do if the secret is lost after one reading | Q1 repeats it |
| F35 | P3 | Fixed and verified | In `extended` at 375 the line's last line holds more than one word | "12 days, then sign‑ins fail." |
| F36 | P1 by the bar's rule when raised | Fixed and verified | Fresh readers of `reveal` and `reveal-values` do not list the place and say which page; the hint is at most two lines at 1440 and 700, no word alone | W5, W6, W7 name the page; W6 and W7 do not list it; W5 lists it for a new reason, the way there (F43). Two lines at 1440 and 700, three at 375, each line's last line more than one word (`lines.json`) |
| F37 | P1 by the bar's rule when raised | Fixed and verified for where; the "now" half not met as written | Q2 on `reveal` answers "now" and names the ⋯ menu on the row; readers of `reveal` and `reveal-other` do not list the row; one line at 1440 and 700 | Q2 names the menu on the row. Q2 says the values can wait but must still go into the portal, which is true. W5 and W6 list the row as easy to miss but read it right (the decided closed row); W8 and W12 list it in `reveal-other`, where the right answer is that the values are not needed: F41. One line at 1440 and 700 |
| F38 | P2 | Fixed and verified | Two fresh readers of `values` name the ⋯ menu on the row or do not list it; the note's last line holds more than one word | W9 and W10 name "the ⋯ menu on the right row". Last line "on its row." at 1440 and 700 |
| F39 | P3 | Fixed and verified | The group label differs from the field labels and sits closer to them than to the list | 12.5 medium ink against 11.5 regular muted; 8px over the field labels, 16px under the list (`words.json`) |
| F40 | P3 | Fixed and verified | A fresh reader of `first-extended` says what happens when the secret runs out and does not list the line | W2: "then sign-ins will fail". W2 lists the line, but for what "Acme Copilot (test)" and an app registration are: the decided name and data, not what happens |
| F41 | P2 | New | See F41 | |
| F42 | P3 | New, caused by the builder's new sentence after New secret | See F42 | |
| F43 | P3 | New, caused by F29's fix | See F43 | |

## 4. The three most important conclusions

### 4.1 The word repairs hold, and row 5 passes

F36, F37, F38 and F40 each did what their acceptance asked, in fresh reads: every reader of the secret dialog names the page in the portal, the targeted reader finds the values under the ⋯ menu on the row, both readers of "Show setup values" find New secret, and the amber reader says what happens when the secret runs out. No reader lists more than one of the builder's items. The visual repair (F39) measures as asked. Nothing that was good broke: keyboard, layout, contrast and focus are as the fifth recheck left them.

### 4.2 One dialog serves two moments, and its words fit only one

The secret dialog after Register needs the five values with the secret. The same dialog after New secret does not: only the secret changed. It still says "Paste these too". Asked directly, both targeted readers answered that they must paste the other values too; two readers of the four questions could not tell. Nobody loses anything, but the admin is sent to re-enter values while sign-ins fail (F41).

### 4.3 What is left in the words is small and the builder's

The redirect field has had four rounds of words; it now says when to leave it empty, but its placeholder says where to get a value, and one reader read the two as a contradiction (F32). The portal is named but not reachable from the secret dialog (F43), and a new sentence leaves one word alone at 375 (F42). None fails a row.

## 5. Task map, with the line

The earlier task maps stand for the section's own states. These rows are the ones this round touched.

| Surface / state | Reader | Task | First visual focus | Action | Saved result | Quiet context | Gap today |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Deployment as it opens, secret expired (`first-open`) | Admin | Learn that a secret expired, get there | The red line | "Go to it" (mouse or keyboard) | The section in view, focus on its heading | The setup form | None |
| Deployment as it opens, secret expires soon (`first-extended`) | Admin | Learn that one runs out soon, and what then | The amber line | "Go to it", now or later | The section in view | The setup form | None |
| After "Go to it" (`open`) | Admin | Get sign-ins working again | The form's "Save and continue" at 1440 and 700 (the place), then the red line in the section | "Extend 1 year", one Tab away | `extended` | What agents are told | None the builder owns |
| Section, add form (`open`, `other`) | Admin | Register an agent | The name field | Register | The secret dialog | The list | Redirect field label and placeholder (F32) |
| Secret dialog after Register (`reveal`, `reveal-values`) | Admin | Save the secret and paste the values | The secret | Copy, then "Done: I've saved it" | `registered` | The closed row | The portal has no address (F43) |
| Secret dialog after New secret (`reveal-other`) | Admin | Put the new secret in the agent | The secret | Copy, then Done | Sign-ins work again | The closed row | Asks to paste unchanged values (F41); one word alone at 375 (F42) |
| Show setup values (`values`) | Admin | Paste the values into the portal | The values | Copy each, Done | None | The hint | None |

## 6. New findings

Numbered after the last ID, F40. All are in the mock's own code.

### F41. After New secret the closed row still says "Paste these too", for values that did not change (P2, Observed in four fresh reads, two of them targeted)

*Scope: the secret dialog after New secret on an existing registration (`reveal-other`), all widths.*

![The dialog after New secret at 1440, the closed row marked](annotated/f41-reveal-other-1440.png)

After New secret only the secret is new; the Base URL, Client ID, endpoints and Scope are already in the agent (here a registration 31 people sign in with). The dialog is the one used after Register and keeps its closed row, "Paste these too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row". Asked "Besides the client secret, do you need to paste anything else into the agent now?", both targeted readers answered "Yes" (Q3a, Q3b); Q3a added that the agent "probably has those other settings already" and the page "doesn't say whether they changed". W8: "I can't tell if I need those values now or only for a brand-new setup." W12: "I can't tell whether I need those values now or whether they're already set in the agent." The builder's reader M3 took them as required. The cost: an admin re-enters five values while sign-ins fail, or stops to wonder what else changed. Nothing is lost.

**Smallest change:** in this state only, make the closed row say what is true, for example "Not changed: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row", or leave the row out (the values are in "Show setup values"). No new element. Note while there: the list behind this dialog still shows the registration's earlier expiry (Sep 2, 2027); W12 used it to ask why a secret valid until 2027 was replaced. If a new secret starts a new year, the row behind should say so, as the list behind `reveal` already shows the new registration.

**Acceptance:** two fresh readers of `reveal-other` asked Q3's question answer that only the secret goes into the agent; fresh readers of `reveal-other` with the four questions do not list the row.

### F42. At 375 the new sentence leaves "there." alone on its line (P3, Measured; caused by the builder's new sentence after New secret)

*Scope: the first hint line of the dialog after New secret (`reveal-other`) at 375.*

![The dialog after New secret at 375, the word marked](annotated/f42-reveal-other-375.png)

"For the agent's OAuth settings. Sign‑ins fail until it is / there." (`lines.json`, `reveal-other` at 375: two lines, last line "there."). The team's rule: a phrase breaks only where it reads well, never leaving one word alone. The fifth recheck's check read the hint as one paragraph and would not have caught it; `check-lines.mjs` reads each line on its own.

**Smallest change:** keep "is there" together (a no-break space, as "12 days" and "OAuth client registration" already have).

**Acceptance:** in `reveal-other` at 375 the first hint line's last line holds more than one word (`check-lines.mjs`).

### F43. The secret dialog names the portal but gives no way to reach it (P3, Observed in two cold reads; caused by F29's fix)

*Scope: the secret dialog after Register (`reveal`, `reveal-values`), all widths.*

![The secret dialog at 1440, the place marked](annotated/f36-f37-f43-reveal-1440.png)

W5: "'Teams Developer Portal, OAuth client registration' assumes I already know where to go. It doesn't link there or tell me which field the secret goes into." The builder's reader M2: "I don't know where the Teams Developer Portal is." F29 made the place plain text so that the dialog's first focus lands on "Copy client secret" (a link would take it); "Show setup values" keeps the link ([picture](annotated/f38-values-1440.png)). The field question is answered by the label "Client secret", Microsoft's own word.

**Smallest change:** add the portal's address as plain text, for example "For Teams Developer Portal (dev.teams.microsoft.com), OAuth client registration." It fits one line at 1440 and 700 (the line is now about 320 of 542px). Focus stays on Copy.

**Acceptance:** two fresh readers of `reveal` or `reveal-values` do not ask where the portal is; focus still opens on "Copy client secret"; the line is one line at 1440 and 700 with no word alone at 375.

## 7. The look: colour, spacing, type, separation

![The first screen at 1440, blurred](annotated/squint-first-open-1440.png)

On the first screen the eye lands on the page title and then the red band, the only colour on the screen: the task map's first focus. The amber band does the same, more quietly ([blurred](annotated/squint-first-extended-1440.png)).

![The view after "Go to it" at 1440, blurred](annotated/squint-open-1440.png)

After the jump, at 1440 and 700, the eye lands first on the form's blue "Save and continue" above the section, then on the section's title, its red status and the expired registration's red line. "New registration" now reads as a small heading over the form, and the form stays quiet. The blue button is the place, as in every recheck since the move.

![The secret dialog, blurred](annotated/squint-reveal-1440.png)

In the secret dialogs the eye goes to the blue "Done: I've saved it" and the secret's field; the two hint lines and the closed row are the faintest text, as help should be ([after New secret](annotated/squint-reveal-other-1440.png)).

**Colour by role** (shares of the 1440 picture; the page canvas counts as pale; with a dialog open most of the picture is the scrim):

| Picture | Calm surface | Pale | Accent | Accent hues |
| --- | --- | --- | --- | --- |
| `first-today` | 44.0% | 54.8% | 0.0% | none |
| `first-open` | 41.6% | 57.1% | 0.0% | red 0.04 (the line's text) |
| `first-extended` | 41.6% | 57.0% | 0.0% | none counted; the amber band is pale |
| `open` (the view after the jump) | 49.5% | 48.7% | 0.4% | blue 0.37 (Save and continue), red 0.02, amber dot |
| `other` | 49.3% | 48.7% | 0.4% | blue 0.37, red 0.02, amber dot |
| `reveal` | 8.6% | 2.7% | 0.7% | blue 0.68 (Done) |
| `reveal-other` | 8.6% | 2.7% | 0.7% | blue 0.65 (Done) |
| `values` | 15.9% | 9.8% | 0.3% | blue 0.29 (the scrimmed Save and continue) |

| Colour | Meaning here | Verdict |
| --- | --- | --- |
| Red | A secret expired (the line, the status, the row), a load or an action failed, a destructive item | One meaning: a problem or a loss |
| Amber | The line's band and the dot before "expires soon" | One meaning: runs out soon |
| Green | "Extended to ..., nothing to change in the agent" | One meaning: it worked |
| Blue | The form's "Save and continue"; the secret dialog's "Done" | The main action; two owners in one view after the jump (the place) |
| Ink | Names, the section title, now "New registration" | Text that names a thing |
| Grey `#73706a` | Hints, meta, field labels, placeholders | Passes contrast |
| Faint grey `#a3a099` | The more-button glyph; the page's "WHAT AGENTS ARE TOLD" | 2.61 to 1 (F12, shared; the label is the existing page) |

What to change: nothing in colour.

**Spacing by relationship** (read from the boxes at 1440):

| Relationship | Expected | In use | On the page's own cards |
| --- | --- | --- | --- |
| Title row to the line; the line to the first card | the page's own | 33; 32 | 40 between cards |
| Inside one registration (name, state, facts) | 4 to 8 | 0 to 2, the lines touch | About 4, label to field |
| Hint to list; list to "New registration" | 8 to 16 | 16; 16 | Blurb to first field 24 |
| "New registration" to field labels; field label to field | 4 to 8 | 8; 3 | Label to field about 4 |
| Padding of the card | 24 | 24 | 24 |

The group label now sits closer to its fields (8) than to the list (16), as a heading should (F39 repaired).

**Type:** the line: 13.5 (the product's banner text) and 11.5 (its tiny button). The section: 15 semibold (title), 13 medium (names, Register), 12.5 (hint, buttons, field text, and "New registration" in medium ink), 11.5 (state and facts lines, field labels), 14 (only the "⋯" glyph), 13.5 (only the Register failure banner). The secret dialogs: 13, 12.5, 11.5. The smallest text a reader must read is 11.5 in the muted colour, which passes. Change: none.

**Separation.** The line is one tinted band with no border. The section is one card with an outlined list, dividers and outlined controls: 6 bordered boxes in `open`. The section adds no shadow to the page.

**Proportion.** On the first screen the line takes 49px of 900 at 1440 (5%), 80 at 375. After the jump the section takes 451px of 900 at 1440 and 700 and 700 of 900 at 375, all of it in view.

## 8. Craft

- **Lines:** fine. The line's edges match the form's cards (313 to 985 at 1440). Both Extend buttons on x 801; more-buttons on one line; menu icons on x 752; field labels on the fields' left edges.
- **Matching sizes:** fine. Name field, redirect field and Register 36 high and bottom-aligned; Extend 28 and more-button 28; "Go to it" 61 by 25.
- **Menus:** fine. Every item has an icon; the destructive one names what it removes; it opens 5px under its button, inside the window at three widths.
- **Nothing left behind:** the confirms close on Escape. The menu is static (not reached). "Show setup values" stays open on Escape in the mock (no close handler); not judged.
- **Same kind, same style:** fine now. The group label and the field labels differ (F39).
- **Hover and focus:** one ring per Tab stop. After "Go to it" the heading takes focus without a ring (it is not a control), and the next Tab shows the ring on "Extend 1 year".
- **Words at the edges:** "there." alone at 375 in the dialog after New secret (F42). Every other dialog line ends with more than one word at every width; "OAuth client registration", "12 days" and "on its row" never split.
- **Reachable without scrolling:** from the first screen, one click or one key. Inside the section, yes at every width.

**Measured, no finding:**

- No sideways scroll and no cut text in any state at any width, the line included (60 state captures, 36 page captures).
- No em dash or en dash, and no "·", in any text of the line, the section or its dialogs, in any state (scanned).
- No control without an accessible name. No control under 24px in the section or the line; in the secret dialogs the closed row is 18px tall (F15).
- Tab order: from the page's top, "Go to it" is the first stop. In `extended` the next Tab after the jump lands on the green registration's more-button, then the amber one's "Extend 1 year": the list's own order. Shift+Tab from the section goes back up the page.
- The line shows only while a secret has expired or expires soon. The first screen of `empty`, `error` and `open-no-expiry` is pixel for pixel today's (checksums equal; the copies were removed).
- The keyboard jump lands on exactly the view the plan's own scroll reaches, at all three widths (checksums equal; the copies were removed).
- The amber line's text passes contrast; it is not in `lowContrast`.
- A refused copy says "Your browser did not allow copying. The text is selected: press ⌘C or Ctrl+C." with the secret selected, still there after 2.9 seconds ([picture](screenshots/x-reveal-copy-refused-1440.png)).
- The list behind `reveal` and `reveal-values` shows the new registration first, "Not used yet", and two readers used it to say where it will land (W5, W6).

## 9. What our principles lack

The earlier tables stand. Lines to add:

| Rule that would have prevented it | Where it should live | Findings it covers |
| --- | --- | --- |
| When one dialog serves two moments (a new item, a replaced secret), read its every line in each moment: an instruction true in one can be needless in the other | The team's UI heuristics, words ("Copy states what is true on this deployment and this state") | F41 |
| A line-break check reads each visual line (each block), not each paragraph | The audit skill's capture script, or the team's checks you can run | F42 |
| When a link is turned into plain text to keep first focus elsewhere, keep what the link gave: the address as text | The team's UI heuristics, actions and their results | F43 |

Each is a proposal for its own change, after asking the owner.

## 10. What to try with real people

| Task to hand someone who has not seen the screen | What to watch |
| --- | --- |
| "People say Copilot stopped signing them in this morning. Fix it." (from the app's home, keyboard only) | Do they use the line? Where is focus after "Go to it"? |
| "Register a Copilot for the EU tenant and finish its setup in Microsoft's portal." | Do they open the closed row before Done? Do they find the portal? |
| "The helpdesk agent's secret leaked. Replace it." | After New secret, do they re-enter the other values? How long are sign-ins down? |
| "Register a helpdesk agent that is not Copilot." | Do they know whether to fill the redirect field and where to get its value? |

The audit cannot answer these. It names them.

## 11. Ranked work

**Pass 1, structure:** none.

**Pass 2, truth:** F41 (the closed row after New secret).

**Pass 3, words:** F32 (the redirect field), F43 (the portal's address).

**Pass 4, craft:** F42 (one word alone at 375).

**Outside the mock, report only:** F12, F15, F26.

None is needed for the verdict. If the builder takes them, retake `plan.json` for `open`, `other`, `reveal`, `reveal-values` and `reveal-other`, run `check-lines.mjs`, then fresh readers of `open`, `reveal-other` (with Q3's question) and `reveal`.

## 12. Decisions for the owner

**Decided, and not counted against any row:** the place (the Deployment page, after "What agents are told", admins only); the line at the top, only while a secret has expired or expires soon, naming the registration, with "Go to it"; the five setup values with one copy button each, in the order and with the labels of Microsoft's form (F16, F21), held in "Show setup values" and in the secret dialog's closed row; the name "App registrations"; expiry of one year with "Extend 1 year". Things that follow only from the place, such as the form's "Save and continue" in view after the jump, are not counted.

**For the record, not counted, no action asked:**
- Four readers of the first screen (W1, W2, W11, M5) ask how a line about app registrations relates to the repository form they see. All four still take "Go to it" first, which is what the line is for. It follows from the decided place and the decided line.
- Five readers of the secret dialogs (W5, W6, W12, M1, M3) say the closed row with the values is easy to miss. Each also read where the values are kept. The closed row is part of the owner's decision on F16; nothing is lost if it is missed.
- Five readers ask what "Save and continue" saves, as in every recheck since the move. Nobody would press it instead of "Extend 1 year".

**Still open and the owner's, not a finding:** which existing clients the list shows. No reader raised it.

No decision is needed for the verdict.

## 13. Limits

- This is an expert inspection of a mock. It is not a user test.
- The mock is static. Not reached, and so not passed: that the clicks lead to the drawn states; what Retry does; the waiting and failed states of "New secret…", "Remove registration…" and Retry; the page after a removal; whether the green line stays; whether the line updates the moment a secret is extended; Undo; where focus goes when the menu or a dialog closes after a real click; Escape and arrow keys in the menu; Escape in "Show setup values"; a highlight left behind after the menu closes; whether a new secret starts a new year of expiry. "Go to it" is the one action that works, and it was driven by mouse, Enter and Space.
- Rows 6 and 8 are passed on what the drawn states say and measure, a judgment from pictures. Row 5's verdict rests on cold reads, a proxy for first-time readers, counted per reader as the earlier rechecks did (section 1 says what the other count would give). F41's priority, P2 and not a row 6 failure, is a judgment: the words ask for needless work, and nothing is lost.
- Cold reads W1 to W12, Q1 to Q3b were run by this reviewer with fresh models (the local `claude` command, empty home folder, empty working folder, no instructions file, one picture each). A first run of ten of them was set aside unread because its answer files sat in the readers' folders with state names; only the clean rerun is used. M1 to M6 were run by the builder before this recheck and are used as raw evidence. Nobody read `extended`, `extend-failed`, `menu`, the confirms or `registered` in this build; their words are unchanged since the fourth recheck.
- The fact behind "Extending keeps the same secret" was not read again; the words are unchanged and the third and fourth rechecks read it in the sign-in library's code.
- The line is placed by the mock through a portal at the top of the page's content. In the product the page would render it there; the place and gaps measured here are the mock's.
- In the mock "What agents are told" shows no Edit button (no workspace context). Readers took the description for read-only. Outside the task area, not a finding.
- The mock page has no app top bar and no sidebar, so how an admin reaches Deployment was not judged.
- Contrast figures are computed from the page's styles.
- Chromium only. No Firefox, no Safari, no real phone, no screen reader, no zoom, no dark theme.
- The capture script is the skill's, run from a scratch copy whose only change is a 150 ms wait for a box that is not on the page.
- Captures identical to another capture were removed after the check (the first screen of `empty`, `error` and `open-no-expiry` against `today`; of `extend-failed` and `registered` against `open`; the keyboard landing against `open`; the click landing at 700 and 375 against `open`); their measures are kept. The tall captures of `extended` and `today` at 700 and 375 were removed to keep the folder small; their measures are kept. Pictures were recompressed without loss.
- The reviewer changed no code, did not build the screen, and saw none of the builder's notes or pictures beyond the cold-read answers given.
- This file is named `AUDIT.md` because the harness refuses a file called `REPORT.md`.
