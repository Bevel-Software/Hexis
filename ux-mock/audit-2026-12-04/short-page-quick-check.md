# Quick check after "Ready to show"

The recheck in `short-page-recheck-3/` gave **Ready to show, 8 of 8** on build `f9e6fe66` and left five small findings, F77 to F81. None failed a row. It said a quick check would do for them, not another full recheck. This is that check. It is the builder's, with fresh readers: no reviewer has judged it.

## What was changed

| Finding | Before | After |
| --- | --- | --- |
| F77, a closed row with an edit | "Unsaved changes, records kept 365 days for now"; "Unsaved changes, still connected for now" | "Unsaved changes, saved value 365 days"; "Unsaved changes, still connected to git.acme.com/acme/knowledge" (the build these readers saw) |
| F78, the value in force while the row is open | Not saved: "Keep events for" | "Not saved, still 365 days" |
| F79, the secret dialog's closed row | "First setup needs these too: ..." on two lines | "Needed too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row", one line at 1440 and 700 (looked at) |
| F80, the Save bar's shadow | In every state with an edit | None |
| F81, from when the year counts | "Extending keeps the same secret." | "Extending adds a year from today and keeps the same secret." |

## What twelve fresh readers said

Each saw one picture of the window at 1440 by 900 and the four questions, run with the local `claude` command in a new empty home and working folder. Counted under question 4.

- **F77, Audit log (CU1 to CU4):** none is unsure which value is in force; asked, CU4 answers 365 and quotes the status. Three of the four still list the status, for what it leaves out: the new value, and what the 365 days measure.
- **F77, Knowledge (CK1, CK2):** both still stumble: "why 'still connected' needs saying, as if a disconnect is pending".
- **F78 (AU1):** asked, answers 365 and quotes "Not saved, still 365 days".
- **F79 (RV1, RV2):** neither asks whether this is a first setup. One cannot tell whether the values are shown only now; the other works it out from "Also under ⋯".
- **F81 (AP1 to AP3):** none asks from when the year counts.

## Changed once more after these reads, and read by nobody

Because of what CU and CK said, the two closed-row statuses were written once more:

- "Unsaved changes. Saved: records kept 365 days"
- "Unsaved changes. Saved: connected"

Measured: every closed row is one height at 375 with either status, and no text is cut at three widths. No fresh reader has seen these two lines. They are the one part of the pictures that neither a reviewer nor a reader has checked.

## Every answer, word for word

### CU1. all rows closed, an edit not saved (`?s=ok&u=audit`)

1. This is an admin settings page for a company's deployment of an AI agent product. It lists six areas to configure: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status on the right.

2. I would click the "Audit log" row. It is the only one flagged, with a yellow dot and "Unsaved changes, saved value 365 days".

3. I expect a detail page or panel for the audit log to open. It should show a retention setting where my edited value differs from the saved 365 days, with a way to save or discard the change.

4. Things I do not understand or would skip:
   - "Unsaved changes, saved value 365 days" is unclear. I assume 365 days is a retention period, but the row does not say so, and it does not show what the unsaved value is.
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to the agents, but I am not sure.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - "App registrations: Acme Copilot and 2 more" does not say what an app registration is here. I would skip it.
   - "Knowledge, skills & tools" and "Single sign-on" look already set up, so I would leave them alone.
   - There is no visible save button or navigation on the page, so I cannot tell how changes get saved or how to leave.

### CU2. the same

1. It is an admin settings overview for a company's deployment of an AI agent product. It lists six setup areas with a one-line status for each: knowledge source, single sign-on, audit log, marketplace, what agents are told, and app registrations.

2. I would click the "Audit log" row. It is the only one with a yellow dot and it says "Unsaved changes, saved value 365 days".

3. I expect a detail page for the audit log to open, showing a retention setting that I edited but did not save. I expect to be able to save or discard the change there, after which the yellow dot should go away and the row should show the saved value.

4. Things I do not understand or would skip:
   - "Marketplace: On" does not tell me what marketplace this is or what turning it on does.
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to the agents, but I am not sure.
   - "App registrations: Acme Copilot and 2 more" does not say what the apps are registered with or why.
   - "Unsaved changes, saved value 365 days" does not show what the unsaved value is, and I do not know where the change came from.
   - I would skip "Knowledge, skills & tools" and "Single sign-on", since both look connected and verified.
   - There is no page-level save button or navigation, so I cannot tell how I got here or how to leave.

