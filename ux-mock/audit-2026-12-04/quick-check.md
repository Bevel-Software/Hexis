# Quick check after the recheck's repairs

By the builder, on 4 December 2026. This is a quick check, not a verdict. The
last verdict is the recheck's: Not done, 6 of 8 (`recheck/AUDIT.md`).

## What changed after the recheck

| Finding | Change in the mock |
| --- | --- |
| F04, before the click | The row's hint adds "Extending keeps the same secret." wherever a secret can be extended. After the click the row says "Nothing to change in the agent." |
| F09 | "Used by 14 people" is now "14 users so far" |
| F11, last line | The secret dialog for an agent that is not Copilot is drawn (`reveal-other`) |
| F17 | The dialog's hint is one line at 1440 and 700: "Paste it into Microsoft Copilot's OAuth settings now. It is not shown again." The title names the registration. The closed row says its values are also shown later. One name, "Microsoft Copilot", in the hint and the confirm |
| F18 | A failed extend is said on the registration's own line, not in a banner above the list |
| F19 | The extended row is one line at 1440. At 700 and 375 the sentence still takes a line of its own |
| F20 | A long name takes two lines, then is cut, with the whole name on hover |
| F16 | Not changed. It waits for the owner's answer |

Also changed: the label "Token URL and refresh URL" is "Token URL, also the
refresh URL".

Every state was retaken at 1440, 700 and 375 (24 states, 72 pictures) and each
picture was looked at. The script check on every state and width found no text
cut by its box other than the long-name sample, nothing wider than the window,
nothing left scrolling and no console error.

## Three fresh readers, word for word

Each saw one picture at 1440, copied to a neutral path, and nothing else.
Questions 1 to 4 are the bar's. The others name the changed part.

### Reader L: the row open (`open`)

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

### Reader M: a failed extend (`extend-failed`)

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

### Reader N: the secret dialog (`reveal`, whole 1440 window)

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

## What the readers still did not understand, inside the task area

- Reader L: how "Connect another agent" differs from "New registration". That
  is the owner's question on place.
- Reader M: why the extend failed. The mock's failure carries no reason; in the
  product it would carry the server's.
- Reader N: where in Copilot the OAuth settings are, and what happens if the
  secret is lost. The second is said in "Show setup values" ("If it is lost,
  use New secret"), not in this dialog.

## What is left

- F16 waits for the owner.
- A full recheck by a fresh reviewer, after that answer.
- The pictures in `screenshots/` and `recheck/screenshots/` are of the builds
  those reviewers saw. The current pictures are in `../shots-round-2/`.