### CU3. the same

1. This is an admin settings overview for a company's deployment of an AI agent product. It lists six areas (knowledge source, single sign-on, audit log, marketplace, agent instructions, app registrations), each with a one-line status.

2. I would click the "Audit log" row. It is the only one with a yellow dot, and it says "Unsaved changes, saved value 365 days".

3. I expect a detail page for the audit log to open, showing a retention setting with my unsaved edit next to the saved 365 days. I expect a Save or Discard button there, and for the yellow dot to disappear once I use one of them.

4. Things I do not understand or would skip:
   - "Unsaved changes, saved value 365 days" does not say what the unsaved value is, or what the 365 days measures. I assume it is retention.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - "What agents are told" is vague. I assume it is something like the system prompt or instructions given to the agents, but I am not sure.
   - "App registrations: Acme Copilot and 2 more" does not say what an app registration is here. I would skip it.
   - "Knowledge, skills & tools" bundles three things, but the status only mentions a git repository. I can't tell where skills and tools come from.
   - "Single sign-on: Microsoft, verified" looks finished, so I would skip it.
   - The page has no explanatory text or page-level save button, so I can't tell whether any change takes effect immediately.

### CU4. the same, with a fifth question: For the audit log: which value is in force right now? Say what on the page tells you.

1. This is an admin settings overview for a "Deployment" of what looks like an AI agent product. It lists six setup areas, each with a one-line status: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; What agents are told; App registrations.

2. I would click the Audit log row first. It is the only row with a yellow dot and the only one that says something is unfinished ("Unsaved changes").

3. I expect it to open the Audit log settings, showing an edited retention value that has not been saved yet. I would expect a way to save or discard it there, after which the row should show a plain status like the others.

4. Things I do not understand or would skip:
   - "What agents are told" is unclear; I guess it is the instructions given to the agents, but the status "Includes your description of the knowledge base" does not say what else is in there.
   - "Marketplace: On" does not say what the marketplace offers or who can see it.
   - "App registrations: Acme Copilot and 2 more" does not say what the apps are registered with or for.
   - For the Audit log, I cannot see what the unsaved change is, or that "365 days" is a retention period - that is my assumption.
   - I would skip Single sign-on and Knowledge, skills & tools, since they read as done ("Microsoft, verified" and "Connected to git.acme.com/acme/knowledge").

5. The value in force right now is 365 days. The Audit log row says "Unsaved changes, saved value 365 days", so the saved value is 365 days and any edit has not yet taken effect.

### CK1. all rows closed, an edit in the Knowledge row not saved (`?s=ok&u=kb`)

1. It is an admin settings overview called "Deployment" for an AI agent product. It lists six areas an organisation configures: knowledge/skills/tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows its current status on the right.

2. I would click the top row, "Knowledge, skills & tools". It is the only one with a yellow dot and it says "Unsaved changes", so it looks like the one thing needing attention.

3. I expect it to open a detail page for that section. There I would expect to see the pending edits and a way to save or discard them, plus the connection to the git repository at git.acme.com/acme/knowledge.

4. Things I do not understand or would skip:
   - "Unsaved changes, still connected to…" is unclear. I cannot tell whether "still connected" is reassurance or a warning, or whether saving pushes to the git repo.
   - "Marketplace: On" does not say what the marketplace is or who can use it.
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to agents, but I am not sure.
   - "App registrations: Acme Copilot and 2 more" does not say what an app registration is here.
   - I would skip Single sign-on and Audit log. They look already set up ("Microsoft, verified", "Records kept 365 days").
   - The page is titled "Deployment", but there is no deploy button or deployment status, so I am not sure what is being deployed.

### CK2. the same

1. It is an admin settings page for a "Deployment" of what looks like an AI agent product. It lists six areas you can configure: knowledge/skills/tools, single sign-on, audit log, marketplace, what agents are told, and app registrations. Each row shows a one-line current status.

2. I would click the top row, "Knowledge, skills & tools". It is the only one with a yellow dot, and it says "Unsaved changes".

3. I expect it to open a detail page for that section, where I can see the pending changes and save or discard them. I would expect the yellow dot to go away after saving.

4. Things I do not understand or would skip:
   - "Unsaved changes, still connected to git.acme.com/acme/knowledge" is unclear. I cannot tell whether saving means pushing to that git repository, or why "still connected" needs saying, as if a disconnect is pending.
   - "Marketplace: On" does not say what the marketplace is or who can use it.
   - "What agents are told" is vague. I guess it is the instructions or system prompt given to the agents, but I am not sure.
   - "App registrations: Acme Copilot and 2 more" could mean apps that connect to this product or apps it connects to. I cannot tell which.
   - I would skip Single sign-on and Audit log, since they look already set up ("Microsoft, verified", "Records kept 365 days").
   - There is no save or deploy button on the page itself, so I do not know whether "Deployment" is something I trigger or just the name of this setup.

### RV1. the secret after Register (`?s=reveal&o=apps`)

1. This is a Deployment settings page for an admin of an AI agent product. A dialog on top is showing a newly created client secret for an app called "Acme Copilot (EU)". The secret is meant to be pasted into the Microsoft Teams Developer Portal as part of an OAuth client registration.

2. I would click the copy button next to the secret and paste it somewhere safe, such as a password manager or straight into the Teams Developer Portal. I would do this before anything else, because the label says the secret is shown only now.

3. I expect the secret to land on my clipboard, perhaps with a brief "copied" confirmation. Then I would click "Done: I've saved it". The dialog should close, and the Acme Copilot (EU) row in the list behind should show a new expiry date. I do not expect to be able to see the secret again.

4. Things I do not understand or would skip:
   - The collapsed line "Needed too: Base URL, Client ID, endpoints, Scope" is unclear. I would probably need to expand it, but I can't tell whether those values are also shown only now or are available any time.
   - "Also under ··· on its row" and "Lost it? Use New secret in the ··· menu" both point to a menu hidden behind the dialog. I assume it is the three-dot menu on the app's row.
   - I can't tell whether creating this secret has invalidated the old one, or whether a "New secret" later would break the live Teams connection.
   - I don't know what the "hxs_" prefix means.
   - Nothing confirms that the copy worked, and the "Done" button doesn't check that I actually saved it.
   - I would skip the rows behind the dialog (Knowledge, Single sign-on, Audit log, Marketplace, the other apps, "Extend 1 year", "Register app"). They are partly covered and not relevant to this step.

### RV2. the same

1. This is a Deployment settings page for an admin. A dialog on top is showing a newly created client secret for an app called "Acme Copilot (EU)". The secret is meant to be pasted into the Microsoft Teams Developer Portal, and it is shown only this once.

2. I would click the copy icon beside the secret and paste it somewhere safe, or straight into the Teams Developer Portal. I would also open the "Needed too" line to see the Base URL, Client ID, endpoints and Scope. Then I would click "Done: I've saved it".

3. I expect the dialog to close and the secret to be hidden for good. The Acme Copilot (EU) row in the list behind should then show a new expiry date. If I lose the secret, I would have to make a new one from the "···" menu on that row.

4. Things I do not understand or would skip:
   - I cannot tell whether this dialog came from registering a new app, extending a secret, or making a new one, because the dialog covers the rows behind it.
   - "Needed too" is collapsed, so I do not know if those values are also shown only once. The text says they are also under the "···" menu, so I think they are not.
   - I do not know whether "Extend 1 year" keeps the same secret or issues a new one.
   - One row behind the dialog has red text starting "Secret e…", probably "expired", but it is cut off.
   - I would skip the rows above (Knowledge, skills & tools, Single sign-on, Audit log, Marketplace, and the cut-off "What ag…" row). They look already set up and unrelated to this task.

### AP1. App registrations open (`?s=open&o=apps`)

1. This is an admin settings page for a company's deployment of an AI agent product. It shows the status of each setup area: knowledge source, single sign-on, audit log, marketplace, agent instructions, and registered apps that sign in with a client ID and secret.

2. I would click "Extend 1 year" next to Acme Copilot. Its secret expired 5 days ago and 14 people cannot sign in, which is the only urgent problem on the page.

3. I expect the red warning to go away and be replaced by a new expiry date about a year from today. The 14 people should be able to sign in again without anyone changing the secret, since the page says extending keeps the same one. I might get a confirmation prompt first. After that I would extend Acme Copilot (test) too, since it expires in 12 days.

4. Things I do not understand or would skip:
   - "What agents are told" is unclear. I guess it is the instructions or context given to agents, but I would have to open it to know.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - I do not know what the "…" menus hold. I would guess rotate secret, delete, or view details.
   - It is odd that an expired secret can be revived unchanged. I would wonder whether I should issue a new secret instead, but I see no visible option for that.
   - Helpdesk assistant has no Extend button. I assume this is because its expiry is far off, but the page does not say.
   - I would skip the top four rows, since they all look healthy, and "Register app", since I have no new app to add.

### AP2. the same

1. This is an admin settings page for a company's deployment of an AI agent product. It shows the status of each setup area (knowledge source, single sign-on, audit log, marketplace, agent instructions) and lists the apps registered to sign in with a client ID and secret.

2. I would click "Extend 1 year" on Acme Copilot. Its secret expired 5 days ago and the red text says 14 people cannot sign in.

3. I expect the secret to become valid again for a year from today, with the same secret, so nothing needs to be reconfigured. The red warning should change to a normal "Secret expires…" date, the button should probably disappear as it has for Helpdesk assistant, and the 14 people should be able to sign in again. I would then do the same for Acme Copilot (test), which expires in 12 days.

4. Things I do not understand or would skip:
   - "What agents are told" is unclear. I guess it is the instructions or context given to agents, but I can't tell what I would edit there.
   - "Marketplace: On" does not say what the marketplace offers or who can see it.
   - The "…" menus do not show what they contain. I assume options like rotating the secret or deleting the app.
   - I can't tell whether extending an already-expired secret is safe, or whether I should be issuing a new secret instead. The page does not say how to do that.
   - I would skip the top four rows and "Register app", since they all look healthy or are not needed right now.

### AP3. the same

1. This is an admin settings page for a deployment of an AI agent product. It shows the status of each setup area (knowledge source, single sign-on, audit log, marketplace, agent instructions) and lets you manage app registrations, which are the client ID and secret credentials that outside agents such as Microsoft Copilot use to sign in.

2. I would click "Extend 1 year" on the Acme Copilot row. Its secret expired 5 days ago and the red text says 14 people cannot sign in, so it is the only urgent item on the page.

3. I expect the red warning to be replaced by a new expiry date about a year from today, and the button on that row to disappear, as on the Helpdesk assistant row. The same secret should start working again, so the 14 people can sign in without anyone reconfiguring Copilot. After that I would extend Acme Copilot (test), which expires in 12 days.

4. Things I do not understand or would skip:
   - "What agents are told" is unclear. I guess it is the instructions or system prompt given to agents, but I would have to open it to know.
   - "Marketplace: On" does not say what the marketplace offers or who can use it.
   - I cannot tell what the "..." menus contain. I would guess rotate secret, rename or delete.
   - Reviving an expired secret unchanged surprises me a little. I would wonder whether I should rotate it instead, and the page does not offer that visibly.
   - I do not know whether "Extend 1 year" asks for confirmation or acts immediately.
   - I would skip the top four rows (Knowledge, Single sign-on, Audit log, Marketplace), since they all look healthy, and "Register app", since I am not adding anything new.

### AU1. Audit log open with an edit (`?s=ok&o=audit&u=audit`), with the same fifth question

1. This is a "Deployment" settings page for an admin. It configures how AI agents are set up for an organisation: their knowledge source, sign-on, audit log retention, marketplace, agent instructions and registered apps. The Audit log section is open, and it sets how many days agent activity records are kept.

2. I would click the blue "Save" button, if 90 days is the retention I want. The field holds an unsaved edit, so I would first confirm that 90 is intended.

3. I expect the retention to change from 365 days to 90 days at once, since the page says "Applies without a restart". The yellow "Not saved" note should go away or change to a saved state. I would also expect records older than 90 days to be removed, which is probably not reversible.

4. Things I do not understand or would skip:
   - "What agents are told" is vague; I guess it is the instructions or prompt given to agents.
   - "Marketplace: On" does not say what marketplace it is or what turning it on does.
   - "App registrations: Acme Copilot and 2 more" does not say what an app registration is here.
   - The field has no unit beside it; "days" appears only in the help text below.
   - It is not clear whether saving deletes older records immediately or later.
   - I would skip the collapsed rows (Knowledge, Single sign-on, Marketplace, App registrations), as they look already configured.

5. 365 days is in force right now. The status next to the Save button says "Not saved, still 365 days", with a yellow dot. The 90 in the "Keep events for" field is only a pending edit that has not been applied.

